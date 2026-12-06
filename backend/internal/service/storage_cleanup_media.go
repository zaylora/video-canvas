package service

import (
	"context"
	"errors"
	"io"
	"mime"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/storage"
)

// OpenCleanupMedia 代理有大小上限的安全预览，不产生可绕过回收状态的原文件链接。
func (s *StorageLifecycleService) OpenCleanupMedia(ctx context.Context, owner, id uint64) (io.ReadCloser, string, int64, error) {
	asset, err := s.repo.CleanupMediaAsset(ctx, owner, id)
	if err != nil {
		return nil, "", 0, lifecycleError(err)
	}
	mediaType, size := cleanupPreviewType(asset)
	if size <= 0 || s.stores == nil {
		return nil, "", 0, errcode.ErrAssetNotFound
	}
	handle, err := s.stores.Get(ctx, asset.StorageID)
	if err != nil || handle == nil || handle.ID != asset.StorageID {
		return nil, "", 0, errcode.ErrAssetNotFound
	}
	body, err := handle.Storage.Open(ctx, asset.StorageKey)
	if errors.Is(err, storage.ErrNotFound) {
		err = errcode.ErrAssetNotFound
	}
	return body, mediaType, size, err
}

func cleanupPreviewType(asset model.Asset) (string, int64) {
	mediaType, _, _ := mime.ParseMediaType(asset.MimeType)
	switch mediaType {
	case "text/plain", "text/markdown", "text/csv", "application/json":
		return "text/plain; charset=utf-8", min(asset.ByteSize, 64<<10)
	case "image/png", "image/jpeg", "image/webp", "image/gif", "image/avif", "audio/wav", "audio/mpeg", "audio/ogg", "audio/mp4", "video/mp4", "video/webm":
		if asset.ByteSize <= 32<<20 {
			return mediaType, asset.ByteSize
		}
	}
	return "", 0
}
