package repository

import (
	"context"
	"errors"
	"time"

	"gorm.io/gorm"

	"video-canvas/internal/model"
)

// NotifyDue 为达到通知窗口的试点素材登记本轮通知。
func (r *StorageLifecycleRepository) NotifyDue(ctx context.Context) error {
	var ids []uint64
	err := r.db.WithContext(ctx).Raw(`SELECT a.id ` + lifecycleAssets + `WHERE p.mode <> 'observe' AND (i.asset_id IS NULL OR i.state = 'restored')
		AND t.status = 'succeeded' AND a.source = 'generated'
		AND ` + lifecycleRetentionDeadline + ` <= now() + interval '24 hours'
		AND NOT EXISTS (SELECT 1 FROM storage_lifecycle_refs WHERE ref IN ('id:' || a.id, 'key:' || a.storage_key, 'unknown'))
		AND (a.created_at >= p.starts_at OR EXISTS (SELECT 1 FROM storage_lifecycle_approvals WHERE asset_id=a.id AND policy_starts_at=p.starts_at))
		AND ` + lifecycleReason + ` IN ('retention','candidate') ORDER BY a.id LIMIT 20`).Scan(&ids).Error
	if err != nil {
		return err
	}
	for _, id := range ids {
		if err := r.notify(ctx, id); err != nil && !errors.Is(err, ErrNotFound) {
			return err
		}
	}
	return nil
}

func (r *StorageLifecycleRepository) notify(ctx context.Context, id uint64) error {
	return r.WithTx(ctx, func(tx *gorm.DB) error {
		policy, err := lifecyclePolicy(tx, "FOR SHARE")
		if err != nil || policy.Mode == "observe" {
			return err
		}
		asset, err := lifecycleAsset(tx, 0, id)
		if err != nil {
			return err
		}
		var reason string
		if err := tx.Raw(`SELECT `+lifecycleReason+lifecycleAssets+`WHERE a.id = ?`, id).Scan(&reason).Error; err != nil {
			return err
		}
		if reason != "candidate" && reason != "retention" {
			return nil
		}
		approved, err := lifecycleScopeApproved(tx, asset, policy)
		if err != nil || !approved {
			return err
		}
		return registerLifecycleNotice(tx, asset, policy)
	})
}

func registerLifecycleNotice(tx *gorm.DB, asset model.Asset, policy model.StorageLifecyclePolicy) error {
	now, err := storageQuotaNow(tx)
	if err != nil {
		return err
	}
	item, err := lifecycleItem(tx, asset.ID)
	if err != nil && !errors.Is(err, ErrNotFound) {
		return err
	}
	due := lifecycleDue(maxTime(asset.CreatedAt, item.UpdatedAt), policy.RetentionDays)
	if due.After(now.Add(24 * time.Hour)) {
		return nil
	}
	written := tx.Exec(`INSERT INTO storage_lifecycle_items (asset_id,user_id,storage_id,storage_key,byte_size,state,policy_revision,notified_at,expires_at)
			VALUES (?,?,?,?,?,'notified',?,?,?) ON CONFLICT (asset_id) DO UPDATE SET state='notified',
			policy_revision=EXCLUDED.policy_revision,notified_at=EXCLUDED.notified_at,expires_at=EXCLUDED.expires_at,updated_at=clock_timestamp()
			WHERE storage_lifecycle_items.state='restored'`, asset.ID, asset.UserID, asset.StorageID, asset.StorageKey,
		asset.ByteSize, policy.Revision, now, maxTime(due, now.Add(24*time.Hour)))
	if written.Error != nil || written.RowsAffected == 0 {
		return written.Error
	}
	return lifecycleAudit(tx, asset.ID, 0, "notified", "")
}

func maxTime(first, second time.Time) time.Time {
	if first.After(second) {
		return first
	}
	return second
}

// AdvanceDue 推进到期的通知和回收站记录。
func (r *StorageLifecycleRepository) AdvanceDue(ctx context.Context) error {
	if err := r.advanceOwnerCleanup(ctx); err != nil {
		return err
	}
	queries := []struct{ state, clause, action string }{
		{"notified", `i.expires_at <= now() AND a.created_at + p.retention_days * interval '24 hours' <= now()`, "trash"},
		{"trashed", `p.mode = 'automatic' AND i.purge_at <= now() AND i.updated_at + p.recycle_days * interval '24 hours' <= now()`, "auto_delete"},
	}
	for _, query := range queries {
		ids, err := lifecycleScheduled(r.db.WithContext(ctx), query.state, query.clause)
		if err != nil {
			return err
		}
		for _, id := range ids {
			if err := r.Transition(ctx, 0, 0, id, 0, query.action); err != nil && !errors.Is(err, ErrStorageLifecycleConflict) && !errors.Is(err, ErrNotFound) {
				return err
			}
		}
	}
	return nil
}

// Transition 以素材行锁保护用户操作和自动回收状态转换。
func (r *StorageLifecycleRepository) Transition(ctx context.Context, actor, owner, id uint64, revision int64, action string) error {
	return r.WithTx(ctx, func(tx *gorm.DB) error {
		policy, err := lockLifecycleTransitionPolicy(tx, action)
		if err != nil {
			return err
		}
		if revision != 0 && policy.Revision != revision {
			return ErrStorageLifecycleConflict
		}
		asset, err := lifecycleAsset(tx, owner, id)
		if action == "purge" && errors.Is(err, ErrNotFound) {
			return replayCompletedPurge(tx, owner, id)
		}
		if err != nil {
			return err
		}
		item, err := lifecycleItem(tx, id)
		if err != nil && !errors.Is(err, ErrNotFound) {
			return err
		}
		if action == "keep" || action == "restore" {
			if err := ownerRecoveryAvailable(tx, item, action); err != nil {
				return err
			}
			return lifecycleKeep(tx, actor, asset, item, action)
		}
		return lifecycleAdvance(tx, actor, asset, item, policy, action)
	})
}

func ownerRecoveryAvailable(tx *gorm.DB, item model.StorageLifecycleItem, action string) error {
	if !item.SelfService || item.State != "trashed" || item.PurgeAt == nil {
		return nil
	}
	if action != "restore" {
		return ErrStorageLifecycleConflict
	}
	now, err := storageQuotaNow(tx)
	if err == nil && !now.Before(*item.PurgeAt) {
		return ErrStorageLifecycleConflict
	}
	return err
}

func replayCompletedPurge(tx *gorm.DB, owner, id uint64) error {
	var deleted bool
	err := tx.Raw(`SELECT EXISTS (SELECT 1 FROM storage_lifecycle_items WHERE asset_id=? AND user_id=? AND state='deleted')`, id, owner).
		Scan(&deleted).Error
	if err != nil || deleted {
		return err
	}
	return ErrNotFound
}

func lockLifecycleTransitionPolicy(tx *gorm.DB, action string) (model.StorageLifecyclePolicy, error) {
	policyLock := "FOR SHARE"
	switch action {
	case "auto_delete", "delete", "purge":
		policyLock = "FOR NO KEY UPDATE"
		fallthrough
	case "trash":
		if err := lockLifecycleReferences(tx); err != nil {
			return model.StorageLifecyclePolicy{}, err
		}
	}
	return lifecyclePolicy(tx, policyLock)
}

func lockLifecycleReferences(tx *gorm.DB) error {
	return tx.Exec(`SELECT pg_advisory_xact_lock(168,97)`).Error
}

func lifecycleKeep(tx *gorm.DB, actor uint64, asset model.Asset, item model.StorageLifecycleItem, action string) error {
	if item.State == "kept" || item.State == "restored" && action == "restore" {
		return nil
	}
	if item.State == "deleting" || item.State == "deleted" || action == "restore" && item.State != "trashed" {
		return ErrStorageLifecycleConflict
	}
	if action == "restore" {
		if err := tx.Exec(`UPDATE storage_lifecycle_items SET state='restored', self_service=false,notified_at=NULL, expires_at=NULL, purge_at=NULL,
			updated_at=clock_timestamp() WHERE asset_id=?`, asset.ID).Error; err != nil {
			return err
		}
	} else if err := tx.Exec(`INSERT INTO storage_lifecycle_items (asset_id,user_id,storage_id,storage_key,byte_size,state,policy_revision)
		VALUES (?,?,?,?,?,'kept',0) ON CONFLICT (asset_id) DO UPDATE SET state='kept', expires_at=NULL,purge_at=NULL,updated_at=clock_timestamp()`,
		asset.ID, asset.UserID, asset.StorageID, asset.StorageKey, asset.ByteSize).Error; err != nil {
		return err
	}
	return lifecycleAudit(tx, asset.ID, actor, action, "")
}

func lifecycleAdvance(tx *gorm.DB, actor uint64, asset model.Asset, item model.StorageLifecycleItem, policy model.StorageLifecyclePolicy, action string) error {
	if (action == "delete" || action == "auto_delete" || action == "purge") && item.State == "deleting" {
		return nil
	}
	if !lifecycleCanAdvance(asset, item, policy, action) {
		return ErrStorageLifecycleConflict
	}
	approved, err := lifecycleScopeApproved(tx, asset, policy)
	if err != nil {
		return err
	}
	if !approved {
		return ErrStorageLifecycleConflict
	}
	now, err := storageQuotaNow(tx)
	if err != nil {
		return err
	}
	protected, err := lifecycleRefCheck(tx, asset)
	if err != nil {
		return err
	}
	if protected && action == "purge" {
		return ErrStorageLifecycleConflict
	}
	if protected {
		if err := tx.Exec(`UPDATE storage_lifecycle_items SET state='restored',expires_at=NULL,purge_at=NULL,updated_at=? WHERE asset_id=?`, now, asset.ID).Error; err != nil {
			return err
		}
		return lifecycleAudit(tx, asset.ID, actor, "protected", "reference_present_or_unknown")
	}
	if action == "trash" {
		if now.Before(*item.ExpiresAt) || now.Before(lifecycleDue(asset.CreatedAt, policy.RetentionDays)) {
			return ErrStorageLifecycleConflict
		}
		if err := tx.Exec(`UPDATE storage_lifecycle_items SET state='trashed',purge_at=?,updated_at=? WHERE asset_id=?`,
			lifecycleDue(now, policy.RecycleDays), now, asset.ID).Error; err != nil {
			return err
		}
	} else if err := lifecycleMarkDelete(tx, asset, item, policy, now, action == "purge"); err != nil {
		return err
	}
	return lifecycleAudit(tx, asset.ID, actor, action, "")
}

func lifecycleScopeApproved(tx *gorm.DB, asset model.Asset, policy model.StorageLifecyclePolicy) (bool, error) {
	if !asset.CreatedAt.Before(policy.StartsAt) {
		return true, nil
	}
	var approved bool
	err := tx.Raw(`SELECT EXISTS (SELECT 1 FROM storage_lifecycle_approvals WHERE asset_id=? AND policy_starts_at=?)`,
		asset.ID, policy.StartsAt).Scan(&approved).Error
	return approved, err
}

func lifecycleCanAdvance(asset model.Asset, item model.StorageLifecycleItem, policy model.StorageLifecyclePolicy, action string) bool {
	if policy.Mode == "observe" || policy.PilotUserID != 0 && policy.PilotUserID != asset.UserID ||
		!policy.IncludeExisting && asset.CreatedAt.Before(policy.StartsAt) || item.StorageID != asset.StorageID || item.StorageKey != asset.StorageKey || item.ByteSize != asset.ByteSize {
		return false
	}
	switch action {
	case "trash":
		return item.State == "notified" && item.ExpiresAt != nil
	case "delete", "purge":
		return (policy.Mode == "manual" || policy.Mode == "automatic") && item.State == "trashed" && item.PurgeAt != nil
	case "auto_delete":
		return policy.Mode == "automatic" && item.State == "trashed" && item.PurgeAt != nil
	default:
		return false
	}
}

func lifecycleMarkDelete(tx *gorm.DB, asset model.Asset, item model.StorageLifecycleItem, policy model.StorageLifecyclePolicy, now time.Time, ownerConfirmed bool) error {
	if !ownerConfirmed && (now.Before(*item.PurgeAt) || now.Before(lifecycleDue(item.UpdatedAt, policy.RecycleDays))) {
		return ErrStorageLifecycleConflict
	}
	return tx.Exec(`UPDATE storage_lifecycle_items SET state='deleting',policy_revision=?,next_attempt_at=?,updated_at=?,
		file_name=?,kind=?,source=?,sha256=? WHERE asset_id=?`,
		policy.Revision, now, now, asset.FileName, asset.Kind, asset.Source, asset.Sha256, asset.ID).Error
}
