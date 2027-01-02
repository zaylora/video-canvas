package service_test

import (
	"context"
	"errors"
	"strings"
	"testing"

	"video-canvas/internal/agent/canvasgraph"
	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/idcodec"
	"video-canvas/internal/repository"
	"video-canvas/internal/service"
)

// 旧剧没有文稿节点：从画布详情补齐，经画布复用的剧本接口写入后，直接查持久化画布就能读到新稿。
func TestScriptCanvasRoundTrip(t *testing.T) {
	ctx := context.Background()
	db := gtiTestDB(t)
	if err := db.AutoMigrate(&model.DramaProject{}, &model.DramaEpisode{}, &model.DramaScene{}, &model.DramaScriptElement{}, &model.DramaScriptCharacter{}, &model.DramaScriptLocation{}); err != nil {
		t.Fatal(err)
	}
	p := model.DramaProject{UserID: 7, CanvasID: 9, OutlineMD: "晨光里的家", Title: "清晨"}
	if err := db.Create(&p).Error; err != nil {
		t.Fatal(err)
	}
	cv := model.CanvasProject{BaseModel: model.BaseModel{ID: 9}, UserID: 7, DramaID: &p.ID, PayloadJSON: []byte(`{}`), Revision: 1}
	if err := db.Create(&cv).Error; err != nil {
		t.Fatal(err)
	}
	ep := model.DramaEpisode{DramaID: p.ID, UserID: 7, No: 1, Title: "初见", ScriptMD: scriptEp1, Revision: 1, ScriptStatus: "ready"}
	if err := db.Create(&ep).Error; err != nil {
		t.Fatal(err)
	}
	repo := repository.NewDramaRepository(db)
	canvasRepo := repository.NewCanvasProjectRepository(db)
	mirror := service.NewDramaScriptCanvas(repo, repository.NewDramaCanvasRepository(db), nil)
	canvases := service.NewCanvasProjectService(canvasRepo, service.WithScriptDocuments(mirror))
	svc := service.NewDramaService(service.DramaDeps{Repo: repo, ScriptCanvas: mirror})
	assertScriptCanvasMetadata(t, canvases, canvasRepo, &cv)
	detail, err := canvases.Get(ctx, 7, 9)
	if err != nil {
		t.Fatal(err)
	}
	g, err := canvasgraph.Parse(detail.PayloadJSON)
	if err != nil {
		t.Fatal(err)
	}
	id := "script_" + idcodec.Encode(ep.ID)
	if g.Node(id) == nil || g.Node("script_outline") == nil {
		t.Fatal("旧剧本及大纲未补齐")
	}
	doc, err := svc.GetScript(ctx, 7, p.ID, 1)
	if err != nil {
		t.Fatal(err)
	}
	doc.Scenes[0].Elements = append(doc.Scenes[0].Elements, service.DramaScriptElementView{Type: "action", Text: "小熊推开窗。"})
	if _, err = svc.PutScript(ctx, 7, p.ID, 1, &service.SaveDramaScriptReq{Revision: doc.Revision, Scenes: doc.Scenes}); err != nil {
		t.Fatal(err)
	}
	saved, err := canvasRepo.GetByID(ctx, 7, 9)
	if err != nil {
		t.Fatal(err)
	}
	g, err = canvasgraph.Parse(saved.PayloadJSON)
	if err != nil || !strings.Contains(g.Node(id).Data()["text"].(string), "小熊推开窗。") {
		t.Fatalf("稿纸更新未自动写入画布：%v", err)
	}
	binding := g.Node(id).Data()["drama"].(map[string]any)["scriptDocument"].(map[string]any)
	if len(binding["sections"].([]any)) != 1 {
		t.Fatal("结构化场次未同步")
	}
}

func assertScriptCanvasMetadata(t *testing.T, canvases *service.CanvasProjectService, canvasRepo *repository.CanvasProjectRepository, cv *model.CanvasProject) {
	t.Helper()
	ctx := context.Background()
	if _, err := canvases.GetMetadata(ctx, cv.UserID+1, cv.ID); !errors.Is(err, errcode.ErrCanvasNotFound) {
		t.Fatalf("其他用户不应读到画布状态：%v", err)
	}
	// 查询状态不能像打开详情那样补齐旧剧的文稿节点。
	meta, err := canvases.GetMetadata(ctx, cv.UserID, cv.ID)
	if err != nil {
		t.Fatal(err)
	}
	beforeOpen, err := canvasRepo.GetByID(ctx, cv.UserID, cv.ID)
	if err != nil {
		t.Fatal(err)
	}
	if beforeOpen.Revision != cv.Revision || string(beforeOpen.PayloadJSON) != "{}" {
		t.Fatalf("仅查询状态就改写了旧画布，版本 %d → %d", cv.Revision, beforeOpen.Revision)
	}
	if meta.Revision != cv.Revision || len(meta.PayloadJSON) != 0 {
		t.Fatalf("状态应只返回原版本的元数据，得到版本 %d，正文长度 %d", meta.Revision, len(meta.PayloadJSON))
	}
}
