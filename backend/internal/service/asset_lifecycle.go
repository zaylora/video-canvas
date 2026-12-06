package service

import (
	"context"

	"video-canvas/internal/pkg/errcode"
)

type assetLifecycleVisibility interface {
	Hidden(context.Context, uint64) (bool, error)
}

type assetCleanupQueue interface {
	QueueLegacyAudioCleanup(context.Context, uint64, uint64) error
}

// SetLifecycleVisibility 接入素材读取时的回收状态检查。
func (s *AssetService) SetLifecycleVisibility(lifecycle assetLifecycleVisibility) {
	s.lifecycle = lifecycle
}

func (s *AssetService) checkLifecycleVisibility(ctx context.Context, id uint64) error {
	if s.lifecycle == nil || id == 0 {
		return nil
	}
	hidden, err := s.lifecycle.Hidden(ctx, id)
	if err == nil && hidden {
		return errcode.ErrAssetNotFound
	}
	return err
}
