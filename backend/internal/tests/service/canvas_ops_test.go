package service_test

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"gorm.io/datatypes"

	"video-canvas/internal/agent/canvasgraph"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/ws"
	"video-canvas/internal/repository"
	. "video-canvas/internal/service"
)

// fakeOpsCanvasRepo 是节点级编辑用的内存画布仓储：Update 按 revision 做乐观锁。
type fakeOpsCanvasRepo struct {
	cv      *model.CanvasProject
	updates int
}

func (r *fakeOpsCanvasRepo) Create(context.Context, *model.CanvasProject) error { return nil }

func (r *fakeOpsCanvasRepo) GetByID(_ context.Context, userID, id uint64) (*model.CanvasProject, error) {
	if r.cv == nil || r.cv.ID != id || r.cv.UserID != userID {
		return nil, repository.ErrNotFound
	}
	cp := *r.cv
	return &cp, nil
}

func (r *fakeOpsCanvasRepo) List(context.Context, uint64, string, int, int) ([]model.CanvasProjectItem, int64, error) {
	return nil, 0, nil
}

func (r *fakeOpsCanvasRepo) Update(_ context.Context, userID, id, revision uint64, fields map[string]any) (*model.CanvasProject, error) {
	if r.cv == nil || r.cv.ID != id || r.cv.UserID != userID {
		return nil, repository.ErrNotFound
	}
	if r.cv.Revision != revision {
		return nil, repository.ErrRevisionConflict
	}
	if p, ok := fields["payload_json"].(datatypes.JSON); ok {
		r.cv.PayloadJSON = p
	}
	r.cv.Revision++
	r.updates++
	cp := *r.cv
	return &cp, nil
}

func (r *fakeOpsCanvasRepo) Delete(context.Context, uint64, uint64) error { return nil }

func newOpsCanvasRepo(revision uint64, dramaID *uint64) *fakeOpsCanvasRepo {
	return &fakeOpsCanvasRepo{cv: &model.CanvasProject{
		BaseModel: model.BaseModel{ID: 5}, UserID: 9, Title: "画布", DramaID: dramaID,
		PayloadJSON: datatypes.JSON(`{"nodes":[],"edges":[]}`), Revision: revision,
	}}
}

func opsModelSource(context.Context) (map[string][]string, error) {
	return map[string][]string{"veo": {"t2v", "i2v", "omni"}, "kling": {"t2v"}}, nil
}

const opsCreateScript = `[{"op":"create_node","tempId":"a","kind":"script","label":"旁白","prompt":"第一句"}]`

func TestApplyOps_PublishesCanvasPatch(t *testing.T) {
	repo := newOpsCanvasRepo(3, nil)
	bc := &recordingBroadcaster{}
	svc := NewCanvasProjectService(repo, WithCanvasBroadcaster(bc))

	res, err := svc.ApplyOps(context.Background(), 9, 5, &CanvasOpsReq{Revision: 3, Ops: json.RawMessage(opsCreateScript)})
	if err != nil {
		t.Fatal(err)
	}
	if res.Revision != 4 {
		t.Fatalf("revision 应 +1，实际 %d", res.Revision)
	}
	if bc.count(ws.TypeCanvasPatch) != 1 {
		t.Fatalf("写库成功后应推一条 canvas.patch，实际 %d", bc.count(ws.TypeCanvasPatch))
	}
	m := bc.msgs[0]
	if m.channel != ws.UserChannel(9) {
		t.Fatalf("只能推给画布所有者的频道，实际 %s", m.channel)
	}
	data := m.msg.Data.(map[string]any)
	if data["kind"] != "cli_ops" || data["revision_before"] != uint64(3) || data["revision_after"] != uint64(4) {
		t.Fatalf("patch 字段不对：%v", data)
	}
}

func TestApplyOps_NoPatchWhenNothingWritten(t *testing.T) {
	cases := []struct {
		name string
		req  *CanvasOpsReq
	}{
		{"版本冲突", &CanvasOpsReq{Revision: 2, Ops: json.RawMessage(opsCreateScript)}},
		{"空操作没有改动", &CanvasOpsReq{Revision: 3, DeleteNodeIDs: []string{"not-exist"}}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			repo := newOpsCanvasRepo(3, nil)
			bc := &recordingBroadcaster{}
			svc := NewCanvasProjectService(repo, WithCanvasBroadcaster(bc))
			_, _ = svc.ApplyOps(context.Background(), 9, 5, tc.req)
			if repo.updates != 0 || bc.count(ws.TypeCanvasPatch) != 0 {
				t.Fatalf("没写库就不能推 patch：updates=%d patches=%d", repo.updates, bc.count(ws.TypeCanvasPatch))
			}
		})
	}
}

func TestApplyOps_RevisionConflictIs409(t *testing.T) {
	repo := newOpsCanvasRepo(3, nil)
	svc := NewCanvasProjectService(repo)
	_, err := svc.ApplyOps(context.Background(), 9, 5, &CanvasOpsReq{Revision: 2, Ops: json.RawMessage(opsCreateScript)})
	if err == nil || err.Error() != errcode.ErrCanvasConflict.Error() {
		t.Fatalf("旧 revision 应报 ErrCanvasConflict，得到 %v", err)
	}
}

func TestApplyOps_RejectsDramaCanvas(t *testing.T) {
	dramaID := uint64(77)
	repo := newOpsCanvasRepo(3, &dramaID)
	svc := NewCanvasProjectService(repo)
	_, err := svc.ApplyOps(context.Background(), 9, 5, &CanvasOpsReq{Revision: 3, Ops: json.RawMessage(opsCreateScript)})
	if err == nil || !strings.Contains(err.Error(), "短剧") {
		t.Fatalf("短剧画布的节点由短剧服务维护，应拒绝并说明原因，得到 %v", err)
	}
	if repo.updates != 0 {
		t.Fatal("被拒绝时不能写库")
	}
}

func TestApplyOps_ValidatesModeAgainstModelOps(t *testing.T) {
	cases := []struct {
		name    string
		ops     string
		wantErr string
	}{
		{"模型支持的 mode 放行", `[{"op":"create_node","tempId":"v","kind":"video","model":"veo","mode":"i2v"}]`, ""},
		{"模型不支持的 mode 被拒", `[{"op":"create_node","tempId":"v","kind":"video","model":"kling","mode":"i2v"}]`, "kling"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			svc := NewCanvasProjectService(newOpsCanvasRepo(3, nil), WithCanvasModelOps(opsModelSource))
			_, err := svc.ApplyOps(context.Background(), 9, 5, &CanvasOpsReq{Revision: 3, Ops: json.RawMessage(tc.ops)})
			switch {
			case tc.wantErr == "" && err != nil:
				t.Fatalf("不该报错：%v", err)
			case tc.wantErr != "" && (err == nil || !strings.Contains(err.Error(), tc.wantErr)):
				t.Fatalf("应按模型能力拒绝并点名模型 %q，得到 %v", tc.wantErr, err)
			}
		})
	}
}

func TestApplyOps_ModelOpsSourceFailureDoesNotBlock(t *testing.T) {
	// 与 Agent 一致：读不到模型能力时不校验（生成时再兜底），不能让编辑整体失败
	src := func(context.Context) (map[string][]string, error) { return nil, errcode.ErrInternal }
	svc := NewCanvasProjectService(newOpsCanvasRepo(3, nil), WithCanvasModelOps(src))
	ops := `[{"op":"create_node","tempId":"v","kind":"video","model":"kling","mode":"i2v"}]`
	if _, err := svc.ApplyOps(context.Background(), 9, 5, &CanvasOpsReq{Revision: 3, Ops: json.RawMessage(ops)}); err != nil {
		t.Fatalf("模型能力读取失败时应放行：%v", err)
	}
}

func TestPreviewDramaLayout(t *testing.T) {
	drama := uint64(4)
	for _, tc := range []struct {
		name    string
		drama   *uint64
		user    uint64
		payload string
		code    int
	}{
		{"短剧预览", &drama, 9, `{"nodes":[{"id":"a","data":{"drama":{"type":"prop"}}}]}`, 0},
		{"所有权", &drama, 8, `{}`, errcode.ErrCanvasNotFound.Code},
		{"普通画布", nil, 9, `{}`, errcode.ErrInvalidParams.Code},
		{"损坏的节点", &drama, 9, `{"nodes":[null]}`, errcode.ErrCanvasPayload.Code},
	} {
		t.Run(tc.name, func(t *testing.T) {
			repo := newOpsCanvasRepo(2, tc.drama)
			g, err := canvasgraph.Parse([]byte(tc.payload))
			if err != nil {
				t.Fatal(err)
			}
			changes, err := NewCanvasProjectService(repo).PreviewDramaLayout(context.Background(), tc.user, 5, g.Nodes, nil)
			if tc.code != 0 {
				var biz *errcode.Error
				if !errors.As(err, &biz) || biz.Code != tc.code {
					t.Fatalf("业务错误 %v", err)
				}
				return
			}
			if err != nil || len(changes) != 2 || repo.updates != 0 {
				t.Fatalf("预览 %v %v", changes, err)
			}
		})
	}
}

func opsAsset(_ context.Context, userID uint64, ids []uint64) ([]model.Asset, error) {
	if userID != 9 || len(ids) != 1 || ids[0] != 2 {
		return nil, nil
	}
	return []model.Asset{{ID: 2, UserID: userID, Kind: "image"}}, nil
}

func TestApplyOps_NodeAppendAndDataPatchPreserveRawJSON(t *testing.T) {
	const big = `9007199254740993`
	payload := `{"viewport":{"x":0,"y":0},"nodes":[` +
		`{"id":"other","type":"canvas","position":{"x":0,"y":0},"data":{"kind":"video","label":"别的","seed":` + big + `}},` +
		`{"id":"target","type":"canvas","position":{"x":600,"y":0},"data":{"kind":"video","label":"镜头","seed":` + big + `,"params":{"duration":5,"seed":` + big + `,"images":["1"]},"manualReferences":{"images":[{"assetId":"1"}]},"keep":"x"}}` +
		`],"edges":[]}`

	t.Run("追加节点与连线保持无关节点原始数字", func(t *testing.T) {
		repo := newOpsCanvasRepo(3, nil)
		repo.cv.PayloadJSON = datatypes.JSON(payload)
		bc := &recordingBroadcaster{}
		svc := NewCanvasProjectService(repo, WithCanvasBroadcaster(bc), WithNodeAssetLookup(opsAsset))
		res, err := svc.ApplyOps(context.Background(), 9, 5, &CanvasOpsReq{
			Revision: 3,
			NodeAppend: &CanvasNodeAppend{
				Node:  json.RawMessage(`{"id":"copy","type":"canvas","position":{"x":1180,"y":0},"data":{"kind":"video","label":"镜头 副本","seed":` + big + `}}`),
				Edges: []json.RawMessage{json.RawMessage(`{"id":"e-copy","source":"target","target":"copy","sourceHandle":"out"}`)},
			},
		})
		if err != nil {
			t.Fatal(err)
		}
		if res.Revision != 4 || len(res.Changes) != 2 || res.Changes[0].Op != canvasgraph.ChangeCreate || res.Changes[0].ID != "copy" || res.Changes[1].Kind != "edge" {
			t.Fatalf("追加结果不对：%+v", res)
		}
		if bc.count(ws.TypeCanvasPatch) != 1 {
			t.Fatalf("应推送一条 canvas.patch：%d", bc.count(ws.TypeCanvasPatch))
		}
		stored := string(repo.cv.PayloadJSON)
		if !strings.Contains(stored, `"seed":`+big) || strings.Contains(stored, `"seed":"`+big+`"`) {
			t.Fatalf("无关节点的超大数值应保持原始 JSON 数字：%s", stored)
		}
		if !strings.Contains(stored, `"id":"copy"`) || !strings.Contains(stored, `"id":"e-copy"`) {
			t.Fatalf("新节点或连线未写入：%s", stored)
		}
	})

	t.Run("字段补丁只改目标 data 并保持其他字段原始类型", func(t *testing.T) {
		repo := newOpsCanvasRepo(3, nil)
		repo.cv.PayloadJSON = datatypes.JSON(payload)
		bc := &recordingBroadcaster{}
		svc := NewCanvasProjectService(repo, WithCanvasBroadcaster(bc), WithNodeAssetLookup(opsAsset))
		res, err := svc.ApplyOps(context.Background(), 9, 5, &CanvasOpsReq{
			Revision: 3,
			DataPatch: &CanvasNodeDataPatch{
				ID:     "target",
				Fields: map[string]json.RawMessage{"params": json.RawMessage(`{"duration":5,"images":["2"]}`)},
				Delete: []string{"manualReferences"},
			},
		})
		if err != nil {
			t.Fatal(err)
		}
		if res.Revision != 4 || len(res.Changes) != 1 || res.Changes[0].Op != canvasgraph.ChangeUpdate || res.Changes[0].ID != "target" {
			t.Fatalf("补丁结果不对：%+v", res)
		}
		if bc.count(ws.TypeCanvasPatch) != 1 {
			t.Fatalf("应推送一条 canvas.patch：%d", bc.count(ws.TypeCanvasPatch))
		}
		if _, ok := res.Changes[0].After["data.params"]; !ok {
			t.Fatalf("补丁变更应带 data.params：%+v", res.Changes[0])
		}
		if _, ok := res.Changes[0].Before["data.manualReferences"]; !ok {
			t.Fatalf("删除字段应带 before：%+v", res.Changes[0])
		}
		stored := string(repo.cv.PayloadJSON)
		if !strings.Contains(stored, `"seed":`+big) || strings.Contains(stored, `"seed":"`+big+`"`) {
			t.Fatalf("目标节点无关字段应保持原始数字：%s", stored)
		}
		if strings.Contains(stored, `"manualReferences"`) {
			t.Fatalf("manualReferences 应被删除：%s", stored)
		}
		if !strings.Contains(stored, `"keep":"x"`) || !strings.Contains(stored, `"images":["2"]`) {
			t.Fatalf("补丁写入不正确：%s", stored)
		}
	})

	t.Run("旧版本被拒绝且不写入", func(t *testing.T) {
		repo := newOpsCanvasRepo(3, nil)
		repo.cv.PayloadJSON = datatypes.JSON(payload)
		bc := &recordingBroadcaster{}
		svc := NewCanvasProjectService(repo, WithCanvasBroadcaster(bc), WithNodeAssetLookup(opsAsset))
		_, err := svc.ApplyOps(context.Background(), 9, 5, &CanvasOpsReq{
			Revision:  2,
			DataPatch: &CanvasNodeDataPatch{ID: "target", Delete: []string{"manualReferences"}},
		})
		if err == nil || !errors.Is(err, errcode.ErrCanvasConflict) {
			t.Fatalf("旧版本应报冲突：%v", err)
		}
		if repo.updates != 0 || bc.count(ws.TypeCanvasPatch) != 0 || string(repo.cv.PayloadJSON) != payload {
			t.Fatalf("冲突时不能写入或广播：updates=%d patches=%d", repo.updates, bc.count(ws.TypeCanvasPatch))
		}
	})
}

func TestApplyOps_DataPatchParamFieldsPreserveOtherParams(t *testing.T) {
	const big = `9007199254740993`
	payload := `{"nodes":[{"id":"target","type":"canvas","data":{"kind":"video","seed":` + big +
		`,"params":{"duration":5,"seed":` + big + `,"images":["1"]},"keep":"x"}}],"edges":[]}`
	repo := newOpsCanvasRepo(3, nil)
	repo.cv.PayloadJSON = datatypes.JSON(payload)
	svc := NewCanvasProjectService(repo, WithNodeAssetLookup(opsAsset))
	_, err := svc.ApplyOps(context.Background(), 9, 5, &CanvasOpsReq{
		Revision: 3,
		DataPatch: &CanvasNodeDataPatch{
			ID:          "target",
			ParamFields: map[string]json.RawMessage{"images": json.RawMessage(`["2"]`)},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	stored := string(repo.cv.PayloadJSON)
	if !strings.Contains(stored, `"params":{"duration":5,"images":["2"],"seed":`+big+`}`) &&
		!strings.Contains(stored, `"params":{"duration":5,"seed":`+big+`,"images":["2"]}`) {
		t.Fatalf("paramFields 应只改 images 并保留其它参数的原始数字：%s", stored)
	}
	if strings.Contains(stored, `"seed":"`+big+`"`) {
		t.Fatalf("params.seed 不应变成字符串：%s", stored)
	}
}

func TestNodeEditRejectsInvalidReferencesAndConflicts(t *testing.T) {
	const payload = `{"nodes":[{"id":"a","type":"canvas","data":{"kind":"video"}}],"edges":[]}`
	for _, body := range []string{
		`{"dataPatch":{"id":"a","paramFields":{"videos":["2"]}}}`,
		`{"dataPatch":{"id":"a","paramFields":{"images":["3"]}}}`,
		`{"dataPatch":{"id":"a","fields":{"taskId":"fake"}}}`,
		`{"dataPatch":{"id":"a","fields":{"params":{}},"paramFields":{"images":[]}}}`,
		`{"dataPatch":{"id":"a","paramFields":{"images":["2"]},"paramDelete":["images"]}}`,
		`{"nodeAppend":{"node":{"id":"copy","type":"canvas","data":{"kind":"image","params":{"audios":["2"]}}}}}`,
		`{"nodeAppend":{"node":{"id":"copy","type":"canvas","data":{"kind":"image"}},"edges":[{"id":"e","source":"copy","target":"copy"}]}}`,
		`{"nodeAppend":{"node":{"id":"copy","type":"canvas","data":{"kind":"image","assetId":"3"}}}}`,
	} {
		repo := newOpsCanvasRepo(3, nil)
		repo.cv.PayloadJSON = datatypes.JSON(payload)
		bc := &recordingBroadcaster{}
		svc := NewCanvasProjectService(repo, WithCanvasBroadcaster(bc), WithNodeAssetLookup(opsAsset))
		req := CanvasOpsReq{Revision: 3}
		if err := json.Unmarshal([]byte(body), &req); err != nil {
			t.Fatal(err)
		}
		_, err := svc.ApplyOps(context.Background(), 9, 5, &req)
		var biz *errcode.Error
		if !errors.As(err, &biz) || biz.Code != errcode.ErrInvalidParams.Code || repo.updates != 0 || bc.count(ws.TypeCanvasPatch) != 0 {
			t.Errorf("非法编辑不得写入或广播，%s，得到 %v", body, err)
		}
	}
}
