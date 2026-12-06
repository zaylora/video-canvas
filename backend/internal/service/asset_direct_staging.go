package service

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"time"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/repository"
	"video-canvas/internal/storage"
)

type stagedUploadIntents interface {
	UsesUploadStaging() bool
	LeasePromotion(context.Context, uint64) (time.Time, error)
	ReleasePromotion(context.Context, uint64, time.Time) error
	MarkStagingCleaned(context.Context, uint64) error
}

// CancelUploadIntent 停止未完成的直传登记，过期补偿后释放预留。
func (s *AssetService) CancelUploadIntent(ctx context.Context, userID, intentID uint64) error {
	intents, ok := s.intents.(interface {
		Cancel(context.Context, uint64, uint64) error
	})
	if !ok {
		return errcode.ErrUploadDirectDisabled
	}
	if err := intents.Cancel(ctx, userID, intentID); err != nil {
		if errors.Is(err, repository.ErrNotFound) {
			return errcode.ErrUploadIntentNotFound
		}
		return err
	}
	return nil
}

func signedUploadKey(intent *model.AssetUploadIntent) string {
	if intent.StagingKey != "" {
		return intent.StagingKey
	}
	return intent.StorageKey
}

// ProxyUploadIntent 中转上传并使用原直传意图登记素材。
func (s *AssetService) ProxyUploadIntent(ctx context.Context, userID, intentID uint64, body io.Reader) (*model.AssetView, error) {
	if body == nil {
		return nil, errcode.ErrAssetInvalid
	}
	return s.completeUpload(ctx, userID, intentID, body)
}

func (s *AssetService) completeProxyUpload(ctx context.Context, intent *model.AssetUploadIntent, handle *storage.Handle, stat storage.Statter, ranger storage.RangeOpener, body io.Reader) (*model.AssetView, error) {
	if intent.StagingKey == "" || intent.DeclaredSize <= 0 || intent.DeclaredSize > s.MaxUpload() {
		return nil, errcode.ErrUploadDirectDisabled
	}
	file, count, err := spoolAsset(ctx, body, intent.DeclaredSize)
	if err != nil {
		var read *assetReadError
		if errors.As(err, &read) {
			return nil, errcode.ErrAssetInvalid.WithMsg("上传中断或读取文件失败，请重试")
		}
		return nil, err
	}
	defer func() {
		_ = file.Close()
		_ = os.Remove(file.Name())
	}()
	if count != intent.DeclaredSize {
		return nil, errcode.ErrUploadSizeMismatch
	}
	return s.completeStagedUpload(ctx, intent, handle, stat, ranger, io.NewSectionReader(file, 0, count))
}

func (s *AssetService) completeStagedUpload(ctx context.Context, intent *model.AssetUploadIntent, handle *storage.Handle, stat storage.Statter, ranger storage.RangeOpener, proxy io.Reader) (*model.AssetView, error) {
	staged, ok := s.intents.(stagedUploadIntents)
	copier, copyOK := handle.Storage.(storage.Copier)
	if !ok || !copyOK {
		return nil, errcode.ErrUploadDirectDisabled
	}
	lease, err := staged.LeasePromotion(ctx, intent.ID)
	if errors.Is(err, repository.ErrRevisionConflict) {
		latest, getErr := s.intents.GetByID(ctx, intent.UserID, intent.ID)
		if getErr == nil && latest.CompletedAt != nil {
			return s.viewByKey(ctx, latest.StorageKey)
		}
		return nil, errcode.ErrAssetInvalid.WithMsg("正在确认上传，请稍后重试")
	}
	if err != nil {
		return nil, err
	}
	defer func() {
		work, cancel := context.WithTimeout(context.WithoutCancel(ctx), assetCleanupTimeout)
		defer cancel()
		_ = staged.ReleasePromotion(work, intent.ID, lease)
	}()
	work, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	if err := promoteUploadObject(work, intent, handle.Storage, stat, copier, proxy); err != nil {
		return nil, err
	}
	return s.completeDirectObject(work, intent, handle, stat, ranger)
}

func promoteUploadObject(ctx context.Context, intent *model.AssetUploadIntent, target storage.Storage, stat storage.Statter, copier storage.Copier, proxy io.Reader) error {
	if proxy != nil {
		return target.Put(ctx, intent.StorageKey, proxy, intent.DeclaredSize, intent.MimeType)
	}
	info, err := stat.Stat(ctx, intent.StagingKey)
	if errors.Is(err, storage.ErrNotFound) {
		return errcode.ErrAssetInvalid.WithMsg("文件尚未上传完成，请稍后重试")
	}
	if err != nil {
		return fmt.Errorf("读取暂存对象信息失败: %w", err)
	}
	if info.Size != intent.DeclaredSize {
		return errcode.ErrUploadSizeMismatch
	}
	return copier.Copy(ctx, intent.StagingKey, intent.StorageKey)
}

func (s *AssetService) cleanupDirectIntent(ctx context.Context, intent *model.AssetUploadIntent) error {
	work, cancel := context.WithTimeout(ctx, assetCleanupTimeout)
	defer cancel()
	handle, err := s.stores.Get(work, intent.StorageID)
	if err != nil {
		return err
	}
	if intent.StagingKey != "" {
		if err := handle.Storage.Delete(work, intent.StagingKey); err != nil && !errors.Is(err, storage.ErrNotFound) {
			return err
		}
	}
	if intent.CompletedAt != nil {
		return s.intents.(stagedUploadIntents).MarkStagingCleaned(work, intent.ID)
	}
	if err := s.deleteUnregisteredDirectObject(work, handle, intent); err != nil {
		return err
	}
	return s.intents.Delete(work, intent.ID)
}

func (s *AssetService) deleteUnregisteredDirectObject(ctx context.Context, handle *storage.Handle, intent *model.AssetUploadIntent) error {
	asset, err := s.repo.GetByStorageKey(ctx, intent.StorageKey)
	if err == nil && asset != nil {
		return s.intents.Complete(ctx, intent.ID, s.now())
	}
	if err != nil && !errors.Is(err, repository.ErrNotFound) {
		return err
	}
	err = handle.Storage.Delete(ctx, intent.StorageKey)
	if errors.Is(err, storage.ErrNotFound) {
		return nil
	}
	return err
}
