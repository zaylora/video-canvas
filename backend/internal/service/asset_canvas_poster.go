package service

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"time"

	"video-canvas/internal/imageproc"
	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/outbound"
	"video-canvas/internal/provider"
	"video-canvas/internal/storage"
)

const canvasPreviewMaxBytes = 8 << 20

var canvasPreviewClient = outbound.Client("asset.canvas_poster", &http.Client{
	Timeout: 10 * time.Second,
	CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
		return http.ErrUseLastResponse
	},
})

// OpenCanvasVariant 复核素材归属，只打开指定种类的预览图。受限成员不得获得原件或厂商签名地址。
func (s *AssetService) OpenCanvasVariant(ctx context.Context, userID, assetID uint64, variant string, overview bool) (*provider.AssetFile, error) {
	// 1. 必须先检查所有者和媒体种类。素材未授权与不存在对外表现一致。
	asset, err := s.Get(ctx, userID, assetID)
	if err != nil {
		return nil, err
	}
	if asset.StorageKey == "" || (asset.Kind != "image" && asset.Kind != "video") || variant != variantOfKind(asset.Kind) {
		return nil, provider.ErrAssetNotFound
	}
	handle, err := s.stores.Get(ctx, asset.StorageID)
	if err != nil {
		return nil, provider.ErrAssetNotFound
	}

	// 2. 厂商处理链接只在服务端使用，禁止跟随指向原件的重定向。
	if s.variants != nil {
		target, ok, resolveErr := s.variants.Resolve(ctx, asset.StorageID, handle, asset.StorageKey, variant, overview)
		if resolveErr == nil && ok {
			return readCanvasPreview(ctx, asset, target.URL)
		}
	}

	// 3. 派生图未就绪时仅对有权访问且可后台补图的请求提示稍后重试。
	var key string
	if s.variantScheduler != nil {
		key, _ = s.variantScheduler.PreviewKey(ctx, asset, overview)
	}
	if key == "" {
		if s.variantScheduler != nil || overview || variant == imageproc.VariantThumb {
			return nil, errcode.ErrStorageUnavailable
		}
		return nil, provider.ErrAssetNotFound
	}
	return openLocalPreview(ctx, handle, asset, key)
}

// openLocalPreview 读取已预生成的图片，不允许回退到源文件。
func openLocalPreview(ctx context.Context, handle *storage.Handle, asset *model.Asset, key string) (*provider.AssetFile, error) {
	body, err := handle.Storage.Open(ctx, key)
	if err != nil {
		return nil, provider.ErrAssetNotFound
	}
	defer body.Close()
	data, err := io.ReadAll(io.LimitReader(body, canvasPreviewMaxBytes+1))
	if err != nil || len(data) > canvasPreviewMaxBytes {
		return nil, provider.ErrAssetNotFound
	}
	return canvasPreviewFile(asset, data)
}

// readCanvasPreview 只接受成功的图片响应，限制读取字节数，拒绝跳转和超限内容。
func readCanvasPreview(ctx context.Context, asset *model.Asset, url string) (*provider.AssetFile, error) {
	request, err := http.NewRequestWithContext(outbound.WithPrivateURL(ctx), http.MethodGet, url, nil)
	if err != nil {
		return nil, provider.ErrAssetNotFound
	}
	response, err := canvasPreviewClient.Do(request)
	if err != nil {
		return nil, provider.ErrAssetNotFound
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK || response.ContentLength > canvasPreviewMaxBytes {
		return nil, provider.ErrAssetNotFound
	}
	data, err := io.ReadAll(io.LimitReader(response.Body, canvasPreviewMaxBytes+1))
	if err != nil || len(data) > canvasPreviewMaxBytes {
		return nil, provider.ErrAssetNotFound
	}
	return canvasPreviewFile(asset, data)
}

// canvasPreviewFile 校验预览图的实际内容，以派生图的类型和大小包装成文件。
func canvasPreviewFile(asset *model.Asset, data []byte) (*provider.AssetFile, error) {
	mime := http.DetectContentType(data)
	switch mime {
	case "image/jpeg", "image/png", "image/webp", "image/gif":
		cover := *asset
		cover.MimeType, cover.ByteSize = mime, int64(len(data))
		return &provider.AssetFile{Asset: &cover, Body: io.NopCloser(bytes.NewReader(data))}, nil
	default:
		return nil, provider.ErrAssetNotFound
	}
}
