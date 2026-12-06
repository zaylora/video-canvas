package service

import (
	"context"
	"encoding/json"
	"time"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/repository"
	"video-canvas/internal/storage"
)

const storageHealthFreshFor = 24 * time.Hour

// BucketOperations 是单桶的容量、用途、检测和告警视图。
type BucketOperations struct {
	StorageID   uint64                    `json:"storage_id"`
	Name        string                    `json:"name"`
	Provider    string                    `json:"provider"`
	Region      string                    `json:"region"`
	Version     int                       `json:"version"`
	Builtin     bool                      `json:"builtin"`
	Purpose     string                    `json:"purpose"`
	Health      string                    `json:"health"`
	CheckedAt   *time.Time                `json:"checked_at"`
	Probe       *storage.ProbeResult      `json:"probe"`
	Usage       model.StorageUsage        `json:"usage"`
	LastWrite   *time.Time                `json:"last_write"`
	NetGrowth   *int64                    `json:"net_growth,string"`
	GrowthFrom  *time.Time                `json:"growth_from"`
	FailedTasks int64                     `json:"failed_tasks"`
	Thresholds  model.StorageAlertSetting `json:"thresholds"`
	Alerts      []string                  `json:"alerts"`
}

// StorageOperationsOverview 汇总桶与当前默认写入版本。
type StorageOperationsOverview struct {
	Buckets    []BucketOperations                 `json:"buckets"`
	CheckedAt  time.Time                          `json:"checked_at"`
	DefaultID  uint64                             `json:"default_id"`
	Revision   int64                              `json:"revision"`
	PreviousID uint64                             `json:"previous_id"`
	SwitchedAt *time.Time                         `json:"switched_at"`
	Instances  []model.StorageInstanceObservation `json:"instances"`
}

// StorageOverview 返回后台运维概览，按登记素材计算用量。
func (s *StorageConfigService) StorageOverview(ctx context.Context) (*StorageOperationsOverview, error) {
	ops, ok := s.repo.(storageOperationRepo)
	if !ok {
		return nil, errcode.ErrStorageUnavailable
	}
	rows, latest, err := ops.StorageSwitchState(ctx)
	if err != nil {
		return nil, err
	}
	usage, err := s.repo.AssetUsages(ctx, storageIDs(rows))
	if err != nil {
		return nil, err
	}
	now := s.now()
	instances, err := ops.StorageInstances(ctx, now)
	if err != nil {
		return nil, err
	}
	records, err := ops.StorageObservations(ctx, now)
	if err != nil {
		return nil, err
	}
	byID := make(map[uint64]repository.StorageObservation, len(records))
	for _, record := range records {
		byID[record.StorageID] = record
	}
	view := &StorageOperationsOverview{Buckets: make([]BucketOperations, 0, len(rows)), CheckedAt: now, Revision: latest.Revision,
		PreviousID: latest.SourceID, SwitchedAt: latest.CommittedAt, Instances: instances}
	for _, row := range rows {
		if row.IsDefault {
			view.DefaultID = row.ID
		}
		view.Buckets = append(view.Buckets, bucketOperations(row, usage[row.ID], byID[row.ID], now))
	}
	return view, nil
}

func storageIDs(rows []model.StorageConfig) []uint64 {
	ids := make([]uint64, 0, len(rows))
	for _, row := range rows {
		ids = append(ids, row.ID)
	}
	return ids
}

func storagePurpose(row model.StorageConfig, hasAssets bool) string {
	switch {
	case row.RetiredAt != nil:
		return "retired"
	case row.IsDefault:
		return "default"
	case hasAssets:
		return "historical"
	default:
		return "standby"
	}
}

func bucketOperations(row model.StorageConfig, usage model.StorageUsage, record repository.StorageObservation, now time.Time) BucketOperations {
	bucket := BucketOperations{StorageID: row.ID, Name: row.Name, Provider: row.Provider, Region: row.Region, Version: row.Version, Builtin: row.Builtin,
		Purpose: storagePurpose(row, record.LastWrite != nil), Health: "unchecked", CheckedAt: record.CheckedAt, Usage: usage, LastWrite: record.LastWrite, GrowthFrom: record.BaseSampledAt,
		FailedTasks: record.FailedTasks, Alerts: []string{}, Thresholds: model.StorageAlertSetting{StorageID: row.ID, CapacityBytes: record.CapacityBytes, GrowthBytes: record.GrowthBytes}}
	if record.SevenDayBase != nil {
		delta := usage.UsedBytes - *record.SevenDayBase
		bucket.NetGrowth = &delta
	}
	bucket.applyHealth(row.Version, record, now)
	if bucket.Purpose != "retired" {
		bucket.applyAlerts()
	}
	return bucket
}

func (b *BucketOperations) applyHealth(version int, record repository.StorageObservation, now time.Time) {
	var probe storage.ProbeResult
	if record.CheckedAt == nil || json.Unmarshal(record.Result, &probe) != nil {
		return
	}
	b.Probe = &probe
	switch {
	case version != record.HealthVersion || now.Sub(*record.CheckedAt) > storageHealthFreshFor:
		b.Health = "stale"
	case probe.OK:
		b.Health = "healthy"
	default:
		b.Health = "failed"
	}
}

func (b *BucketOperations) applyAlerts() {
	if b.Thresholds.CapacityBytes > 0 && b.Usage.UsedBytes >= b.Thresholds.CapacityBytes {
		b.Alerts = append(b.Alerts, "capacity")
	}
	if b.NetGrowth != nil && b.Thresholds.GrowthBytes > 0 && *b.NetGrowth >= b.Thresholds.GrowthBytes {
		b.Alerts = append(b.Alerts, "growth")
	}
	if b.Health == "stale" || b.Health == "failed" {
		b.Alerts = append(b.Alerts, b.Health)
	}
}

// CheckBucket 检测单桶的可用链路并记录配置版本。
func (s *StorageConfigService) CheckBucket(ctx context.Context, id uint64) (storage.ProbeResult, error) {
	ops, ok := s.repo.(storageOperationRepo)
	if !ok {
		return storage.ProbeResult{}, errcode.ErrStorageUnavailable
	}
	row, err := s.repo.GetByID(ctx, id)
	if err != nil || row.RetiredAt != nil {
		if err == nil {
			err = repository.ErrNotFound
		}
		return storage.ProbeResult{}, storageNotFound(err)
	}
	result, checkedAt, err := s.checkStorageOperations(ctx, ops, row)
	if err == nil {
		s.recordResult(ctx, id, result, checkedAt)
	}
	return result, err
}

func (s *StorageConfigService) checkStorageOperations(ctx context.Context, ops storageOperationRepo, row *model.StorageConfig) (storage.ProbeResult, time.Time, error) {
	work, cancel := context.WithTimeout(ctx, storageProbeTimeout)
	defer cancel()
	checkedAt, err := ops.StorageProbeTime(work)
	if err != nil {
		return storage.ProbeResult{}, time.Time{}, err
	}
	result, err := s.runOperationsProbe(work, row)
	if err != nil {
		return result, time.Time{}, err
	}
	for _, step := range result.Steps {
		if step.Issue != nil {
			step.Issue.Raw = ""
		}
	}
	raw, err := json.Marshal(result)
	if err != nil {
		return result, checkedAt, err
	}
	err = ops.SaveStorageHealth(ctx, &model.StorageHealthCheck{StorageID: row.ID, Version: row.Version, CheckedAt: checkedAt, Result: raw})
	return result, checkedAt, err
}

func (s *StorageConfigService) runOperationsProbe(ctx context.Context, row *model.StorageConfig) (storage.ProbeResult, error) {
	options := storage.ProbeOptions{Operations: true, DirectUpload: row.DirectUpload, SkipURLCheck: row.Builtin}
	if row.Provider == storage.ProviderLocal {
		local, err := storage.NewLocal(s.local)
		if err != nil {
			return storage.ProbeResult{}, errcode.ErrStorageUnavailable
		}
		return storage.Probe(ctx, local, options), nil
	}
	secret, err := s.secrets.Get(ctx, model.StorageSecretName(row.ID))
	if err != nil {
		return storage.ProbeResult{}, errcode.ErrStorageSecretUnset
	}
	if err := s.verifyStorageConfigVersion(ctx, row.ID, row.Version); err != nil {
		return storage.ProbeResult{}, errcode.ErrStorageVersionConflict
	}
	if _, builtinProber := s.prober.(defaultStorageProber); !builtinProber {
		return s.runProbe(ctx, specOf(row, secret))
	}
	store, err := storage.NewFromSpec(specOf(row, secret))
	if err != nil {
		return storage.ProbeResult{}, errcode.ErrStorageInvalid
	}
	return storage.Probe(ctx, store, options), nil
}

// SetBucketAlerts 验证并保存容量和增长阈值。
func (s *StorageConfigService) SetBucketAlerts(ctx context.Context, setting model.StorageAlertSetting) error {
	ops, ok := s.repo.(storageOperationRepo)
	if !ok {
		return errcode.ErrStorageUnavailable
	}
	if setting.CapacityBytes < 0 || setting.GrowthBytes < 0 {
		return errcode.ErrStorageInvalid
	}
	if _, err := s.repo.GetByID(ctx, setting.StorageID); err != nil {
		return storageNotFound(err)
	}
	return ops.SaveStorageAlerts(ctx, &setting)
}
