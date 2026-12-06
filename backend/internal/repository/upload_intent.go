package repository

import (
	"context"
	"errors"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"video-canvas/internal/model"
)

// UploadIntentRepository 浏览器直传上传意图的数据访问。
type UploadIntentRepository struct {
	db    *gorm.DB
	quota *StorageQuotaRepository
}

// NewUploadIntentRepository 创建上传意图仓储。
func NewUploadIntentRepository(db *gorm.DB) *UploadIntentRepository {
	return &UploadIntentRepository{db: db}
}

// NewQuotaUploadIntentRepository 创建支持配额预留与暂存对象的上传意图仓储。
func NewQuotaUploadIntentRepository(db *gorm.DB, quota *StorageQuotaRepository) *UploadIntentRepository {
	return &UploadIntentRepository{db: db, quota: quota}
}

func directStorageOperation(key string) string { return "direct:" + key }

// Create 插入一条上传意图，成功后 in.ID 已回填。
func (r *UploadIntentRepository) Create(ctx context.Context, in *model.AssetUploadIntent) error {
	if r.quota == nil {
		return r.db.WithContext(ctx).Create(in).Error
	}
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := lockStorageTarget(tx, in.StorageID, in.ExpectedStorageVersion); err != nil {
			return err
		}
		if err := r.quota.reserve(tx, directStorageOperation(in.StorageKey), map[uint64]int64{in.UserID: in.DeclaredSize}); err != nil {
			return err
		}
		return tx.Create(in).Error
	})
}

// GetByID 按 ID 并限定申请人查询；查不到或不属于该用户都返回 ErrNotFound。
func (r *UploadIntentRepository) GetByID(ctx context.Context, userID, id uint64) (*model.AssetUploadIntent, error) {
	var in model.AssetUploadIntent
	if err := r.db.WithContext(ctx).Where("id = ? AND user_id = ?", id, userID).First(&in).Error; err != nil {
		return nil, translate(err)
	}
	return &in, nil
}

// Complete 标记意图已完成登记。只有还没完成的意图才会被标记；已完成或不存在返回 ErrNotFound，
// 这样同一个意图重复提交 complete 只有第一次生效。
func (r *UploadIntentRepository) Complete(ctx context.Context, id uint64, at time.Time) error {
	res := r.db.WithContext(ctx).Model(&model.AssetUploadIntent{}).
		Where("id = ? AND completed_at IS NULL", id).UpdateColumn("completed_at", at)
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected == 0 {
		return ErrNotFound
	}
	return nil
}

// ListExpired 按应清理时间返回过期意图，包含未登记的意图和已登记但仍有暂存对象的意图。
func (r *UploadIntentRepository) ListExpired(ctx context.Context, now time.Time, limit int) ([]model.AssetUploadIntent, error) {
	if limit <= 0 {
		limit = defaultListLimit
	}
	var rows []model.AssetUploadIntent
	query := r.db.WithContext(ctx).Where("cleanup_retry_at IS NULL OR cleanup_retry_at <= ?", now)
	order := "GREATEST(expires_at, cleanup_retry_at), id"
	if r.quota == nil {
		query = query.Where("completed_at IS NULL AND expires_at <= ?", now)
	} else {
		query = query.Where("expires_at <= ? AND (completed_at IS NULL OR (staging_key <> '' AND staging_cleaned_at IS NULL))", now.Add(-time.Hour))
		order = "GREATEST(expires_at + interval '1 hour', cleanup_retry_at), id"
	}
	err := query.Order(order).Limit(limit).Find(&rows).Error
	return rows, err
}

// DeferCleanup 推迟失败意图的重试，保留对象位置和预留供后续补偿。
func (r *UploadIntentRepository) DeferCleanup(ctx context.Context, id uint64) error {
	return r.db.WithContext(ctx).Exec(`UPDATE asset_upload_intents SET cleanup_retry_at = clock_timestamp() + interval '15 minutes'
		WHERE id = ? AND (completed_at IS NULL OR (staging_key <> '' AND staging_cleaned_at IS NULL))`, id).Error
}

// Delete 删除一条意图；不存在不算错误。
func (r *UploadIntentRepository) Delete(ctx context.Context, id uint64) error {
	if r.quota == nil {
		return r.db.WithContext(ctx).Delete(&model.AssetUploadIntent{}, id).Error
	}
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		intent, err := lockedUploadIntent(tx, id)
		if errors.Is(err, ErrNotFound) {
			return nil
		}
		if err != nil || intent.CompletedAt != nil {
			return err
		}
		if err := finishUploadReservation(tx, intent.StorageKey, "released"); err != nil {
			return err
		}
		return tx.Delete(&intent).Error
	})
}

func lockedUploadIntent(tx *gorm.DB, id uint64) (model.AssetUploadIntent, error) {
	var intent model.AssetUploadIntent
	err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).First(&intent, id).Error
	return intent, translate(err)
}

func finishUploadReservation(tx *gorm.DB, storageKey, state string) error {
	operation, err := lockStorageOperation(tx, directStorageOperation(storageKey))
	if errors.Is(err, ErrNotFound) {
		return nil
	}
	if err != nil {
		return err
	}
	return closeStorageOperation(tx, operation, state)
}

// CompleteAsset 在同一事务内登记素材、完成意图并结算预留。
func (r *UploadIntentRepository) CompleteAsset(ctx context.Context, id uint64, at time.Time, asset *model.Asset) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		intent, err := lockedUploadIntent(tx, id)
		if err != nil {
			return err
		}
		if intent.UserID != asset.UserID || intent.StorageKey != asset.StorageKey || intent.StorageID != asset.StorageID || intent.DeclaredSize != asset.ByteSize {
			return ErrStorageQuotaInvalid
		}
		if intent.CompletedAt != nil {
			return translate(tx.First(asset, "storage_key = ? AND user_id = ?", intent.StorageKey, intent.UserID).Error)
		}
		now, err := storageQuotaNow(tx)
		if err != nil {
			return err
		}
		if intent.CancelledAt != nil || !now.Before(intent.ExpiresAt) {
			return ErrNotFound
		}
		return r.saveCompletedAsset(tx, intent, at, asset)
	})
}

// Cancel 标记申请不可登记，保留对象位置和预留直到上传窗口关闭。
func (r *UploadIntentRepository) Cancel(ctx context.Context, userID, id uint64) error {
	result := r.db.WithContext(ctx).Exec(`UPDATE asset_upload_intents SET cancelled_at = COALESCE(cancelled_at, clock_timestamp())
		WHERE id = ? AND user_id = ? AND completed_at IS NULL`, id, userID)
	if result.Error == nil && result.RowsAffected == 0 {
		return ErrNotFound
	}
	return result.Error
}

// UsesUploadStaging 报告此仓储是否启用了独立直传暂存键。
func (r *UploadIntentRepository) UsesUploadStaging() bool { return r.quota != nil }

// LeasePromotion 领取将暂存对象复制到正式键的短期租约。
func (r *UploadIntentRepository) LeasePromotion(ctx context.Context, id uint64) (time.Time, error) {
	var acquired struct{ Lease time.Time }
	err := r.db.WithContext(ctx).Raw(`UPDATE asset_upload_intents SET completion_lease_until = clock_timestamp() + interval '3 minutes'
		WHERE id = ? AND completed_at IS NULL AND cancelled_at IS NULL AND expires_at > clock_timestamp()
		AND (completion_lease_until IS NULL OR completion_lease_until <= clock_timestamp()) RETURNING completion_lease_until AS lease`, id).Scan(&acquired).Error
	if err == nil && acquired.Lease.IsZero() {
		return time.Time{}, ErrRevisionConflict
	}
	return acquired.Lease, err
}

// ReleasePromotion 释放仍归本次调用的复制租约。
func (r *UploadIntentRepository) ReleasePromotion(ctx context.Context, id uint64, lease time.Time) error {
	return r.db.WithContext(ctx).Exec(`UPDATE asset_upload_intents SET completion_lease_until = NULL
		WHERE id = ? AND completion_lease_until = ?`, id, lease).Error
}

// MarkStagingCleaned 记录已登记素材的暂存对象已清理。
func (r *UploadIntentRepository) MarkStagingCleaned(ctx context.Context, id uint64) error {
	return r.db.WithContext(ctx).Exec(`UPDATE asset_upload_intents SET staging_cleaned_at = clock_timestamp()
		WHERE id = ? AND completed_at IS NOT NULL`, id).Error
}

func (r *UploadIntentRepository) saveCompletedAsset(tx *gorm.DB, intent model.AssetUploadIntent, at time.Time, asset *model.Asset) error {
	if err := lockStorageAccount(tx, intent.UserID); err != nil {
		return err
	}
	insert := tx.Clauses(clause.OnConflict{Columns: []clause.Column{{Name: "storage_key"}}, DoNothing: true}).Create(asset)
	if insert.Error != nil {
		return insert.Error
	}
	if insert.RowsAffected == 0 {
		if err := translate(tx.First(asset, "storage_key = ? AND user_id = ?", intent.StorageKey, intent.UserID).Error); err != nil {
			return err
		}
	}
	if r.quota != nil {
		if err := finishUploadReservation(tx, intent.StorageKey, "settled"); err != nil {
			return err
		}
	}
	return tx.Model(&intent).UpdateColumn("completed_at", at).Error
}
