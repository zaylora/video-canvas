package repository

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"video-canvas/internal/model"
)

// AssetVariantRepository 持久化素材变体预生成状态。
type AssetVariantRepository struct{ db *gorm.DB }

// NewAssetVariantRepository 创建素材变体仓储。
func NewAssetVariantRepository(db *gorm.DB) *AssetVariantRepository {
	return &AssetVariantRepository{db: db}
}

// AssetVariantEnqueuer 在调用方给出的事务里为变体记录创建 River job。
type AssetVariantEnqueuer interface {
	EnqueueAssetVariantTx(ctx context.Context, tx *sql.Tx, id uint64) error
}

// CreatePending 创建变体记录；重复时返回已有记录。记录和 River job 在同一事务提交，入队失败整体回滚。
// 状态为 pending / failed（还没有派生对象）的记录需要入队，River 的唯一约束去掉重复 job；
// 厂商停用后允许将 not_needed 恢复成 pending，ready 始终不重复入队。
func (r *AssetVariantRepository) CreatePending(ctx context.Context, v *model.AssetVariant, enqueue AssetVariantEnqueuer) error {
	requested := v.Status
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(v).Error; err != nil {
			return err
		}
		if v.ID == 0 {
			if err := tx.Where("asset_id = ? AND variant = ?", v.AssetID, v.Variant).First(v).Error; err != nil {
				return translate(err)
			}
		}
		if requested == model.AssetVariantPending && v.Status == model.AssetVariantNotNeeded {
			// 并发请求只能有一个恢复任务，状态更新和新 job 必须共同提交或回滚。
			result := tx.Model(v).Where("status = ?", model.AssetVariantNotNeeded).Update("status", model.AssetVariantPending)
			if result.Error != nil || result.RowsAffected == 0 {
				return result.Error
			}
			v.Status = model.AssetVariantPending
		}
		if v.Status != model.AssetVariantPending && v.Status != model.AssetVariantFailed {
			return nil
		}
		conn, ok := tx.Statement.ConnPool.(*sql.Tx)
		if !ok || enqueue == nil {
			return errors.New("素材变体队列未配置")
		}
		return enqueue.EnqueueAssetVariantTx(ctx, conn, v.ID)
	})
}

// Get 按素材和变体查询记录，不存在返回 ErrNotFound。
func (r *AssetVariantRepository) Get(ctx context.Context, assetID uint64, variant string, out *model.AssetVariant) error {
	return translate(r.db.WithContext(ctx).Where("asset_id = ? AND variant = ?", assetID, variant).First(out).Error)
}

// GetByID 按主键查询变体记录，不存在返回 ErrNotFound。
func (r *AssetVariantRepository) GetByID(ctx context.Context, id uint64) (*model.AssetVariant, error) {
	var v model.AssetVariant
	if err := r.db.WithContext(ctx).First(&v, id).Error; err != nil {
		return nil, translate(err)
	}
	return &v, nil
}

// MarkRunning 抢占待处理记录并增加尝试次数，已完成记录不再重复处理。
func (r *AssetVariantRepository) MarkRunning(ctx context.Context, id uint64) (*model.AssetVariant, error) {
	var v model.AssetVariant
	err := r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).First(&v, id).Error; err != nil {
			return translate(err)
		}
		if v.Status == model.AssetVariantReady || v.Status == model.AssetVariantNotNeeded {
			return nil
		}
		v.Status = model.AssetVariantRunning
		v.Attempts++
		v.LastError = ""
		return tx.Model(&v).Updates(map[string]any{"status": v.Status, "attempts": v.Attempts, "last_error": ""}).Error
	})
	if err != nil {
		return nil, err
	}
	return &v, nil
}

// MarkReady 写入派生对象定位并标记完成。
func (r *AssetVariantRepository) MarkReady(ctx context.Context, id uint64, storageID uint64, key string) error {
	return r.db.WithContext(ctx).Model(&model.AssetVariant{}).Where("id = ?", id).
		Updates(map[string]any{"status": model.AssetVariantReady, "storage_id": storageID, "storage_key": key, "last_error": "", "next_attempt_at": nil}).Error
}

// MarkFailed 记录固定错误分类并安排下一次重试。
func (r *AssetVariantRepository) MarkFailed(ctx context.Context, id uint64, message string, next time.Time) error {
	return r.db.WithContext(ctx).Model(&model.AssetVariant{}).Where("id = ?", id).
		Updates(map[string]any{"status": model.AssetVariantFailed, "last_error": message, "next_attempt_at": next}).Error
}

// DeleteByAsset 删除素材的全部变体记录。
func (r *AssetVariantRepository) DeleteByAsset(ctx context.Context, assetID uint64) error {
	return r.db.WithContext(ctx).Where("asset_id = ?", assetID).Delete(&model.AssetVariant{}).Error
}
