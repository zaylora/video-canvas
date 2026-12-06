package service

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/repository"
)

type storageOperationRepo interface {
	LatestStorageSwitch(context.Context) (*model.StorageSwitch, error)
	StorageSwitchState(context.Context) ([]model.StorageConfig, *model.StorageSwitch, error)
	SaveStoragePreview(context.Context, *model.StorageSwitch) error
	CommitStorageSwitch(context.Context, uint64, string) (*model.StorageSwitch, error)
	StorageDependencies(context.Context, uint64) (model.StorageDependencies, error)
	RetireStorage(context.Context, uint64, uint64, int, string) error
	StorageProbeTime(context.Context) (time.Time, error)
	SaveStorageHealth(context.Context, *model.StorageHealthCheck) error
	StorageObservations(context.Context, time.Time) ([]repository.StorageObservation, error)
	SaveStorageAlerts(context.Context, *model.StorageAlertSetting) error
	StorageInstances(context.Context, time.Time) ([]model.StorageInstanceObservation, error)
}

const storagePreflightTTL = 10 * time.Minute

// StorageSwitchPreview 向管理员展示目标检测与旧桶依赖。
type StorageSwitchPreview struct {
	model.StorageSwitch
	Allowed      bool                      `json:"allowed"`
	SourceName   string                    `json:"source_name"`
	TargetName   string                    `json:"target_name"`
	SourceUsage  model.StorageUsage        `json:"source_usage"`
	Dependencies model.StorageDependencies `json:"dependencies"`
}

// PreviewSwitch 检测目标并发出当前管理员可确认的预检。
func (s *StorageConfigService) PreviewSwitch(ctx context.Context, actor, targetID uint64, rollback bool, observedRevision *int64) (*StorageSwitchPreview, error) {
	ops, ok := s.repo.(storageOperationRepo)
	if !ok {
		return nil, errcode.ErrStorageUnavailable
	}
	latest, err := ops.LatestStorageSwitch(ctx)
	if err != nil {
		return nil, err
	}
	source, err := s.repo.GetDefault(ctx)
	if err != nil {
		return nil, storageNotFound(err)
	}
	kind := "switch"
	if rollback {
		if observedRevision == nil || *observedRevision != latest.Revision || latest.Revision == 0 || latest.TargetID != source.ID || latest.SourceID != targetID {
			return nil, errcode.ErrStoragePreflight
		}
		kind = "rollback"
	}
	target, err := s.repo.GetByID(ctx, targetID)
	if err != nil {
		return nil, storageNotFound(err)
	}
	if target.ID == source.ID || target.RetiredAt != nil {
		return nil, errcode.ErrStoragePreflight
	}
	return s.buildSwitchPreview(ctx, ops, actor, latest.Revision, kind, source, target)
}

func (s *StorageConfigService) buildSwitchPreview(ctx context.Context, ops storageOperationRepo, actor uint64, revision int64, kind string, source, target *model.StorageConfig) (*StorageSwitchPreview, error) {
	probe, checkedAt, err := s.checkStorageOperations(ctx, ops, target)
	if err != nil {
		return nil, err
	}
	raw, err := json.Marshal(probe)
	if err != nil {
		return nil, err
	}
	dependencies, err := ops.StorageDependencies(ctx, source.ID)
	if err != nil {
		return nil, err
	}
	usage, err := s.repo.AssetUsages(ctx, []uint64{source.ID})
	if err != nil {
		return nil, err
	}
	preview := &StorageSwitchPreview{Allowed: probe.OK, SourceName: source.Name, TargetName: target.Name, SourceUsage: usage[source.ID], Dependencies: dependencies}
	preview.StorageSwitch = model.StorageSwitch{ActorID: actor, SourceID: source.ID, TargetID: target.ID, TargetVersion: target.Version,
		ObservedRevision: revision, Kind: kind, Probe: raw, CheckedAt: checkedAt, ExpiresAt: checkedAt.Add(storagePreflightTTL)}
	if preview.Allowed {
		preview.Token = rand.Text()
		if err := ops.SaveStoragePreview(ctx, &preview.StorageSwitch); err != nil {
			return nil, err
		}
	}
	return preview, nil
}

// ConfirmSwitch 重验预检版本并提交新默认桶。
func (s *StorageConfigService) ConfirmSwitch(ctx context.Context, actor uint64, token string) (*model.StorageSwitch, error) {
	ops, ok := s.repo.(storageOperationRepo)
	if !ok {
		return nil, errcode.ErrStorageUnavailable
	}
	result, err := ops.CommitStorageSwitch(ctx, actor, token)
	if errors.Is(err, repository.ErrNotFound) || errors.Is(err, repository.ErrRevisionConflict) {
		return nil, errcode.ErrStoragePreflight
	}
	if err == nil {
		s.invalidate(0)
	}
	return result, err
}

// RetireBucket 确认恢复演练记录后退役无依赖的桶。
func (s *StorageConfigService) RetireBucket(ctx context.Context, actor, id uint64, version int, evidence string) error {
	ops, ok := s.repo.(storageOperationRepo)
	if !ok {
		return errcode.ErrStorageUnavailable
	}
	evidence = strings.TrimSpace(evidence)
	if evidence == "" {
		return errcode.ErrStorageInvalid.WithMsg("请填写备份恢复演练记录编号")
	}
	row, err := s.repo.GetByID(ctx, id)
	if err != nil {
		return storageNotFound(err)
	}
	if row.Builtin {
		return errcode.ErrStorageBuiltin
	}
	err = ops.RetireStorage(ctx, actor, id, version, evidence)
	switch {
	case errors.Is(err, repository.ErrInUse):
		return errcode.ErrStorageInUse.WithMsg("存储仍有依赖。请刷新存储详情并处理阻塞项")
	case errors.Is(err, repository.ErrStorageIsDefault):
		return errcode.ErrStorageIsDefault
	case errors.Is(err, repository.ErrRevisionConflict):
		return errcode.ErrStorageVersionConflict
	case err == nil:
		s.invalidate(id)
	}
	return storageNotFound(err)
}
