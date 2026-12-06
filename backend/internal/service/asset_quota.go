package service

import (
	"context"
	"errors"
	"time"

	"go.uber.org/zap"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/logger"
	"video-canvas/internal/repository"
	"video-canvas/internal/storage"
)

type assetQuotaWrites interface {
	BeginWrite(context.Context, *model.Asset) error
	BeginWriteForTask(context.Context, *model.Asset, uint64) error
	QueueWriteCleanup(context.Context, uint64, string) (bool, error)
	ClaimExpiredWrites(context.Context, int) ([]model.StoragePendingWrite, error)
	FinishWriteCleanup(context.Context, model.StoragePendingWrite) error
}

type storageGenerationContextKey struct{}

// SetQuotaWrites 为持久素材写入启用容量预留和失败补偿。
func (s *AssetService) SetQuotaWrites(quota assetQuotaWrites) { s.quotaWrites = quota }

func (s *AssetService) writeQuotaObject(ctx context.Context, asset *model.Asset, store storage.Storage, write func(context.Context) error) error {
	if s.quotaWrites == nil || asset.ByteSize <= 0 {
		err := write(ctx)
		if err != nil {
			s.cleanup(ctx, store, asset.StorageKey)
		}
		return err
	}
	if err := s.beginQuotaObject(ctx, asset); err != nil {
		if errors.Is(err, repository.ErrRevisionConflict) || errors.Is(err, repository.ErrNotFound) {
			return errcode.ErrStorageVersionConflict.WithMsg("存储配置已变化，请重试")
		}
		return storageQuotaError(err)
	}
	work, cancel := context.WithTimeout(ctx, 30*time.Minute)
	defer cancel()
	if err := write(work); err != nil {
		s.discardQuotaObject(ctx, store, asset.StorageID, asset.StorageKey)
		return err
	}
	return nil
}

func (s *AssetService) beginQuotaObject(ctx context.Context, asset *model.Asset) error {
	taskID, _ := ctx.Value(storageGenerationContextKey{}).(uint64)
	if taskID != 0 {
		return s.quotaWrites.BeginWriteForTask(ctx, asset, taskID)
	}
	return s.quotaWrites.BeginWrite(ctx, asset)
}

func (s *AssetService) queueQuotaCleanup(ctx context.Context, storageID uint64, key string) (bool, error) {
	if s.quotaWrites == nil {
		return false, nil
	}
	work, cancel := context.WithTimeout(context.WithoutCancel(ctx), assetCleanupTimeout)
	defer cancel()
	return s.quotaWrites.QueueWriteCleanup(work, storageID, key)
}

func (s *AssetService) discardQuotaObject(ctx context.Context, store storage.Storage, storageID uint64, key string) {
	if s.quotaWrites == nil {
		s.cleanup(ctx, store, key)
		return
	}
	if _, err := s.queueQuotaCleanup(ctx, storageID, key); err != nil {
		logger.Warn("安排素材写入补偿失败", zap.Uint64("storage_id", storageID), zap.Error(err))
	}
}

// CleanupQuotaWrites 清理过期未登记对象并释放对应预留。
func (s *AssetService) CleanupQuotaWrites(ctx context.Context, limit int) error {
	if s.quotaWrites == nil {
		return nil
	}
	writes, err := s.quotaWrites.ClaimExpiredWrites(ctx, limit)
	if err != nil {
		return err
	}
	var cleanupErrors []error
	for _, write := range writes {
		if err := s.cleanupQuotaWrite(ctx, write); err != nil {
			cleanupErrors = append(cleanupErrors, err)
		}
	}
	return errors.Join(cleanupErrors...)
}

func (s *AssetService) cleanupQuotaWrite(ctx context.Context, write model.StoragePendingWrite) error {
	work, cancel := context.WithTimeout(ctx, assetCleanupTimeout)
	defer cancel()
	handle, err := s.stores.Get(work, write.StorageID)
	if err != nil {
		return err
	}
	if err := handle.Storage.Delete(work, write.StorageKey); err != nil && !errors.Is(err, storage.ErrNotFound) {
		return err
	}
	return s.quotaWrites.FinishWriteCleanup(work, write)
}
