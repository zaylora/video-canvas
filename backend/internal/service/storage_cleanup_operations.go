package service

import (
	"context"
	"time"

	"video-canvas/internal/model"
	"video-canvas/internal/repository"
	"video-canvas/internal/storage"
)

// CleanupDeletionTasks 列出对账工作台中的删除异常。
func (s *StorageLifecycleService) CleanupDeletionTasks(ctx context.Context, filter model.CleanupDeletionFilter) ([]model.StorageLifecycleItem, error) {
	return s.repo.CleanupDeletionTasks(ctx, filter)
}

// InspectCleanupDeletion 核验任务原存储的版本状态与指定对象的版本，附带处理历史。
func (s *StorageLifecycleService) InspectCleanupDeletion(ctx context.Context, id uint64) (result model.CleanupDeletionInspection, err error) {
	items, err := s.repo.CleanupDeletionTasks(ctx, model.CleanupDeletionFilter{AssetID: id})
	if err != nil {
		return result, err
	}
	if len(items) == 0 {
		return result, lifecycleError(repository.ErrNotFound)
	}
	result.Task, result.VersionStatus = items[0], "unknown"
	result.Events, err = s.repo.Events(ctx, id)
	if err != nil || s.stores == nil {
		return result, err
	}
	checkCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	handle, lookupErr := s.stores.Get(checkCtx, result.Task.StorageID)
	if lookupErr != nil || handle == nil || handle.ID != result.Task.StorageID {
		return result, nil
	}
	if cloud, ok := handle.Storage.(interface {
		ReconciliationVersionStatus(context.Context) string
		ReconciliationObjectVersions(context.Context, string) (int, int, error)
	}); ok {
		result.VersionStatus = cloud.ReconciliationVersionStatus(checkCtx)
		versions, markers, readErr := cloud.ReconciliationObjectVersions(checkCtx, result.Task.StorageKey)
		if readErr == nil {
			result.Versions, result.DeleteMarkers = &versions, &markers
		}
	} else if handle.Provider == storage.ProviderLocal {
		result.VersionStatus = "local"
	}
	return result, nil
}
