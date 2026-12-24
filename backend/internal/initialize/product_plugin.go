package initialize

import (
	"context"

	"gorm.io/gorm"

	"video-canvas/internal/handler"
	"video-canvas/internal/repository"
	"video-canvas/internal/service"
	"video-canvas/pkg/version"
)

// NewProductPluginHandler 组装实例插件的服务与事务。
func NewProductPluginHandler(db *gorm.DB) *handler.ProductPluginHandler {
	return handler.NewProductPluginHandler(newProductService(db))
}
func newProductService(db *gorm.DB) *service.ProductPluginService {
	repo := repository.NewProductPluginRepository(db)
	write := func(ctx context.Context, change service.ProductPluginMutation) error {
		return repo.WithTx(ctx, func(tx *repository.ProductPluginRepository) error {
			return writeProductPlugin(ctx, tx, change)
		})
	}
	return service.NewProductPluginService(repo, write, version.Version)
}

// writeProductPlugin 原子更新安装包、活动指针和审计记录。
func writeProductPlugin(ctx context.Context, tx *repository.ProductPluginRepository, change service.ProductPluginMutation) error {
	if change.Upload != nil {
		if err := tx.DeleteUpload(ctx, change.Upload.ActorID, change.Upload.Token); err != nil {
			return err
		}
	}
	if err := tx.WriteState(ctx, change.State); err != nil {
		return err
	}
	if change.Version != nil {
		if err := tx.WriteVersion(ctx, *change.Version); err != nil {
			return err
		}
	}
	if change.State.Active == "" {
		if err := tx.DeleteVersions(ctx, change.State.PluginID); err != nil {
			return err
		}
	}
	return tx.Audit(ctx, change.Audit)
}
