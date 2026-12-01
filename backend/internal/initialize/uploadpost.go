package initialize

import (
	"video-canvas/internal/config"
	"video-canvas/internal/service"
	"video-canvas/internal/uploadpost"
)

// newMarketingPublisher 按配置创建成片发布客户端：没配 Upload-Post（Key 或 profile 为空）时返回 nil，营销工作室不出现发布入口。
func newMarketingPublisher(cfg config.UploadPost) service.MarketingPublisher {
	if !cfg.Enabled() {
		return nil
	}
	return uploadpost.New(cfg.BaseURL, cfg.APIKey, nil)
}
