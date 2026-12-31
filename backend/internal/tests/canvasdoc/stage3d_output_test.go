package canvasdoc_test

import (
	"bytes"
	"encoding/json"
	"testing"
	"time"

	"video-canvas/internal/canvasdoc"
)

const storedStage = `{"version":2,"duration":5,"activeCameraId":"c1","actors":[],"props":[],"cameras":[{"id":"c1","label":"机位","position":[0,2,5],"target":[0,1,0],"fov":50,"aspectRatio":"16:9"}]}`

func stageDocument(stage string) []byte {
	return []byte(`{"nodes":[{"id":"d","type":"canvas","position":{"x":0,"y":0},"data":{"kind":"director","label":"导演台","stage3d":` + stage + `,"scene":{"name":"backup","thumb":{"assetId":"78","url":"/files/78"}}}}],"edges":[]}`)
}

func TestStage3DRecoveryCopyIsLocal(t *testing.T) {
	raw := stageDocument(storedStage)
	original := bytes.Clone(raw)
	refs, err := canvasdoc.CollectRefs(raw)
	if err != nil || len(refs.AssetIDs) != 0 {
		t.Errorf("意外引用旧缩略图 %v %v", refs, err)
	}
	shared, err := canvasdoc.ProjectShared(raw, func(id string) string { return "/preview/" + id })
	if err != nil {
		t.Errorf("分享失败 %v", err)
	} else {
		checkStageOutput(t, shared)
	}
	doc, report, err := canvasdoc.Build(canvasdoc.ExportInput{Title: "导演台", Payload: raw, Now: time.Now()})
	if err != nil {
		t.Fatal(err)
	}
	if report.SkippedAssets != 0 || len(doc.Assets) != 0 {
		t.Errorf("导出读取了旧缩略图 %v", report)
	}
	if err := doc.Validate(canvasdoc.DefaultLimits()); err != nil {
		t.Fatal(err)
	}
	if err := canvasdoc.CheckDocumentClean(doc); err != nil {
		t.Fatal(err)
	}
	restored, _, err := canvasdoc.Restore(canvasdoc.RestoreInput{Doc: doc})
	if err != nil {
		t.Fatal(err)
	}
	checkStageOutput(t, restored)
	if !bytes.Equal(original, raw) {
		t.Fatal("原始画布被修改")
	}
}

func checkStageOutput(t *testing.T, raw []byte) {
	t.Helper()
	var graph struct {
		Nodes []struct{ Data map[string]json.RawMessage }
	}
	if err := json.Unmarshal(raw, &graph); err != nil || len(graph.Nodes) != 1 {
		t.Fatalf("节点损坏 %v", err)
	}
	data := graph.Nodes[0].Data
	if _, ok := data["scene"]; ok {
		t.Error("带出了恢复副本")
	}
	if !bytes.Contains(data["stage3d"], []byte(`"activeCameraId":"c1"`)) || bytes.Contains(data["stage3d"], []byte(`"keys"`)) {
		t.Error("静态机位存档丢失或被改写")
	}
}

func TestStage3DOutputRejectsUnresolvedData(t *testing.T) {
	for _, stage := range []string{`null`, `{"version":99}`, `{"version":2}`, `{"version":2,"glbAssetId":"18",` + storedStage[len(`{"version":2,`):], `{"version":2,"thumb":{"assetId":"19"},` + storedStage[len(`{"version":2,`):]} {
		raw := stageDocument(stage)
		if _, err := canvasdoc.ProjectShared(raw, func(id string) string { return "/preview/" + id }); err == nil {
			t.Error("不应静默分享缺失的舞台或未转换的素材")
		}
		if _, _, err := canvasdoc.Build(canvasdoc.ExportInput{Title: "导演台", Payload: raw, Now: time.Now()}); err == nil {
			t.Error("不应导出无法安全转移的舞台")
		}
	}
}

func TestStage3DImportRejectsRecoveryCopy(t *testing.T) {
	var part canvasdoc.CanvasPart
	if err := json.Unmarshal(stageDocument(storedStage), &part); err != nil {
		t.Fatal(err)
	}
	doc := canvasdoc.Document{Canvas: part}
	if err := doc.Validate(canvasdoc.DefaultLimits()); err == nil {
		t.Fatal("导入文档不能夹带恢复副本")
	}
}
