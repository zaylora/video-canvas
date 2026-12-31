package canvasdoc

import (
	"fmt"
)

// ErrStage3DTransfer 表示场景当前不能安全地跨画布转移。
var ErrStage3DTransfer = fmt.Errorf("%w: 导演台存档无法转移", ErrInvalid)

// 外发只支持不依赖原画布素材的舞台。素材未转换时必须拒绝，不能带出源站编号。
var stageAssetFields = map[string]bool{
	"assetId": true, "glbAssetId": true, "backdropAssetId": true, "lastCaptureAssetId": true,
}

// prepareStageOutput 只接收从画布 JSON 新解码的节点，避免改写画布内用于恢复的旧场景。
func prepareStageOutput(data map[string]any) error {
	if _, present := data["stage3d"]; !present {
		return nil
	}
	delete(data, "scene")
	return validatePortableStage(data)
}

func validatePortableStage(data map[string]any) error {
	stage, present := data["stage3d"]
	if !present {
		return nil
	}
	if _, backup := data["scene"]; backup || data["kind"] != "director" || !validStoredStage(stage) {
		return ErrStage3DTransfer
	}
	if _, found := findKey(stage, stageAssetFields); found {
		return fmt.Errorf("%w: 含有尚未转换的素材", ErrStage3DTransfer)
	}

	return nil
}
