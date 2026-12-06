package repository

import (
	"context"
	"time"

	"gorm.io/gorm/clause"

	"video-canvas/internal/model"
)

// StorageProbeTime 返回数据库时间，供各实例按探测开始时间排序。
func (r *StorageConfigRepository) StorageProbeTime(ctx context.Context) (time.Time, error) {
	return storageQuotaNow(r.db.WithContext(ctx))
}

// SaveStorageHealth 保留最新配置版本对应的检测结果。
func (r *StorageConfigRepository) SaveStorageHealth(ctx context.Context, check *model.StorageHealthCheck) error {
	return r.db.WithContext(ctx).Clauses(clause.OnConflict{
		Columns:   []clause.Column{{Name: "storage_id"}},
		DoUpdates: clause.AssignmentColumns([]string{"version", "checked_at", "result"}),
		Where: clause.Where{Exprs: []clause.Expression{clause.Expr{SQL: `storage_health_checks.version < excluded.version OR
			(storage_health_checks.version = excluded.version AND storage_health_checks.checked_at <= excluded.checked_at)`}}},
	}).Create(check).Error
}

// StorageObservation 聚合桶的写入、基线、检测和告警设置。
type StorageObservation struct {
	StorageID     uint64
	LastWrite     *time.Time
	SevenDayBase  *int64
	BaseSampledAt *time.Time
	FailedTasks   int64
	HealthVersion int
	CheckedAt     *time.Time
	Result        model.JSONText
	CapacityBytes int64
	GrowthBytes   int64
}

// StorageObservations 批量读取桶运维的辅助数据。
func (r *StorageConfigRepository) StorageObservations(ctx context.Context, now time.Time) ([]StorageObservation, error) {
	var rows []StorageObservation
	err := r.db.WithContext(ctx).Raw(`SELECT cfg.id AS storage_id, writes.last_write,
		prior.bytes AS seven_day_base, prior.sampled_at AS base_sampled_at,
		COALESCE(tasks.failed_tasks, 0) AS failed_tasks, COALESCE(health.version, 0) AS health_version,
		health.checked_at, health.result, COALESCE(alert.capacity_bytes, 0) AS capacity_bytes,
		COALESCE(alert.growth_bytes, 0) AS growth_bytes
		FROM storage_configs cfg
		LEFT JOIN (SELECT storage_id, max(created_at) AS last_write FROM assets GROUP BY storage_id) writes ON writes.storage_id = cfg.id
		LEFT JOIN (SELECT output_storage_id, count(*) AS failed_tasks FROM generation_tasks
			WHERE status = 'failed' AND updated_at >= ? GROUP BY output_storage_id) tasks ON tasks.output_storage_id = cfg.id
		LEFT JOIN storage_usage_samples prior ON prior.storage_id = cfg.id AND prior.sample_day = CAST(? AS date)
		LEFT JOIN storage_health_checks health ON health.storage_id = cfg.id
		LEFT JOIN storage_alert_settings alert ON alert.storage_id = cfg.id`, now.Add(-24*time.Hour), now.UTC().AddDate(0, 0, -7).Format(time.DateOnly)).Scan(&rows).Error
	return rows, err
}

// SampleStorageUsage 每个 UTC 日期为活跃桶保存一次容量快照。
func (r *StorageConfigRepository) SampleStorageUsage(ctx context.Context) error {
	return r.db.WithContext(ctx).Exec(`WITH today AS (SELECT (clock_timestamp() AT TIME ZONE 'UTC')::date AS sample_day)
		INSERT INTO storage_usage_samples (storage_id, sample_day, bytes, sampled_at)
		SELECT cfg.id, today.sample_day, COALESCE(usage.bytes, 0), clock_timestamp()
		FROM storage_configs cfg CROSS JOIN today
		LEFT JOIN (SELECT storage_id, sum(byte_size) AS bytes FROM assets
			WHERE public_url = '' AND source <> 'official' AND byte_size > 0 GROUP BY storage_id) usage ON usage.storage_id = cfg.id
		WHERE cfg.retired_at IS NULL AND NOT EXISTS (SELECT 1 FROM storage_usage_samples s
			WHERE s.storage_id = cfg.id AND s.sample_day = today.sample_day)
		ON CONFLICT DO NOTHING`).Error
}

// SaveStorageAlerts 保存桶级告警阈值。
func (r *StorageConfigRepository) SaveStorageAlerts(ctx context.Context, settings *model.StorageAlertSetting) error {
	return r.db.WithContext(ctx).Clauses(clause.OnConflict{UpdateAll: true}).Create(settings).Error
}
