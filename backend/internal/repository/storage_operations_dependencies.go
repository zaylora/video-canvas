package repository

import (
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"video-canvas/internal/model"
)

func updateStorageWithDependencies(tx *gorm.DB, id uint64, version int, fields map[string]any) error {
	var row model.StorageConfig
	if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Take(&row, id).Error; err != nil {
		return translate(err)
	}
	if row.Version != version || row.RetiredAt != nil {
		return ErrRevisionConflict
	}
	if storageLocationChanged(row, fields) {
		if row.IsDefault {
			return ErrInUse
		}
		counts, err := storageDependencies(tx, id)
		if err != nil {
			return err
		}
		if counts.Total() > 0 {
			return ErrInUse
		}
	}
	return updateStorageConfig(tx, id, version, fields)
}

func storageLocationChanged(row model.StorageConfig, fields map[string]any) bool {
	current := map[string]string{"region": row.Region, "account_id": row.AccountID, "endpoint": row.Endpoint,
		"bucket": row.Bucket, "path_prefix": row.PathPrefix, "addressing": row.Addressing}
	for field, value := range current {
		if next, ok := fields[field]; ok && next != value {
			return true
		}
	}
	return false
}

func storageDependencies(db *gorm.DB, id uint64) (model.StorageDependencies, error) {
	var counts model.StorageDependencies
	err := db.Raw(`SELECT
		(SELECT count(*) FROM assets WHERE storage_id = @id) AS assets,
		(SELECT count(*) FROM asset_upload_intents WHERE storage_id = @id AND
			(completed_at IS NULL OR (staging_key <> '' AND staging_cleaned_at IS NULL))) AS uploads,
		(SELECT count(*) FROM storage_quota_writes WHERE storage_id = @id AND cleaned_at IS NULL) AS pending_writes,
		(SELECT count(*) FROM generation_tasks WHERE output_storage_id = @id AND status NOT IN ('succeeded','failed','canceled','expired')) AS generation,
		(SELECT count(*) FROM canvas_compose_jobs WHERE output_storage_id = @id AND status IN ('pending','running')) +
		(SELECT count(*) FROM drama_jobs WHERE output_storage_id = @id AND status IN ('queued','running')) AS compositions,
		(SELECT count(*) FROM users WHERE avatar_storage_id = @id) AS avatars,
		(SELECT count(*) FROM drama_presets WHERE preview_storage_id = @id) AS presets,
		(SELECT count(*) FROM agent_skill_imports WHERE storage_id = @id) +
		(SELECT count(*) FROM agent_skill_versions WHERE storage_id = @id) AS skills,
		(SELECT count(*) FROM image_processors WHERE storage_id = @id) AS processors,
		(SELECT count(*) FROM canvas_delivery_stages WHERE storage_id = @id) AS delivery_stages,
		(SELECT count(*) FROM canvas_media_drafts WHERE storage_id = @id) AS media_drafts`, map[string]any{"id": id}).Scan(&counts).Error
	return counts, err
}
