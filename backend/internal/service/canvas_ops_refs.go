package service

import (
	"context"
	"encoding/json"
	"maps"
	"slices"
	"strconv"
	"strings"

	"video-canvas/internal/model"
)

// NodeAssetLookup 按画布所有者和素材编号查询，不允许跨用户读取。
type NodeAssetLookup func(context.Context, uint64, []uint64) ([]model.Asset, error)

// WithNodeAssetLookup 为个人画布节点操作设置素材查询。未配置时拒绝写入非空引用。
func WithNodeAssetLookup(fn NodeAssetLookup) CanvasProjectOption {
	return func(s *CanvasProjectService) { s.nodeAsset = fn }
}

// nodeEditFields 只提取本次写入的配置，不校验或改写无关的历史字段。
func nodeEditFields(req *CanvasOpsReq) (map[string]json.RawMessage, map[string]json.RawMessage, error) {
	var fields, params map[string]json.RawMessage
	if a := req.NodeAppend; a != nil {
		var n struct {
			Data map[string]json.RawMessage `json:"data"`
		}
		if json.Unmarshal(a.Node, &n) != nil {
			return nil, nil, invalidNodeEdit()
		}
		fields = n.Data
	} else {
		fields, params = req.DataPatch.Fields, req.DataPatch.ParamFields
		for _, k := range req.DataPatch.Delete {
			if !editableDataField(k) && k != "manualReferences" {
				return nil, nil, invalidNodeEdit()
			}
		}
	}
	for k := range fields {
		if !editableDataField(k) && (req.NodeAppend == nil || k != "kind") {
			return nil, nil, invalidNodeEdit()
		}
	}
	if b, ok := fields["params"]; ok {
		if json.Unmarshal(b, &params) != nil || params == nil {
			return nil, nil, invalidNodeEdit()
		}
	}
	return fields, params, nil
}

// editableDataField 排除任务、生成产物、节点类型和结构数据。
func editableDataField(k string) bool {
	switch k {
	case "label", "prompt", "text", "model", "params", "paramAssets", "filedImageRefs", "seed":
		return true
	}
	return false
}

// checkNodeReferences 校验本次新增的引用，素材类型按服务端记录判断。
func (s *CanvasProjectService) checkNodeReferences(ctx context.Context, userID uint64, req *CanvasOpsReq) error {
	fields, params, err := nodeEditFields(req)
	if err != nil {
		return err
	}
	return s.validateNodeAssets(ctx, userID, fields, params)
}

// validateNodeAssets 对本批引用去重，按归属一次查询。缺失与不属于当前用户的提示一致。
func (s *CanvasProjectService) validateNodeAssets(ctx context.Context, userID uint64, fields, params map[string]json.RawMessage) error {
	expected := map[uint64]string{}
	for _, key := range []string{"images", "videos", "audios"} {
		raw, ok := params[key]
		if !ok {
			continue
		}
		var ids []json.Number
		if json.Unmarshal(raw, &ids) != nil || ids == nil {
			return invalidNodeEdit()
		}
		kind := strings.TrimSuffix(key, "s")
		for _, n := range ids {
			id, err := strconv.ParseUint(n.String(), 10, 64)
			if err != nil || id == 0 || expected[id] != "" && expected[id] != kind {
				return invalidNodeEdit()
			}
			expected[id] = kind
		}
	}
	if err := addCachedAssets(fields, expected); err != nil {
		return err
	}
	return s.checkAssetKinds(ctx, userID, expected)
}

// addCachedAssets 将随操作写入的素材缓存编号一并纳入归属检查。
func addCachedAssets(fields map[string]json.RawMessage, expected map[uint64]string) error {
	if b, ok := fields["paramAssets"]; ok {
		var assets map[string]json.RawMessage
		if json.Unmarshal(b, &assets) != nil || assets == nil {
			return invalidNodeEdit()
		}
		for key := range assets {
			id, err := strconv.ParseUint(key, 10, 64)
			if err != nil || id == 0 {
				return invalidNodeEdit()
			}
			if _, ok := expected[id]; !ok {
				expected[id] = ""
			}
		}
	}
	return nil
}

// checkAssetKinds 比对素材库中的实际类型，不能信任客户端随请求提供的描述。
func (s *CanvasProjectService) checkAssetKinds(ctx context.Context, userID uint64, expected map[uint64]string) error {
	if len(expected) == 0 {
		return nil
	}
	if s.nodeAsset == nil {
		return invalidNodeEdit()
	}
	rows, err := s.nodeAsset(ctx, userID, slices.Collect(maps.Keys(expected)))
	if err != nil {
		return err
	}
	for _, a := range rows {
		kind, ok := expected[a.ID]
		if !ok || a.UserID != userID || kind != "" && kind != a.Kind {
			return invalidNodeEdit()
		}
		delete(expected, a.ID)
	}
	if len(expected) != 0 {
		return invalidNodeEdit()
	}
	return nil
}
