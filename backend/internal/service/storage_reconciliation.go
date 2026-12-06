package service

import (
	"context"
	"errors"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/storage"
)

const reconciliationPageSize = 40

var managedReconciliationKey = regexp.MustCompile(`^[gu][0-9]+/[0-9]{6}/[a-zA-Z0-9_.-]+$`)

type reconciliationCloud interface {
	storage.Statter
	storage.BucketChecker
	ReconciliationPage(context.Context, string, int) ([]storage.ReconciliationObject, string, error)
	ReconciliationVersionStatus(context.Context) string
}

// ReconciliationFindings 根据工作台筛选读取异常。
func (s *StorageLifecycleService) ReconciliationFindings(ctx context.Context, filter model.StorageReconciliationFilter) ([]model.StorageReconciliationFinding, error) {
	return s.repo.ReconciliationFindings(ctx, filter)
}

// ReviewReconciliation 校验并提交复查结论。
func (s *StorageLifecycleService) ReviewReconciliation(ctx context.Context, actor, id, scan uint64, note string) error {
	note = strings.TrimSpace(note)
	if note == "" {
		return errcode.ErrInvalidParams
	}
	return lifecycleError(s.repo.ReviewReconciliation(ctx, actor, id, scan, note))
}

// ReconcileStorage 对指定云存储执行有界扫描。
func (s *StorageLifecycleService) ReconcileStorage(ctx context.Context, actor uint64, request model.StorageReconciliationScan) (model.StorageReconciliationResult, error) {
	var result model.StorageReconciliationResult
	if s.stores == nil {
		return result, errcode.ErrInvalidParams.WithMsg("当前存储不可对账")
	}
	ctx, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()
	handle, err := s.stores.Get(ctx, request.StorageID)
	if err != nil {
		return result, errcode.ErrInvalidParams.WithMsg("当前存储不可用")
	}
	cloud, ok := handle.Storage.(reconciliationCloud)
	if !ok || cloud.CheckBucket(ctx) != nil {
		return result, errcode.ErrInvalidParams.WithMsg("无法访问云存储，请检查存储配置与权限")
	}
	var findings []model.StorageReconciliationFinding
	var healthy []string
	if request.Direction == "remote" {
		result, findings, healthy, err = s.reconcileRemote(ctx, request, cloud)
	} else {
		result, findings, healthy, err = s.reconcileRegistered(ctx, request, cloud)
	}
	if err != nil {
		return result, err
	}
	result.VersionStatus = cloud.ReconciliationVersionStatus(ctx)
	if result.VersionStatus != "unversioned" {
		findings = append(findings, model.StorageReconciliationFinding{Kind: "versioning", Detail: result.VersionStatus})
	}
	return s.repo.SaveReconciliation(ctx, actor, request, handle.Version, result, findings, healthy)
}

func (s *StorageLifecycleService) reconcileRemote(ctx context.Context, request model.StorageReconciliationScan, cloud reconciliationCloud) (
	model.StorageReconciliationResult, []model.StorageReconciliationFinding, []string, error) {
	objects, next, err := cloud.ReconciliationPage(ctx, request.Cursor, reconciliationPageSize)
	if err != nil {
		return model.StorageReconciliationResult{}, nil, nil, errcode.ErrInvalidParams.WithMsg("无法读取云端对象列表")
	}
	var keys []string
	for _, object := range objects {
		if managedReconciliationKey.MatchString(object.Key) {
			keys = append(keys, object.Key)
		}
	}
	tracked, err := s.repo.ReconciliationTracked(ctx, request.StorageID, keys)
	if err != nil {
		return model.StorageReconciliationResult{}, nil, nil, err
	}
	var findings []model.StorageReconciliationFinding
	for _, object := range objects {
		if managedReconciliationKey.MatchString(object.Key) && !slices.Contains(tracked, object.Key) {
			findings = append(findings, model.StorageReconciliationFinding{ObjectKey: object.Key, Kind: "orphan", ByteSize: object.Size,
				Detail: object.LastModified.UTC().Format(time.RFC3339)})
		}
	}
	return model.StorageReconciliationResult{NextCursor: next, Checked: len(objects)}, findings, tracked, nil
}

func (s *StorageLifecycleService) reconcileRegistered(ctx context.Context, request model.StorageReconciliationScan, cloud reconciliationCloud) (
	model.StorageReconciliationResult, []model.StorageReconciliationFinding, []string, error) {
	var after uint64
	if request.Cursor != "" {
		parsed, err := strconv.ParseUint(request.Cursor, 10, 63)
		if err != nil {
			return model.StorageReconciliationResult{}, nil, nil, errcode.ErrInvalidParams
		}
		after = parsed
	}
	assets, err := s.repo.ReconciliationRegistered(ctx, request.StorageID, after, reconciliationPageSize+1)
	if err != nil {
		return model.StorageReconciliationResult{}, nil, nil, err
	}
	var result model.StorageReconciliationResult
	if len(assets) > reconciliationPageSize {
		assets = assets[:reconciliationPageSize]
		result.NextCursor = strconv.FormatUint(assets[len(assets)-1].ID, 10)
	}
	result.Checked = len(assets)
	findings, healthy := inspectRegisteredObjects(ctx, cloud, assets)
	return result, findings, healthy, ctx.Err()
}

func inspectRegisteredObjects(ctx context.Context, cloud reconciliationCloud, assets []model.Asset) ([]model.StorageReconciliationFinding, []string) {
	var findings []model.StorageReconciliationFinding
	var healthy []string
	for _, asset := range assets {
		stat, err := cloud.Stat(ctx, asset.StorageKey)
		finding := model.StorageReconciliationFinding{ObjectKey: asset.StorageKey, AssetID: asset.ID, UserID: asset.UserID, ByteSize: asset.ByteSize}
		switch {
		case errors.Is(err, storage.ErrNotFound):
			finding.Kind = "missing"
		case err != nil:
			finding.Kind = "visibility_unknown"
		case asset.ByteSize > 0 && stat.Size != asset.ByteSize:
			finding.Kind = "size_mismatch"
			finding.Detail = strconv.FormatInt(stat.Size, 10)
		default:
			healthy = append(healthy, asset.StorageKey)
			continue
		}
		findings = append(findings, finding)
	}
	return findings, healthy
}
