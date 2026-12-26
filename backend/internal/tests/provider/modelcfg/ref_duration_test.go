package modelcfg_test

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"

	"video-canvas/internal/provider/modelcfg"
)

func TestReferenceDurationConfig(t *testing.T) {
	m := mcLoadFixture(t, "model_video.json")
	mcDig(m, "capabilities.refs.audio")["max_total_seconds"] = 30
	mcDig(m, "capabilities.refs.video")["max_total_seconds"] = 0
	got, issues := modelcfg.ParseModel(mcMarshal(t, m))
	if got == nil || len(issues) > 0 {
		t.Fatalf("合法时长配置被拒绝：%v", issues)
	}
	raw, err := json.Marshal(got.Capabilities.Refs)
	if err != nil || !strings.Contains(string(raw), `"max_total_seconds":30`) || strings.Contains(string(raw), `"max_total_seconds":0`) {
		t.Fatalf("应保留正数并省略零值：%s, %v", raw, err)
	}
}
func TestReferenceDurationInvalid(t *testing.T) {
	mcRunCases(t, []mcCase{
		{"总时长为负数", func(m map[string]any) { mcDig(m, "capabilities.refs.video")["max_total_seconds"] = -1 }, "capabilities.refs.video.max_total_seconds", "0"},
		{"图片不支持时长", func(m map[string]any) { mcDig(m, "capabilities.refs.image")["max_total_seconds"] = 3 }, "capabilities.refs.image.max_total_seconds", "音频"},
		{"毫秒换算溢出", func(m map[string]any) {
			mcDig(m, "capabilities.refs.audio")["max_total_seconds"] = int64(9223372036854776)
		}, "capabilities.refs.audio.max_total_seconds", "0"},
	})
}
func TestReferenceDurationSchema(t *testing.T) {
	var schema map[string]any
	if err := json.Unmarshal(modelcfg.JSONSchema(), &schema); err != nil {
		t.Fatal(err)
	}
	refs := mcDig(schema, "properties.capabilities.properties.refs.properties")
	for _, kind := range []string{"video", "audio", "image"} {
		props := mcDig(refs, kind+".properties")
		req := mcDig(refs, kind)["required"].([]any)
		field := "max_total_seconds"
		if kind == "image" {
			if props[field] != nil {
				t.Fatal("图片不允许配置时长")
			}
			continue
		}
		spec, ok := props[field].(map[string]any)
		if !ok || spec["type"] != "integer" || spec["minimum"] != 0.0 || slices.Contains(req, any(field)) {
			t.Errorf("%s 缺少可选总时长声明", kind)
		}
	}
}
