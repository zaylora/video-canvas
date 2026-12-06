package initialize

import (
	"context"
	"crypto/rand"
	"os"
	"time"

	"go.uber.org/zap"

	"video-canvas/internal/pkg/logger"
)

func (a *App) observeStorageInstances(ctx context.Context) {
	if a.storageOps == nil || a.storageRegistry == nil {
		return
	}
	id := rand.Text()
	hostname, _ := os.Hostname()
	ticker := time.NewTicker(10 * time.Second)
	defer ticker.Stop()
	for {
		a.observeStorageInstance(ctx, id, hostname)
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (a *App) observeStorageInstance(ctx context.Context, id, hostname string) {
	work, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	handle, err := a.storageRegistry.Default(work)
	if err == nil {
		err = a.storageOps.ObserveStorageInstance(work, id, hostname, a.cfg.AI.Worker.Enabled, handle.ID)
	}
	if err != nil && ctx.Err() == nil {
		logger.Warn("采集实例默认存储失败", zap.String("instance", id))
	}
}

func (a *App) cleanupStorageInstances(ctx context.Context) {
	if a.storageOps == nil {
		return
	}
	ticker := time.NewTicker(5 * time.Minute)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			work, cancel := context.WithTimeout(ctx, 5*time.Second)
			_, err := a.storageOps.CleanupStorageInstances(work)
			cancel()
			if err != nil && ctx.Err() == nil {
				logger.Warn("清理过期存储实例观测失败", zap.Error(err))
			}
		}
	}
}
