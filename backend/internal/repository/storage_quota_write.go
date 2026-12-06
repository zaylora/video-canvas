package repository

import (
	"context"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"video-canvas/internal/model"
)

// BeginWrite 在上传到存储前记录对象位置并预留字节。
func (r *StorageQuotaRepository) BeginWrite(ctx context.Context, asset *model.Asset) error {
	var taskID uint64
	if asset.TaskID != nil {
		taskID = *asset.TaskID
	}
	return r.BeginWriteForTask(ctx, asset, taskID)
}

// BeginWriteForTask 为写入分配任务预留并持久化对象位置。
func (r *StorageQuotaRepository) BeginWriteForTask(ctx context.Context, asset *model.Asset, taskID uint64) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := lockStorageTarget(tx, asset.StorageID, asset.ExpectedStorageVersion); err != nil {
			return err
		}
		operationKey := "write:" + asset.StorageKey
		covered, err := r.reserveAssetWrite(tx, operationKey, asset, taskID)
		if err != nil {
			return err
		}
		return tx.Exec(`INSERT INTO storage_quota_writes (storage_key, storage_id, user_id, operation_key, parent_task_id, parent_bytes, parent_policy_id, cleanup_after)
			VALUES (?, ?, ?, ?, NULLIF(?, 0), ?, NULLIF(?, 0), clock_timestamp() + interval '2 hours')`,
			asset.StorageKey, asset.StorageID, asset.UserID, operationKey, taskID, covered.Bytes, covered.PolicyID).Error
	})
}

// QueueWriteCleanup 提前安排失败写入的对象补偿。
func (r *StorageQuotaRepository) QueueWriteCleanup(ctx context.Context, storageID uint64, key string) (bool, error) {
	result := r.db.WithContext(ctx).Exec(`UPDATE storage_quota_writes
		SET cleanup_after = LEAST(cleanup_after, clock_timestamp() + interval '5 minutes')
	WHERE storage_id = ? AND storage_key = ? AND cleaned_at IS NULL`, storageID, key)
	return result.RowsAffected > 0, result.Error
}

// ClaimExpiredWrites 为待补偿对象领取可恢复的清理租约。
func (r *StorageQuotaRepository) ClaimExpiredWrites(ctx context.Context, limit int) ([]model.StoragePendingWrite, error) {
	var rows []model.StoragePendingWrite
	err := r.db.WithContext(ctx).Raw(`WITH expired AS (
		SELECT storage_key FROM storage_quota_writes WHERE cleanup_after <= clock_timestamp() AND cleaned_at IS NULL
		AND (cleanup_lease_until IS NULL OR cleanup_lease_until <= clock_timestamp())
		ORDER BY GREATEST(cleanup_after, cleanup_lease_until), storage_key LIMIT ? FOR UPDATE SKIP LOCKED
	)
	UPDATE storage_quota_writes AS w SET cleanup_lease_until = clock_timestamp() + interval '5 minutes', cleanup_token = ?
	FROM expired WHERE w.storage_key = expired.storage_key
	RETURNING w.storage_id, w.storage_key, w.operation_key, w.cleanup_token`, max(1, min(limit, 200)), uuid.NewString()).Scan(&rows).Error
	return rows, err
}

// FinishWriteCleanup 在删除成功后释放待补偿对象的预留。
func (r *StorageQuotaRepository) FinishWriteCleanup(ctx context.Context, write model.StoragePendingWrite) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var cleaned model.StorageQuotaWrite
		deleted := tx.Raw(`UPDATE storage_quota_writes SET cleaned_at = clock_timestamp()
			WHERE storage_key = ? AND cleanup_token = ? AND cleaned_at IS NULL
			RETURNING operation_key, user_id, parent_task_id, parent_bytes, parent_policy_id`, write.StorageKey, write.CleanupToken).Scan(&cleaned)
		if deleted.Error != nil || deleted.RowsAffected == 0 {
			return deleted.Error
		}
		if err := restoreGenerationStorage(tx, cleaned); err != nil {
			return err
		}
		operation, err := lockStorageOperation(tx, cleaned.OperationKey)
		if err != nil {
			return err
		}
		return closeStorageOperation(tx, operation, "released")
	})
}
