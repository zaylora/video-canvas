package initialize

import (
	"context"
	"time"

	"go.uber.org/zap"

	"video-canvas/internal/pkg/logger"
)

func (a *App) runStorageLifecycle(ctx context.Context) {
	if a.storageLifecycle == nil || !a.cfg.AI.Worker.Enabled {
		return
	}
	ticker := time.NewTicker(15 * time.Second)
	defer ticker.Stop()
	for {
		work, cancel := context.WithTimeout(ctx, time.Minute)
		err := a.storageLifecycle.Process(work)
		cancel()
		if err != nil && ctx.Err() == nil {
			logger.Warn("素材生命周期作业失败", zap.Error(err))
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}
