package repository

import (
	"context"
	"time"

	"video-canvas/internal/model"
)

// ObserveStorageInstance saves the observed default only if the configuration still agrees.
func (r *StorageConfigRepository) ObserveStorageInstance(ctx context.Context, id, hostname string, worker bool, storageID uint64) error {
	return r.db.WithContext(ctx).Exec(`INSERT INTO storage_instance_observations (id, hostname, worker, storage_id, revision, observed_at)
		SELECT ?, ?, ?, cfg.id, COALESCE((SELECT max(revision) FROM storage_switches), 0), clock_timestamp()
		FROM storage_configs cfg WHERE cfg.is_default AND cfg.id = ?
		ON CONFLICT (id) DO UPDATE SET storage_id = excluded.storage_id, revision = excluded.revision, observed_at = excluded.observed_at`,
		id, hostname, worker, storageID).Error
}

// StorageInstances returns recently seen server processes and their observed revisions.
func (r *StorageConfigRepository) StorageInstances(ctx context.Context, now time.Time) ([]model.StorageInstanceObservation, error) {
	rows := []model.StorageInstanceObservation{}
	err := r.db.WithContext(ctx).Where("observed_at >= ?", now.Add(-24*time.Hour)).Order("observed_at DESC").Find(&rows).Error
	return rows, err
}

// CleanupStorageInstances removes one batch of observations older than 48 hours.
func (r *StorageConfigRepository) CleanupStorageInstances(ctx context.Context) (int64, error) {
	result := r.db.WithContext(ctx).Exec(`WITH expired AS (
		SELECT id FROM storage_instance_observations
		WHERE observed_at < statement_timestamp() - INTERVAL '48 hours'
		ORDER BY observed_at
		LIMIT 500 FOR UPDATE SKIP LOCKED
	)
	DELETE FROM storage_instance_observations AS observation
	USING expired WHERE observation.id = expired.id`)
	return result.RowsAffected, result.Error
}
