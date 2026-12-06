package repository

import (
	"context"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"video-canvas/internal/model"
)

// StorageDependencies 返回各类对象和配置引用的数量。
func (r *StorageConfigRepository) StorageDependencies(ctx context.Context, id uint64) (model.StorageDependencies, error) {
	return storageDependencies(r.db.WithContext(ctx), id)
}

// RetireStorage 锁住配置后重新核对依赖并保存退役审计。
func (r *StorageConfigRepository) RetireStorage(ctx context.Context, actor, id uint64, version int, recoveryEvidence string) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := lockStorageSwitch(tx); err != nil {
			return err
		}
		var row model.StorageConfig
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Take(&row, id).Error; err != nil {
			return translate(err)
		}
		if row.IsDefault || row.Builtin {
			return ErrStorageIsDefault
		}
		if row.Version != version || row.RetiredAt != nil {
			return ErrRevisionConflict
		}
		counts, err := storageDependencies(tx, id)
		if err != nil {
			return err
		}
		if counts.Total() > 0 {
			return ErrInUse
		}
		if err := tx.Model(&row).Updates(map[string]any{"retired_at": gorm.Expr("clock_timestamp()"), "version": gorm.Expr("version + 1"), "updated_by": actor}).Error; err != nil {
			return err
		}
		return storageOpsAudit(tx, actor, id, "storage.retire", map[string]any{"recovery_evidence": recoveryEvidence})
	})
}
