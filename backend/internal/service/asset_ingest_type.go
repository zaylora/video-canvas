package service

import (
	"errors"
	"fmt"
	"io"
	"os"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
)

// identifyIngestedAsset 根据实际内容判断素材类型，并检查生成产物的预期种类。
func identifyIngestedAsset(f *os.File, n int64, p assetIngest) (string, string, error) {
	mime, err := detectIngestedMime(f, n, p)
	if err != nil {
		return "", "", err
	}
	if mime == assetMimeGLB {
		if n > maxModel3DBytes {
			return "", "", assetTooLarge(maxModel3DBytes)
		}
		if err := validateGLB(f, n); err != nil {
			return "", "", errcode.ErrAssetInvalid.WithText("errors.asset.invalidGLB", msgInvalidGLB, nil)
		}
	}
	// 确定种类：以内容为准；生成产物若与期望种类冲突则拒绝。
	//    video 与 audio 允许互换，因为 mp4 / webm 容器既可能装视频也可能只装音频
	kind := assetKindOfMime(mime)
	if p.Kind != "" && p.Kind != kind {
		if kind == assetKindModel3D || p.Kind == assetKindModel3D || (p.Kind == "image") != (kind == "image") {
			return "", "", errcode.ErrAssetInvalid.WithText("errors.asset.typeMismatch", "产物类型 {{actual}} 与期望的 {{expected}} 不一致", map[string]any{"actual": mime, "expected": p.Kind})
		}
		kind = p.Kind
	}

	return mime, kind, nil
}

// detectIngestedMime 优先按内容嗅探。文本上传按文件名和全文判断，生成产物允许用声明类型兜底。
func detectIngestedMime(f *os.File, n int64, p assetIngest) (string, error) {
	head := make([]byte, assetHeadLen)
	hn, _ := f.ReadAt(head, 0)
	mime, ok := sniffAssetMime(head[:hn])
	if !ok && p.Source == model.AssetSourceUpload {
		// 用户上传的 .txt / .md：整份读出来按文本判断（上限 20 万字节，不会占多少内存）
		if _, isDoc := documentMimeOfName(p.FileName); isDoc {
			if n > maxDocumentBytes {
				return "", errcode.ErrAssetInvalid.WithText("errors.asset.documentTooLarge", msgDocumentTooLarge, nil)
			}
			whole := make([]byte, n)
			if _, err := f.ReadAt(whole, 0); err != nil && !errors.Is(err, io.EOF) {
				return "", fmt.Errorf("读取文本文件失败: %w", err)
			}
			mime, ok = sniffDocumentMime(p.FileName, whole)
		}
	}
	if !ok && p.FallbackMime != "" {
		// 仅生成产物：平台声明的类型在白名单内时兜底，内容仍是自己下载的，风险可接受
		if _, allowed := assetMimeExt[p.FallbackMime]; allowed {
			mime, ok = p.FallbackMime, true
		}
	}
	if !ok {
		return "", errcode.ErrAssetInvalid.WithText("errors.asset.typeUnsupported", "不支持的文件类型，仅支持常见的图片、视频、音频、GLB 模型格式，以及 .txt、.md 文本", nil)
	}

	return mime, nil
}
