package repository

import (
	"context"

	"gorm.io/gorm"

	"video-canvas/internal/model"
)

// SetCleanupHold 记录保护或解除保护，并写入审计。
func (r *StorageLifecycleRepository) SetCleanupHold(ctx context.Context, actor, id uint64, reason string) error {
	return r.WithTx(ctx, func(tx *gorm.DB) error {
		if err := lockLifecycleReferences(tx); err != nil {
			return err
		}
		asset, err := lifecycleAsset(tx, 0, id)
		if err != nil {
			return err
		}
		if reason == "" {
			if err := tx.Exec(`DELETE FROM storage_cleanup_holds WHERE asset_id=?`, id).Error; err != nil {
				return err
			}
			return lifecycleAudit(tx, id, actor, "hold_removed", "")
		}
		return applyCleanupHold(tx, actor, asset, reason)
	})
}

func applyCleanupHold(tx *gorm.DB, actor uint64, asset model.Asset, reason string) error {
	var item model.StorageLifecycleItem
	if err := tx.Raw(`SELECT * FROM storage_lifecycle_items WHERE asset_id=?`, asset.ID).Scan(&item).Error; err != nil {
		return err
	}
	switch item.State {
	case "deleting", "deleted":
		return ErrStorageLifecycleConflict
	case "trashed":
		if err := lifecycleKeep(tx, actor, asset, item, "restore"); err != nil {
			return err
		}
	}
	if err := tx.Exec(`INSERT INTO storage_cleanup_holds(asset_id,reason,actor_id) VALUES (?,?,?)
		ON CONFLICT (asset_id) DO UPDATE SET reason=EXCLUDED.reason,actor_id=EXCLUDED.actor_id,created_at=clock_timestamp()`, asset.ID, reason, actor).Error; err != nil {
		return err
	}
	return lifecycleAudit(tx, asset.ID, actor, "hold_applied", reason)
}
