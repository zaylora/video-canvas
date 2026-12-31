package canvasdoc

import (
	"bytes"
	"encoding/json"
	"errors"
	"reflect"
)

// ErrStage3DProtected 表示旧客户端覆盖了已保存的舞台或恢复副本。
var ErrStage3DProtected = errors.New("请保留导演台原有存档和恢复副本")

// CheckStage3DUpdate 按节点 ID 比较同一个版本的存档。删除整个节点仍遵循原有画布规则。
func CheckStage3DUpdate(current, next []byte) error {
	if !mayContainStage(current) && !mayContainStage(next) {
		return nil
	}
	before, err := stageFields(current)
	if err != nil {
		return err
	}
	after, err := stageFields(next)
	if err != nil {
		return err
	}
	for id, data := range after {
		if !validStageTransition(before[id], data) {
			return ErrStage3DProtected
		}
	}
	return nil
}

// JSON 对象键允许 Unicode 转义，遇到转义时回到完整解析路径。
func mayContainStage(raw []byte) bool {
	return bytes.Contains(raw, []byte(`"stage3d"`)) || bytes.Contains(raw, []byte(`\u`))
}

func stageFields(raw []byte) (map[string]map[string]any, error) {
	p, err := decodePayload(raw)
	if err != nil {
		return nil, ErrInvalid
	}
	nodes := make(map[string]map[string]any, len(p.Nodes))
	for _, node := range p.Nodes {
		id, _ := node["id"].(string)
		data, _ := node["data"].(map[string]any)
		if _, duplicate := nodes[id]; duplicate || id == "" {
			return nil, ErrInvalid
		}
		nodes[id] = data
	}
	return nodes, nil
}

func validStageTransition(before, after map[string]any) bool {
	old, had := before["stage3d"]
	next, has := after["stage3d"]
	if !had && !has {
		return true
	}
	if !has || after["kind"] != "director" {
		return false
	}
	saved, prior := before["scene"]
	backup, present := after["scene"]
	if prior != present || !reflect.DeepEqual(saved, backup) {
		return false
	}
	if had && reflect.DeepEqual(old, next) {
		return true
	}
	if had && !validStoredStage(old) {
		return false
	}
	return validStoredStage(next)
}

func validStoredStage(stage any) bool {
	if !ValidStage3D(stage) {
		return false
	}
	raw, err := json.Marshal(stage)
	return err == nil && len(raw) <= Stage3DMaxBytes
}
