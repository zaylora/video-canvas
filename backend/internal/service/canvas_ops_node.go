package service

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"slices"
	"sort"
	"strings"

	"gorm.io/datatypes"

	"video-canvas/internal/agent/canvasgraph"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/repository"
)

// CanvasNodeAppend 是个人画布的一次节点追加操作：新节点与随之复制/新加的连线原样写入，保留其它节点的数值类型。
type CanvasNodeAppend struct {
	Node  json.RawMessage   `json:"node"`
	Edges []json.RawMessage `json:"edges,omitempty"`
}

// CanvasNodeDataPatch 只合并目标节点 data 的指定字段，未提到的字段保持原始 JSON 类型与数值。
type CanvasNodeDataPatch struct {
	ID          string                     `json:"id"`
	Fields      map[string]json.RawMessage `json:"fields,omitempty"`
	Delete      []string                   `json:"delete,omitempty"`
	ParamFields map[string]json.RawMessage `json:"paramFields,omitempty"`
	ParamDelete []string                   `json:"paramDelete,omitempty"`
}

// rawCanvas 把 payload 顶层、节点与连线都保持为原始 JSON，避免整图保存改写无关字段。
type rawCanvas struct {
	top      map[string]json.RawMessage
	nodes    []json.RawMessage
	edges    []json.RawMessage
	hasNodes bool
	hasEdges bool
}

func parseRawCanvas(payload []byte) (*rawCanvas, error) {
	payload = bytes.TrimSpace(payload)
	if len(payload) == 0 {
		payload = []byte("{}")
	}
	var top map[string]json.RawMessage
	if err := json.Unmarshal(payload, &top); err != nil || top == nil {
		return nil, errcode.ErrCanvasPayload
	}
	out := &rawCanvas{top: top}
	for key, target := range map[string]*[]json.RawMessage{"nodes": &out.nodes, "edges": &out.edges} {
		raw, ok := top[key]
		if !ok || len(bytes.TrimSpace(raw)) == 0 || bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
			continue
		}
		if err := json.Unmarshal(raw, target); err != nil {
			return nil, errcode.ErrCanvasPayload
		}
		if key == "nodes" {
			out.hasNodes = true
		} else {
			out.hasEdges = true
		}
	}
	return out, nil
}

func (c *rawCanvas) marshal() ([]byte, error) {
	if c.hasNodes || len(c.nodes) > 0 {
		nodes, err := json.Marshal(c.nodes)
		if err != nil {
			return nil, err
		}
		c.top["nodes"] = nodes
	}
	if c.hasEdges || len(c.edges) > 0 {
		edges, err := json.Marshal(c.edges)
		if err != nil {
			return nil, err
		}
		c.top["edges"] = edges
	}
	return json.Marshal(c.top)
}

func rawObjectID(raw json.RawMessage) string {
	var obj struct {
		ID string `json:"id"`
	}
	if json.Unmarshal(raw, &obj) != nil || obj.ID == "" {
		return ""
	}
	return obj.ID
}

func decodeJSONValue(raw []byte) any {
	var out any
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	if dec.Decode(&out) != nil {
		return nil
	}
	return out
}

func flattenRawNode(raw json.RawMessage) map[string]any {
	out := map[string]any{}
	var node map[string]json.RawMessage
	if json.Unmarshal(raw, &node) != nil {
		return out
	}
	for key, val := range node {
		if key != "data" {
			out[key] = decodeJSONValue(val)
			continue
		}
		var data map[string]json.RawMessage
		if json.Unmarshal(val, &data) != nil {
			out[key] = decodeJSONValue(val)
			continue
		}
		for dataKey, dataVal := range data {
			out["data."+dataKey] = decodeJSONValue(dataVal)
		}
	}
	return out
}

func equalRawJSON(a, b []byte) bool {
	var left, right any
	decA := json.NewDecoder(bytes.NewReader(a))
	decA.UseNumber()
	decB := json.NewDecoder(bytes.NewReader(b))
	decB.UseNumber()
	if decA.Decode(&left) != nil || decB.Decode(&right) != nil {
		return bytes.Equal(bytes.TrimSpace(a), bytes.TrimSpace(b))
	}
	return reflect.DeepEqual(left, right)
}

func (s *CanvasProjectService) applyStructuredNodeEdit(ctx context.Context, userID, id uint64, req *CanvasOpsReq) (*CanvasOpsResult, error) {
	if req.Revision == 0 {
		return nil, errcode.ErrInvalidParams.WithText("errors.canvas.revisionRequired", "必须带 revision：节点级修改只在你看过的版本上生效", nil)
	}
	if (req.NodeAppend == nil) == (req.DataPatch == nil) {
		return nil, nodeEditError("nodeAppend 与 dataPatch 必须二选一")
	}
	if len(bytes.TrimSpace(req.Ops)) > 0 || len(req.DeleteNodeIDs) > 0 {
		return nil, nodeEditError("nodeAppend/dataPatch 不能与 ops/deleteNodeIds 同时提交")
	}
	cv, err := s.repo.GetByID(ctx, userID, id)
	if errors.Is(err, repository.ErrNotFound) {
		return nil, errcode.ErrCanvasNotFound
	}
	if err != nil {
		return nil, err
	}
	if cv.DramaID != nil {
		return nil, errcode.ErrInvalidParams.WithText("errors.canvas.dramaNodesReadOnly", "短剧画布的节点由短剧项目维护，请在网页里编辑", nil)
	}
	if cv.CollaborationActive {
		return nil, errcode.ErrCanvasCollaborationActive
	}
	if cv.Revision != req.Revision {
		return nil, errcode.ErrCanvasConflict
	}
	raw, err := parseRawCanvas(cv.PayloadJSON)
	if err != nil {
		return nil, err
	}
	var changes []canvasgraph.Change
	if req.NodeAppend != nil {
		changes, err = applyRawNodeAppend(raw, req.NodeAppend)
	} else {
		changes, err = applyRawDataPatch(raw, req.DataPatch)
	}
	if err != nil {
		return nil, err
	}
	if err := s.checkNodeReferences(ctx, userID, req); err != nil {
		return nil, err
	}
	out := &CanvasOpsResult{Changes: changes}
	if len(changes) == 0 {
		out.Revision = cv.Revision
		return out, nil
	}
	payload, err := raw.marshal()
	if err != nil {
		return nil, err
	}
	saved, err := s.repo.Update(ctx, userID, id, req.Revision, map[string]any{
		"payload_json": datatypes.JSON(payload),
	})
	switch {
	case errors.Is(err, repository.ErrNotFound):
		return nil, errcode.ErrCanvasNotFound
	case errors.Is(err, repository.ErrRevisionConflict):
		return nil, errcode.ErrCanvasConflict
	case errors.Is(err, repository.ErrCanvasCollaborationActive):
		return nil, errcode.ErrCanvasCollaborationActive
	case err != nil:
		return nil, err
	}
	out.Revision = saved.Revision
	PublishCanvasPatch(ctx, s.bc, userID, CanvasPatch{
		CanvasID: id, Kind: canvasOpsPatchKind,
		RevisionBefore: req.Revision, RevisionAfter: saved.Revision, Changes: changes,
	})
	return out, nil
}

// nodeEditError 保留具体的校验提示，英文界面给出可操作的修正提示。
func nodeEditError(msg string) error {
	return errcode.ErrInvalidParams.WithText("errors.canvas.invalidNodeEdit", msg, nil)
}
func invalidNodeEdit() error {
	return nodeEditError("请检查节点类型、可编辑字段和素材归属，不能同时写入和删除同一个字段")
}

func applyRawNodeAppend(raw *rawCanvas, appendReq *CanvasNodeAppend) ([]canvasgraph.Change, error) {
	nodeID, err := validateAppendNode(raw, appendReq.Node)
	if err != nil {
		return nil, err
	}
	newEdges, err := validateAppendEdges(raw, nodeID, appendReq.Edges)
	if err != nil {
		return nil, err
	}
	raw.nodes = append(raw.nodes, appendReq.Node)
	raw.edges = append(raw.edges, newEdges...)
	return appendNodeChanges(appendReq.Node, nodeID, newEdges), nil
}

// rawIDs 建立节点或连线编号索引，校验新连线的来源与唯一性。
func rawIDs(items []json.RawMessage) map[string]bool {
	out := map[string]bool{}
	for _, item := range items {
		if id := rawObjectID(item); id != "" {
			out[id] = true
		}
	}
	return out
}

// duplicableCanvasKind 与终端复制支持的四种素材节点保持一致。
func duplicableCanvasKind(kind string) bool {
	switch kind {
	case canvasgraph.KindScript, canvasgraph.KindImage, canvasgraph.KindVideo, canvasgraph.KindAudio:
		return true
	}
	return false
}

func validateAppendNode(raw *rawCanvas, nodeRaw json.RawMessage) (string, error) {
	nodeID := rawObjectID(nodeRaw)
	if strings.TrimSpace(nodeID) == "" || strings.ContainsRune(nodeID, 0) {
		return "", nodeEditError("新增节点需要合法的 id")
	}
	var nodeObj map[string]json.RawMessage
	if json.Unmarshal(nodeRaw, &nodeObj) != nil || nodeObj == nil {
		return "", nodeEditError("新增节点必须是 JSON 对象")
	}
	var data struct {
		Kind string `json:"kind"`
	}
	if json.Unmarshal(nodeObj["data"], &data) != nil || !duplicableCanvasKind(data.Kind) {
		return "", nodeEditError("追加副本只支持文本、图片、视频或音频节点")
	}
	if decodeJSONValue(nodeObj["type"]) != "canvas" {
		return "", invalidNodeEdit()
	}
	if rawIDs(raw.nodes)[nodeID] {
		return "", nodeEditError(fmt.Sprintf("节点 %s 已存在", nodeID))
	}
	return nodeID, nil
}

func validateAppendEdges(raw *rawCanvas, nodeID string, edges []json.RawMessage) ([]json.RawMessage, error) {
	knownNodes := rawIDs(raw.nodes)
	knownEdges := rawIDs(raw.edges)
	out := make([]json.RawMessage, 0, len(edges))
	for _, edge := range edges {
		var edgeObj map[string]json.RawMessage
		if json.Unmarshal(edge, &edgeObj) != nil || edgeObj == nil {
			return nil, nodeEditError("新增连线必须是 JSON 对象")
		}
		var edgeHead struct {
			ID, Source, Target string
		}
		if json.Unmarshal(edge, &edgeHead) != nil {
			return nil, nodeEditError("新增连线缺少合法 id 或端点")
		}
		if edgeHead.ID == "" || edgeHead.Source == "" || knownEdges[edgeHead.ID] {
			return nil, nodeEditError("新增连线缺少合法 id 或与已有连线冲突")
		}
		if edgeHead.Target != nodeID || !knownNodes[edgeHead.Source] {
			return nil, nodeEditError("新增连线必须指向新节点且来源节点存在")
		}
		knownEdges[edgeHead.ID] = true
		out = append(out, edge)
	}
	return out, nil
}

func appendNodeChanges(nodeRaw json.RawMessage, nodeID string, edges []json.RawMessage) []canvasgraph.Change {
	changes := []canvasgraph.Change{{
		Kind: "node", Op: canvasgraph.ChangeCreate, ID: nodeID, After: flattenRawNode(nodeRaw),
	}}
	for _, edge := range edges {
		value, _ := decodeJSONValue(edge).(map[string]any)
		changes = append(changes, canvasgraph.Change{
			Kind: "edge", Op: canvasgraph.ChangeCreate, ID: rawObjectID(edge), After: value,
		})
	}
	return changes
}

func validateDataPatch(patch *CanvasNodeDataPatch) error {
	if patch == nil || strings.TrimSpace(patch.ID) == "" {
		return nodeEditError("dataPatch 需要节点 id")
	}
	if _, changesKind := patch.Fields["kind"]; changesKind || slices.Contains(patch.Delete, "kind") {
		return nodeEditError("节点类型不能通过字段补丁修改")
	}
	if len(patch.Fields) == 0 && len(patch.Delete) == 0 && len(patch.ParamFields) == 0 && len(patch.ParamDelete) == 0 {
		return nodeEditError("dataPatch 没有要修改的字段")
	}
	return nil
}

func findRawDataNode(raw *rawCanvas, id string) (int, map[string]json.RawMessage, map[string]json.RawMessage, error) {
	index := -1
	for i, node := range raw.nodes {
		if rawObjectID(node) == id {
			index = i
			break
		}
	}
	if index < 0 {
		return 0, nil, nil, nodeEditError(fmt.Sprintf("节点 %s 不存在", id))
	}
	var nodeObj map[string]json.RawMessage
	if json.Unmarshal(raw.nodes[index], &nodeObj) != nil || nodeObj == nil {
		return 0, nil, nil, nodeEditError("目标节点不是合法对象")
	}
	data := map[string]json.RawMessage{}
	if existing, ok := nodeObj["data"]; ok && len(bytes.TrimSpace(existing)) > 0 {
		if json.Unmarshal(existing, &data) != nil || data == nil {
			return 0, nil, nil, nodeEditError("目标节点 data 不是合法对象")
		}
	}
	return index, nodeObj, data, nil
}

func applyRawDataPatch(raw *rawCanvas, patch *CanvasNodeDataPatch) ([]canvasgraph.Change, error) {
	if err := validateDataPatch(patch); err != nil {
		return nil, err
	}
	index, nodeObj, data, err := findRawDataNode(raw, patch.ID)
	if err != nil {
		return nil, err
	}
	kind, _ := decodeJSONValue(data["kind"]).(string)
	if !duplicableCanvasKind(kind) {
		return nil, nodeEditError("不支持修改此节点类型")
	}
	before, after := map[string]any{}, map[string]any{}
	if len(patch.ParamFields) > 0 || len(patch.ParamDelete) > 0 {
		if err := mergeRawParams(data, patch, before, after); err != nil {
			return nil, err
		}
	}
	if err := mutateRawFields(data, patch.Fields, patch.Delete, before, after, "data."); err != nil {
		return nil, err
	}
	if len(before) == 0 && len(after) == 0 {
		return nil, nil
	}
	encodedData, err := json.Marshal(data)
	if err != nil {
		return nil, err
	}
	nodeObj["data"] = encodedData
	encodedNode, err := json.Marshal(nodeObj)
	if err != nil {
		return nil, err
	}
	raw.nodes[index] = encodedNode
	return []canvasgraph.Change{{
		Kind: "node", Op: canvasgraph.ChangeUpdate, ID: patch.ID, Before: before, After: after,
	}}, nil
}

func mergeRawParams(data map[string]json.RawMessage, patch *CanvasNodeDataPatch, before, after map[string]any) error {
	if _, replaced := patch.Fields["params"]; replaced {
		return nodeEditError("params 整字段替换与 paramFields 不能同时提交")
	}
	for _, key := range patch.Delete {
		if key == "params" {
			return nodeEditError("params 整字段删除与 paramFields 不能同时提交")
		}
	}
	oldRaw, hadOld := data["params"]
	params := map[string]json.RawMessage{}
	if hadOld && len(bytes.TrimSpace(oldRaw)) > 0 {
		if json.Unmarshal(oldRaw, &params) != nil || params == nil {
			return nodeEditError("目标节点 params 不是合法对象")
		}
	}
	paramBefore, paramAfter := map[string]any{}, map[string]any{}
	if err := mutateRawFields(params, patch.ParamFields, patch.ParamDelete, paramBefore, paramAfter, ""); err != nil {
		return err
	}
	if len(paramBefore) == 0 && len(paramAfter) == 0 {
		return nil
	}
	encoded, err := json.Marshal(params)
	if err != nil {
		return err
	}
	data["params"] = encoded
	if hadOld {
		before["data.params"] = decodeJSONValue(oldRaw)
	}
	after["data.params"] = decodeJSONValue(encoded)
	return nil
}

func mutateRawFields(target, fields map[string]json.RawMessage, deletes []string, before, after map[string]any, prefix string) error {
	keys := make([]string, 0, len(fields))
	for key := range fields {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	for _, key := range keys {
		if strings.TrimSpace(key) == "" || strings.ContainsAny(key, ".\x00") {
			return nodeEditError("dataPatch 字段名不合法")
		}
		value := fields[key]
		if len(bytes.TrimSpace(value)) == 0 || !json.Valid(value) {
			return nodeEditError(fmt.Sprintf("dataPatch 字段 %s 不是合法 JSON", key))
		}
		old, existed := target[key]
		if existed && equalRawJSON(old, value) {
			continue
		}
		if existed {
			before[prefix+key] = decodeJSONValue(old)
		}
		after[prefix+key] = decodeJSONValue(value)
		target[key] = value
	}
	return deleteRawFields(target, fields, deletes, before, prefix)
}

// deleteRawFields 只为实际存在的字段记录删除前的值，禁止同时设置和删除同一字段。
func deleteRawFields(target, fields map[string]json.RawMessage, deletes []string, before map[string]any, prefix string) error {
	deleteKeys := append([]string(nil), deletes...)
	sort.Strings(deleteKeys)
	for _, key := range deleteKeys {
		if _, exists := fields[key]; exists {
			return invalidNodeEdit()
		}
		if strings.TrimSpace(key) == "" || strings.ContainsAny(key, ".\x00") {
			return nodeEditError("dataPatch 删除字段名不合法")
		}
		old, existed := target[key]
		if !existed {
			continue
		}
		before[prefix+key] = decodeJSONValue(old)
		delete(target, key)
	}
	return nil
}
