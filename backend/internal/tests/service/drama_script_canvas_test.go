package service_test

import (
	"context"
	"strings"
	"testing"

	"video-canvas/internal/agent/canvasgraph"
	"video-canvas/internal/model"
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
	snapshot, err := canvases.StoredSnapshot(ctx, 7, 9)
	if err != nil || snapshot.Revision != cv.Revision || string(snapshot.PayloadJSON) != "{}" {
		t.Fatalf("预览时应返回未同步的旧画布：%+v %v", snapshot, err)
	}
	beforeOpen, err := canvasRepo.GetByID(ctx, 7, 9)
	if err != nil || beforeOpen.Revision != cv.Revision || string(beforeOpen.PayloadJSON) != "{}" {
		t.Fatalf("预览改写了短剧画布：%+v %v", beforeOpen, err)
	}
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
