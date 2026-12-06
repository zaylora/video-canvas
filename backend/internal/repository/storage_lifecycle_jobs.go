package repository

import (
	"context"
	"crypto/rand"
	"errors"
	"strconv"

	"gorm.io/gorm"

	"video-canvas/internal/model"
)

// CleanupDeletionTasks 返回失败任务，或按编号定位原删除任务。
func (r *StorageLifecycleRepository) CleanupDeletionTasks(ctx context.Context, filter model.CleanupDeletionFilter) ([]model.StorageLifecycleItem, error) {
	items := []model.StorageLifecycleItem{}
	query := r.db.WithContext(ctx).Table("storage_lifecycle_items").Where("state IN ('deleting','deleted')")
	if filter.AssetID != 0 {
		query = query.Where("asset_id = ?", filter.AssetID)
	} else {
		query = query.Where("state='deleting' AND last_error <> ''")
	}
	if filter.UserID != 0 {
		query = query.Where("user_id = ?", filter.UserID)
	}
	if filter.StorageID != 0 {
		query = query.Where("storage_id = ?", filter.StorageID)
	}
	if filter.Before != 0 {
		query = query.Where("asset_id < ?", filter.Before)
	}
	err := query.Order("asset_id DESC").Limit(30).Find(&items).Error
	return items, err
}

// ClaimDelete 为一个到期作业签发有时限的独占租约。
func (r *StorageLifecycleRepository) ClaimDelete(ctx context.Context) (item model.StorageLifecycleItem, err error) {
	err = r.WithTx(ctx, func(tx *gorm.DB) error {
		policy, err := lifecyclePolicy(tx, "FOR SHARE")
		if err != nil {
			return err
		}
		return tx.Raw(`UPDATE storage_lifecycle_items AS item
			SET lease_token=?, lease_until=clock_timestamp() + interval '2 minutes', attempts=attempts+1, updated_at=clock_timestamp()
			WHERE asset_id = (SELECT pending.asset_id FROM storage_lifecycle_items AS pending
			WHERE pending.state='deleting' AND (pending.self_service OR (? AND pending.user_id=?))
			AND storage_lifecycle_ready() AND pending.next_attempt_at <= clock_timestamp()
			AND (pending.lease_until IS NULL OR pending.lease_until < clock_timestamp())
			AND EXISTS (SELECT 1 FROM assets WHERE id=pending.asset_id AND user_id=pending.user_id AND storage_id=pending.storage_id
				AND storage_key=pending.storage_key AND byte_size=pending.byte_size AND sha256=pending.sha256)
			AND NOT EXISTS (SELECT 1 FROM storage_cleanup_holds WHERE asset_id=pending.asset_id)
			AND NOT EXISTS (SELECT 1 FROM storage_cleanup_effective_refs WHERE ref IN ('id:' || pending.asset_id, 'key:' || pending.storage_key, 'unknown')
				AND NOT (pending.self_service AND source='asset_library_items' AND owner_id=pending.user_id))
			ORDER BY pending.next_attempt_at, pending.asset_id LIMIT 1 FOR UPDATE SKIP LOCKED)
			RETURNING item.*, EXISTS (SELECT 1 FROM storage_lifecycle_events
				WHERE asset_id=item.asset_id AND action='delete_started') AS delete_started`, rand.Text(),
			policy.Mode == "manual" || policy.Mode == "automatic", policy.PilotUserID).Scan(&item).Error
	})
	return item, err
}

// RecordDeleteStart 在当前租约下记录一次已核验的对象删除尝试。
func (r *StorageLifecycleRepository) RecordDeleteStart(ctx context.Context, item model.StorageLifecycleItem) error {
	return r.WithTx(ctx, func(tx *gorm.DB) error {
		var active uint64
		if err := tx.Raw(`SELECT asset_id FROM storage_lifecycle_items WHERE asset_id=? AND state='deleting'
			AND lease_token=? AND lease_until > clock_timestamp() FOR UPDATE`, item.AssetID, item.LeaseToken).Scan(&active).Error; err != nil {
			return err
		}
		if active == 0 {
			return ErrStorageLifecycleConflict
		}
		if item.DeleteStarted {
			return nil
		}
		return lifecycleAudit(tx, item.AssetID, 0, "delete_started", "")
	})
}

// FinishDelete 根据存储结果退避重试或原子结算容量。
func (r *StorageLifecycleRepository) FinishDelete(ctx context.Context, item model.StorageLifecycleItem, failure string) error {
	return r.WithTx(ctx, func(tx *gorm.DB) error {
		if failure != "" {
			return lifecycleRetry(tx, item, failure)
		}
		asset, err := lifecycleAsset(tx, item.UserID, item.AssetID)
		if errors.Is(err, ErrNotFound) {
			current, readErr := lifecycleItem(tx, item.AssetID)
			if readErr == nil && current.State == "deleted" {
				return nil
			}
		}
		if err != nil {
			return err
		}
		if asset.StorageID != item.StorageID || asset.StorageKey != item.StorageKey || asset.ByteSize != item.ByteSize || asset.Sha256 != item.SHA256 {
			return ErrStorageLifecycleConflict
		}
		result := tx.Exec(`UPDATE storage_lifecycle_items SET state='deleted', deleted_at=clock_timestamp(), updated_at=clock_timestamp(),
			lease_token=NULL,lease_until=NULL,next_attempt_at=NULL,last_error='' WHERE asset_id=? AND state='deleting' AND lease_token=?`, item.AssetID, item.LeaseToken)
		if result.Error != nil || result.RowsAffected == 0 {
			return result.Error
		}
		if err := tx.Exec(`DELETE FROM asset_library_items WHERE asset_id=? AND user_id=?`, item.AssetID, item.UserID).Error; err != nil {
			return err
		}
		if err := tx.Exec(`DELETE FROM assets WHERE id=? AND user_id=?`, item.AssetID, item.UserID).Error; err != nil {
			return err
		}
		return lifecycleAudit(tx, item.AssetID, 0, "deleted", strconv.FormatInt(item.ByteSize, 10))
	})
}

// RetryOwnerCleanup 重试本人可恢复的自助删除任务。
func (r *StorageLifecycleRepository) RetryOwnerCleanup(ctx context.Context, owner, id uint64) error {
	return r.WithTx(ctx, func(tx *gorm.DB) error {
		item, err := lifecycleItem(tx, id)
		if err != nil {
			return err
		}
		if item.UserID != owner || !item.SelfService {
			return ErrNotFound
		}
		if item.Attempts >= 8 {
			return ErrStorageLifecycleConflict
		}
		switch item.LastError {
		case "storage_unavailable", "delete_failed", "deletion_unconfirmed", "delete_start_unconfirmed":
			return retryLifecycleItem(tx, owner, id)
		default:
			return ErrStorageLifecycleConflict
		}
	})
}

func lifecycleRetry(tx *gorm.DB, item model.StorageLifecycleItem, failure string) error {
	result := tx.Exec(`UPDATE storage_lifecycle_items SET lease_token=NULL,lease_until=NULL,last_error=?,updated_at=clock_timestamp(),
		next_attempt_at=CASE WHEN ? THEN clock_timestamp() + make_interval(secs => ?) END
		WHERE asset_id=? AND state='deleting' AND lease_token=?`,
		failure, retryableLifecycleFailure(failure) && item.Attempts < 8, 15*(1<<min(item.Attempts, 8)), item.AssetID, item.LeaseToken)
	if result.Error != nil || result.RowsAffected == 0 {
		return result.Error
	}
	return lifecycleAudit(tx, item.AssetID, 0, "delete_retry", failure)
}

func retryableLifecycleFailure(failure string) bool {
	switch failure {
	case "storage_unavailable", "delete_failed", "deletion_unconfirmed", "delete_start_unconfirmed":
		return true
	default:
		return false
	}
}

// RetryDelete 重排未被其他实例领取的删除任务。
func (r *StorageLifecycleRepository) RetryDelete(ctx context.Context, actor uint64, assetID uint64) error {
	return r.WithTx(ctx, func(tx *gorm.DB) error {
		return retryLifecycleItem(tx, actor, assetID)
	})
}

func retryLifecycleItem(tx *gorm.DB, actor, assetID uint64) error {
	result := tx.Exec(`UPDATE storage_lifecycle_items SET next_attempt_at=clock_timestamp(),updated_at=clock_timestamp() WHERE asset_id=? AND state='deleting'
		AND (lease_until IS NULL OR lease_until < clock_timestamp())`, assetID)
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected == 0 {
		return ErrStorageLifecycleConflict
	}
	return lifecycleAudit(tx, assetID, actor, "retry_requested", "")
}

// Hidden 查询素材是否暂停对应用读取端可见。
func (r *StorageLifecycleRepository) Hidden(ctx context.Context, assetID uint64) (bool, error) {
	var hidden bool
	err := r.db.WithContext(ctx).Raw(`SELECT EXISTS (SELECT 1 FROM storage_lifecycle_items WHERE asset_id=?
		AND state IN ('trashed','deleting','deleted'))`, assetID).Scan(&hidden).Error
	return hidden, err
}
