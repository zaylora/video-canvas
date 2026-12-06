package repository

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"

	"gorm.io/gorm"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/idcodec"
)

const cleanupStrongRefs = `SELECT 1 FROM storage_cleanup_effective_refs AS ref
	WHERE ref.ref IN ('id:' || a.id, 'key:' || a.storage_key, 'unknown')
	AND NOT (ref.source = 'asset_library_items' AND ref.owner_id = a.user_id)`

const cleanupRecovery = `(SELECT max(storage_cleanup_recovery_until(ref.source,ref.source_key))
	FROM storage_lifecycle_refs ref WHERE ref.ref IN ('id:'||a.id,'key:'||a.storage_key))`

const cleanupReason = `CASE
	WHEN EXISTS (SELECT 1 FROM storage_cleanup_holds WHERE asset_id=a.id) THEN 'held'
	WHEN a.storage_id <= 0 OR a.storage_key = '' OR a.byte_size <= 0 THEN 'unknown_location'
	WHEN NOT storage_lifecycle_ready() THEN 'projection_incomplete'
	WHEN ` + cleanupRecovery + ` > now() AND NOT EXISTS (` + cleanupStrongRefs + ` AND
		storage_cleanup_recovery_until(ref.source,ref.source_key) IS NULL) THEN 'project_recovery'
	WHEN EXISTS (` + cleanupStrongRefs + `) THEN 'referenced'
	ELSE 'candidate' END`

const assetScopeForCleanup = assetRowsForCleanup + ` WHERE a.user_id=? AND a.public_url='' AND a.source IN ('upload','generated')`

const assetRowsForCleanup = ` FROM assets a LEFT JOIN storage_lifecycle_items i ON i.asset_id=a.id
	CROSS JOIN storage_lifecycle_policy p`

const cleanupAssetColumns = `a.id AS asset_id,a.file_name,CASE WHEN a.kind IN ('text','document') THEN 'text' ELSE a.kind END AS kind,a.source,a.byte_size,a.created_at,
	COALESCE(i.state,'active') AS state,` + lifecyclePurgeDeadline + ` AS purge_at,i.deleted_at,COALESCE(i.last_error,'') AS last_error,
	(SELECT count(*) FROM asset_library_items WHERE user_id=a.user_id AND asset_id=a.id) AS weak_count,` + cleanupReason + ` AS reason,
	CASE WHEN ` + cleanupRecovery + ` > now() THEN ` + cleanupRecovery + ` END AS recovery_until,
	COALESCE((SELECT reason FROM storage_cleanup_holds WHERE asset_id=a.id),'') AS hold_reason,` + cleanupLocation + ` AS original_location`

func cleanupRecords(db *gorm.DB, owner uint64, filter model.StorageCleanupFilter) ([]model.StorageCleanupItem, error) {
	items := []model.StorageCleanupItem{}
	err := db.Raw(`SELECT asset_id,file_name,kind,source,byte_size,state,updated_at AS created_at,deleted_at,last_error,next_attempt_at,
			(self_service AND state='deleting' AND attempts<8 AND last_error IN ('storage_unavailable','delete_failed','deletion_unconfirmed','delete_start_unconfirmed')) AS can_retry
			FROM storage_lifecycle_items WHERE user_id=? AND state IN ('deleting','deleted')
			AND (?=0 OR asset_id=?)
			AND (?='' OR (?='text' AND kind IN ('text','document')) OR kind=?)
			AND (?='' OR source=?)
			AND strpos(lower(file_name),lower(?)) > 0
			ORDER BY updated_at DESC,asset_id DESC LIMIT 30 OFFSET ?`, owner, filter.AssetID, filter.AssetID,
		filter.Kind, filter.Kind, filter.Kind, filter.Source, filter.Source, strings.TrimSpace(filter.Query), filter.Offset).Scan(&items).Error
	return items, err
}

// CleanupItems 分页读取用户及关联范围内的素材。
func (r *StorageLifecycleRepository) CleanupItems(ctx context.Context, owner uint64, filter model.StorageCleanupFilter) ([]model.StorageCleanupItem, error) {
	db := r.db.WithContext(ctx)
	if filter.View == "record" && filter.ProjectID == "" {
		return cleanupRecords(db, owner, filter)
	}
	items := []model.StorageCleanupItem{}
	rows, err := filterCleanupScope(db, owner, filter)
	if err != nil {
		return items, err
	}
	switch filter.View {
	case "all":
	case "trash":
		rows = rows.Where("state = 'trashed'")
	case "notified":
		rows = rows.Where("state = 'notified'")
	default:
		rows = rows.Where("reason = 'candidate' AND state NOT IN ('trashed','deleting','deleted')")
	}
	if filter.Source != "" {
		rows = rows.Where("source = ?", filter.Source)
	}
	if query := strings.TrimSpace(filter.Query); query != "" {
		rows = rows.Where("strpos(lower(file_name),lower(?)) > 0", query)
	}
	order := "byte_size DESC, asset_id DESC"
	if filter.Sort == "newest" {
		order = "created_at DESC, asset_id DESC"
	}
	err = rows.Select(`*, reason='candidate' AND state NOT IN ('deleting','deleted') AS can_purge,
		CASE WHEN state NOT IN ('trashed','deleting','deleted') AND kind IN ('image','video') THEN storage_key ELSE '' END AS thumbnail_key`).Order(order).Limit(30).Offset(filter.Offset).Scan(&items).Error
	return items, err
}

func filterCleanupScope(db *gorm.DB, owner uint64, filter model.StorageCleanupFilter) (*gorm.DB, error) {
	columns := cleanupAssetColumns + ",a.storage_key"
	scope := db.Raw("SELECT "+columns+assetScopeForCleanup, owner)
	if filter.ProjectID != "" {
		projectID, valid := idcodec.Decode(filter.ProjectID)
		if !valid || filter.ProjectKind == "" {
			return nil, ErrNotFound
		}
		if _, err := findCleanupProject(db, owner, projectID, filter.ProjectKind); err != nil {
			return nil, err
		}
		scope = db.Raw("SELECT "+columns+assetScopeForCleanup+` AND EXISTS (SELECT 1 FROM (`+cleanupProjectRefs+
			`) related WHERE related.ref IN ('id:'||a.id,'key:'||a.storage_key))`, owner, filter.ProjectKind, projectID)
	}
	rows := db.Table("(?) AS cleanup", scope)
	if filter.AssetID != 0 {
		rows = rows.Where("asset_id = ?", filter.AssetID)
	}
	if filter.Kind == "text" {
		rows = rows.Where("kind IN ('text', 'document')")
	} else if filter.Kind != "" {
		rows = rows.Where("kind = ?", filter.Kind)
	}
	return rows, nil
}

// CleanupMediaAsset 只读取本人的可预览素材，并允许读取仍可恢复的回收站对象。
func (r *StorageLifecycleRepository) CleanupMediaAsset(ctx context.Context, owner, id uint64) (model.Asset, error) {
	var asset model.Asset
	err := r.db.WithContext(ctx).Raw("SELECT a.*"+assetScopeForCleanup+` AND a.id=? AND
		(i.state IS NULL OR i.state NOT IN ('deleting','deleted') AND
		(i.state <> 'trashed' OR `+lifecyclePurgeDeadline+` > clock_timestamp()))`, owner, id).Scan(&asset).Error
	if err == nil && asset.ID == 0 {
		err = ErrNotFound
	}
	return asset, err
}

// CleanupSummary 汇总当前满足清理条件的素材。
func (r *StorageLifecycleRepository) CleanupSummary(ctx context.Context, owner uint64) (model.StorageCleanupSummary, error) {
	var summary model.StorageCleanupSummary
	err := r.db.WithContext(ctx).Raw(`SELECT count(*) AS candidate_count,COALESCE(sum(byte_size),0)::bigint AS candidate_bytes FROM
		(SELECT a.byte_size,`+cleanupReason+` AS reason`+assetScopeForCleanup+` AND COALESCE(i.state,'active') NOT IN ('trashed','deleting','deleted')) AS candidates
		WHERE reason='candidate'`, owner).Scan(&summary).Error
	return summary, err
}

type cleanupSnapshot struct {
	model.StorageCleanupItem
	StorageID          uint64
	StorageKey         string
	Digest             string
	Archives           string
	LifecycleUpdatedAt *time.Time
	TrashTitle         string `json:"trash_title,omitempty"`
}

func cleanupSnapshots(tx *gorm.DB, owner uint64, action string, ids []uint64) ([]cleanupSnapshot, error) {
	items := []cleanupSnapshot{}
	err := tx.Raw(`SELECT `+cleanupAssetColumns+`,a.storage_id,a.storage_key,a.sha256 AS digest,i.updated_at AS lifecycle_updated_at,
		CASE WHEN i.state='trashed' THEN `+trashAssetTitle+` ELSE '' END AS trash_title,
		COALESCE((SELECT jsonb_agg(to_jsonb(archive) ORDER BY id)::text FROM asset_library_items archive
			WHERE archive.asset_id=a.id AND archive.user_id=a.user_id),'') AS archives`+
		assetScopeForCleanup+` AND a.id IN ? ORDER BY a.id FOR UPDATE OF a`, owner, ids).Scan(&items).Error
	if err != nil {
		return nil, err
	}
	if len(items) != len(ids) || slices.ContainsFunc(items, func(item cleanupSnapshot) bool {
		return item.Reason != "candidate" || item.State == "deleted" || item.State == "deleting" ||
			(action == "trash" && item.State == "trashed")
	}) {
		return nil, ErrStorageLifecycleConflict
	}
	return items, nil
}

func lockCleanup(tx *gorm.DB) (model.StorageLifecyclePolicy, error) {
	if err := lockLifecycleReferences(tx); err != nil {
		return model.StorageLifecyclePolicy{}, err
	}
	return lifecyclePolicy(tx, "FOR NO KEY UPDATE")
}

// PrepareCleanup 创建限时且绑定用户的处理预览。
func (r *StorageLifecycleRepository) PrepareCleanup(ctx context.Context, owner uint64, action string, ids []uint64) (preview model.StorageCleanupPreview, err error) {
	ids = slices.Clone(ids)
	slices.Sort(ids)
	ids = slices.Compact(ids)
	err = r.WithTx(ctx, func(tx *gorm.DB) error {
		if _, err := lockCleanup(tx); err != nil {
			return err
		}
		items, err := cleanupSnapshots(tx, owner, action, ids)
		if err != nil {
			return err
		}
		preview, err = saveCleanupPreview(tx, owner, action, items)
		return err
	})
	return preview, err
}

func saveCleanupPreview(tx *gorm.DB, owner uint64, action string, items []cleanupSnapshot) (model.StorageCleanupPreview, error) {
	preview := model.StorageCleanupPreview{Items: []model.StorageCleanupItem{}}
	if items == nil {
		items = []cleanupSnapshot{}
	}
	snapshot, err := json.Marshal(items)
	if err != nil {
		return preview, err
	}
	err = tx.Raw(`INSERT INTO storage_cleanup_previews(id,user_id,action,snapshot) VALUES (?,?,?,?::jsonb)
		RETURNING id,expires_at`, rand.Text(), owner, action, string(snapshot)).Scan(&preview).Error
	for _, item := range items {
		preview.Items = append(preview.Items, item.StorageCleanupItem)
	}
	return preview, err
}

// ConfirmCleanup 重校验冻结的清单并提交任务。
func (r *StorageLifecycleRepository) ConfirmCleanup(ctx context.Context, owner uint64, id string) (applied int, err error) {
	err = r.WithTx(ctx, func(tx *gorm.DB) error {
		policy, err := lockCleanup(tx)
		if err != nil {
			return err
		}
		var preview struct {
			Action      string
			Snapshot    []byte
			Projects    []byte
			Expired     bool
			ConfirmedAt *time.Time
		}
		if err := tx.Raw(`SELECT action,snapshot,projects,expires_at<=clock_timestamp() AS expired,confirmed_at
			FROM storage_cleanup_previews WHERE id=? AND user_id=? FOR UPDATE`, id, owner).Scan(&preview).Error; err != nil {
			return err
		}
		if preview.Action == "" || (preview.Expired && preview.ConfirmedAt == nil) {
			return ErrStorageLifecycleConflict
		}
		var snapshot []cleanupSnapshot
		if err := json.Unmarshal(preview.Snapshot, &snapshot); err != nil {
			return err
		}
		var projects []trashProjectSnapshot
		if err := json.Unmarshal(preview.Projects, &projects); err != nil {
			return err
		}
		if preview.ConfirmedAt == nil {
			if err := applyCleanupPreview(tx, owner, id, preview.Action, snapshot, projects, policy); err != nil {
				return err
			}
		}
		applied = len(snapshot) + len(projects)
		return nil
	})
	return applied, err
}

func applyCleanupPreview(tx *gorm.DB, owner uint64, id, action string, items []cleanupSnapshot, projects []trashProjectSnapshot, policy model.StorageLifecyclePolicy) error {
	if err := confirmCleanupItems(tx, owner, action, items, policy); err != nil {
		return err
	}
	if err := finalizeTrashProjects(tx, owner, projects); err != nil {
		return err
	}
	return tx.Exec(`UPDATE storage_cleanup_previews SET confirmed_at=clock_timestamp() WHERE id=?`, id).Error
}

func confirmCleanupItems(tx *gorm.DB, owner uint64, action string, snapshot []cleanupSnapshot, policy model.StorageLifecyclePolicy) error {
	if len(snapshot) == 0 {
		return nil
	}
	ids := make([]uint64, 0, len(snapshot))
	for _, item := range snapshot {
		ids = append(ids, item.AssetID)
	}
	// Obtain row locks in a separate statement, then read a fresh snapshot after every lock wait.
	for _, id := range ids {
		if _, err := lifecycleAsset(tx, owner, id); err != nil {
			if errors.Is(err, ErrNotFound) {
				return ErrStorageLifecycleConflict
			}
			return err
		}
	}
	current, err := cleanupSnapshots(tx, owner, action, ids)
	if err != nil {
		return err
	}
	if !slices.EqualFunc(current, snapshot, sameCleanupSnapshot) {
		return ErrStorageLifecycleConflict
	}
	for _, item := range current {
		if err := queueCleanupItem(tx, owner, action, item, policy); err != nil {
			return err
		}
	}
	return nil
}

func sameCleanupSnapshot(stored, current cleanupSnapshot) bool {
	if stored.TrashTitle == "" {
		current.TrashTitle = ""
	}
	if !stored.CreatedAt.Equal(current.CreatedAt) ||
		!sameCleanupTime(stored.LifecycleUpdatedAt, current.LifecycleUpdatedAt) ||
		!sameCleanupTime(stored.PurgeAt, current.PurgeAt) ||
		!sameCleanupTime(stored.DeletedAt, current.DeletedAt) ||
		!sameCleanupTime(stored.RecoveryUntil, current.RecoveryUntil) {
		return false
	}
	stored.CreatedAt, current.CreatedAt = time.Time{}, time.Time{}
	stored.PurgeAt, current.PurgeAt = nil, nil
	stored.DeletedAt, current.DeletedAt = nil, nil
	stored.RecoveryUntil, current.RecoveryUntil = nil, nil
	stored.LifecycleUpdatedAt, current.LifecycleUpdatedAt = nil, nil
	return stored == current
}

func sameCleanupTime(stored, current *time.Time) bool {
	if stored == nil || current == nil {
		return stored == current
	}
	return stored.Equal(*current)
}

// QueueLegacyAudioCleanup 让音色删除使用一致的保护和结算规则。
func (r *StorageLifecycleRepository) QueueLegacyAudioCleanup(ctx context.Context, owner, id uint64) error {
	return r.WithTx(ctx, func(tx *gorm.DB) error {
		policy, err := lockCleanup(tx)
		if err != nil {
			return err
		}
		if _, err := lifecycleAsset(tx, owner, id); err != nil {
			return err
		}
		items, err := cleanupSnapshots(tx, owner, "purge", []uint64{id})
		if err != nil {
			return err
		}
		if items[0].Kind != "audio" || items[0].Source != "upload" {
			return ErrNotFound
		}
		return queueCleanupItem(tx, owner, "purge", items[0], policy)
	})
}

func queueCleanupItem(tx *gorm.DB, owner uint64, action string, item cleanupSnapshot, policy model.StorageLifecyclePolicy) error {
	if err := tx.Exec(`INSERT INTO storage_lifecycle_items(asset_id,user_id,storage_id,storage_key,byte_size,state,
		policy_revision,self_service,file_name,kind,source,sha256,purge_at,next_attempt_at)
		VALUES (?,?,?,?,?,CASE WHEN ? THEN 'trashed' ELSE 'deleting' END,?,true,?,?,?,?,
			CASE WHEN ? THEN clock_timestamp()+make_interval(days=>?) END,CASE WHEN ? THEN NULL ELSE clock_timestamp() END)
		ON CONFLICT(asset_id) DO UPDATE SET state=EXCLUDED.state,self_service=true,policy_revision=EXCLUDED.policy_revision,
			storage_id=EXCLUDED.storage_id,storage_key=EXCLUDED.storage_key,byte_size=EXCLUDED.byte_size,
			file_name=EXCLUDED.file_name,kind=EXCLUDED.kind,source=EXCLUDED.source,sha256=EXCLUDED.sha256,purge_at=EXCLUDED.purge_at,
			next_attempt_at=EXCLUDED.next_attempt_at,notified_at=NULL,expires_at=NULL,updated_at=clock_timestamp()`,
		item.AssetID, owner, item.StorageID, item.StorageKey, item.ByteSize, action == "trash", policy.Revision,
		item.FileName, item.Kind, item.Source, item.Digest, action == "trash", policy.RecycleDays, action == "trash").Error; err != nil {
		return err
	}
	return lifecycleAudit(tx, item.AssetID, owner, "self_"+action, "")
}

func (r *StorageLifecycleRepository) advanceOwnerCleanup(ctx context.Context) error {
	var ids []uint64
	if err := r.db.WithContext(ctx).Raw(`SELECT asset_id FROM storage_lifecycle_items
		WHERE self_service AND state='trashed' AND purge_at<=now() ORDER BY purge_at,asset_id LIMIT 20`).Scan(&ids).Error; err != nil {
		return err
	}
	for _, id := range ids {
		if err := r.expireOwnerCleanup(ctx, id); err != nil {
			return err
		}
	}
	return nil
}

func (r *StorageLifecycleRepository) expireOwnerCleanup(ctx context.Context, id uint64) error {
	return r.WithTx(ctx, func(tx *gorm.DB) error {
		policy, err := lockCleanup(tx)
		if err != nil {
			return err
		}
		asset, err := lifecycleAsset(tx, 0, id)
		if errors.Is(err, ErrNotFound) {
			return nil
		}
		if err != nil {
			return err
		}
		item, err := lifecycleItem(tx, id)
		if err != nil || !item.SelfService || item.State != "trashed" || item.PurgeAt == nil {
			return err
		}
		now, err := storageQuotaNow(tx)
		if err != nil || now.Before(*item.PurgeAt) {
			return err
		}
		if asset.StorageID != item.StorageID || asset.StorageKey != item.StorageKey || asset.ByteSize != item.ByteSize || asset.Sha256 != item.SHA256 {
			return lifecycleKeep(tx, 0, asset, item, "restore")
		}
		items, err := cleanupSnapshots(tx, asset.UserID, "purge", []uint64{id})
		if errors.Is(err, ErrStorageLifecycleConflict) {
			return lifecycleKeep(tx, 0, asset, item, "restore")
		}
		if err != nil {
			return err
		}
		return queueCleanupItem(tx, asset.UserID, "purge", items[0], policy)
	})
}
