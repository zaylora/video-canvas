package service

import (
	"context"
	"errors"

	"go.uber.org/zap"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/logger"
	"video-canvas/internal/repository"
	"video-canvas/internal/storage"
)

// overviewTarget 只向浏览器交付派生图。若缺少远景图，限制标准图的缓存时长，允许后台补图后升级。
func (s *AssetService) overviewTarget(ctx context.Context, h *storage.Handle, asset *model.Asset) (*FileTarget, error) {
	if s.variantScheduler == nil || asset.ID == 0 {
		return nil, errcode.ErrAssetNotFound
	}
	key, exact := s.variantScheduler.PreviewKey(ctx, asset, true)
	if key == "" {
		return nil, errcode.ErrAssetNotFound
	}
	target, err := s.targetOf(ctx, h, key, &model.Asset{StorageID: h.ID, StorageKey: key, Kind: "image"})
	if err != nil {
		return nil, err
	}
	if !exact && (target.Local != nil || target.MaxAge > variantFallbackMaxAge) {
		target.MaxAge = variantFallbackMaxAge
	}
	return target, nil
}

// PreviewKey 返回已生成的预览。第二个返回值表示是否命中请求的规格，空 key 表示暂时无图。
func (s *AssetVariantService) PreviewKey(ctx context.Context, asset *model.Asset, overview bool) (string, bool) {
	// 1. 普通协作预览也需为无记录的历史素材补标准图，不能一直等待从未入队的任务。
	if !overview {
		key := s.standardPreview(ctx, asset)
		return key, key != ""
	}

	// 2. 远景命中时只查一条变体记录，不打开源文件。
	var small model.AssetVariant
	lookup := s.variants.Get(ctx, asset.ID, model.AssetVariantOverview, &small)
	if lookup == nil && small.Status == model.AssetVariantReady && small.StorageKey != "" {
		return small.StorageKey, true
	}

	// 3. 只在标准 JPEG 已就绪且远景图尚无记录时入队。并发访问由数据库唯一键和 River 去重。
	key := s.standardPreview(ctx, asset)
	if key != "" && errors.Is(lookup, repository.ErrNotFound) {
		s.queueMissingVariant(ctx, asset, model.AssetVariantOverview)
	}
	return key, false
}

// standardPreview 为历史素材或原厂商已停用的素材异步补图。已有的运行或失败任务交给 River 管理。
func (s *AssetVariantService) standardPreview(ctx context.Context, asset *model.Asset) string {
	var standard model.AssetVariant
	variant := variantOfKind(asset.Kind)
	err := s.variants.Get(ctx, asset.ID, variant, &standard)
	if errors.Is(err, repository.ErrNotFound) || (err == nil && standard.Status == model.AssetVariantNotNeeded) {
		s.queueMissingVariant(ctx, asset, variant)
	}
	if err != nil || standard.Status != model.AssetVariantReady {
		return ""
	}
	return standard.StorageKey
}

// queueMissingVariant 仅登记任务，原件和预生成图的读写都交给工作队列。入队失败不影响现有图。
func (s *AssetVariantService) queueMissingVariant(ctx context.Context, asset *model.Asset, variant string) {
	if s.enqueuer == nil || ctx.Err() != nil {
		return
	}
	v := &model.AssetVariant{AssetID: asset.ID, Variant: variant, StorageID: asset.StorageID, Status: model.AssetVariantPending}
	if err := s.variants.CreatePending(ctx, v, s.enqueuer); err != nil && ctx.Err() == nil {
		logger.Warn("补充素材预览任务入队失败", zap.Uint64("asset_id", asset.ID), zap.String("variant", variant), zap.Error(err))
	}
}
