// 可选的参考上限只收紧对应的生成方式和媒体种类，旧模型仍使用原来的数量限制。
package modelcfg_test

import (
	"encoding/json"
	"reflect"
	"slices"
	"strings"
	"testing"

	"video-canvas/internal/provider/modelcfg"
)

func TestParseModel_I2VLimit(t *testing.T) {
	for _, limit := range []int{0, 2} {
		m := mcLoadFixture(t, "model_video.json")
		mcDig(m, "capabilities.refs.image")["max"] = 1
		mcDig(m, "capabilities.refs.image")["max_i2v"] = limit
		got, issues := modelcfg.ParseModel(mcMarshal(t, m))
		if len(issues) != 0 || got == nil {
			t.Fatalf("调整通用上限不应使模型失效：%v", issues)
		}
		raw, err := json.Marshal(got.Capabilities.Refs)
		if err != nil || strings.Contains(string(raw), `"max_i2v":`) != (limit > 0) {
			t.Fatalf("仅序列化启用的图生图片上限：%s, %v", raw, err)
		}
	}
	mcRunCases(t, []mcCase{
		{"图生上限为负数", func(m map[string]any) { mcDig(m, "capabilities.refs.image")["max_i2v"] = -1 }, "capabilities.refs.image.max_i2v", "0"},
		{"音频不能限制图生", func(m map[string]any) { mcDig(m, "capabilities.refs.audio")["max_i2v"] = 2 }, "capabilities.refs.audio.max_i2v", "图片"},
	})
}

func TestValidateInput_I2VLimit(t *testing.T) {
	for _, tc := range []struct {
		name, op        string
		max, i2v, count int
		wantErr         string
	}{
		{"图生允许首尾帧", "i2v", 9, 2, 2, ""},
		{"图生禁止第三张图", "i2v", 9, 2, 3, "最多 2"},
		{"省略方式时使用首选方式", "", 9, 2, 3, "最多 2"},
		{"图生遵守更小的通用上限", "i2v", 1, 2, 2, "最多 1"},
		{"关闭专属上限", "i2v", 9, 0, 3, ""},
		{"全能参考使用通用上限", "omni", 9, 2, 9, ""},
		{"全能参考仍有上限", "omni", 9, 2, 10, "最多 9"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			caps := mcVideoCaps()
			caps.Ops = []string{modelcfg.OpI2V, modelcfg.OpOmni}
			if err := json.Unmarshal(mcMarshal(t, map[string]any{"max": tc.max, "max_i2v": tc.i2v}), &caps.Refs.Image); err != nil {
				t.Fatal(err)
			}
			ids := []uint64{1, 2, 3, 4, 5, 6, 7, 8, 9, 10}[:tc.count]
			input, errs := modelcfg.ValidateInput(modelcfg.KindVideo, caps, map[string]any{"prompt": "猫", "op": tc.op, "images": ids})
			if tc.wantErr == "" {
				if len(errs) != 0 || !reflect.DeepEqual(input["images"], ids) {
					t.Fatalf("允许的素材应全部保留：%v, %v", input, errs)
				}
			} else if len(errs) != 1 || errs[0].Field != "images" || !strings.Contains(errs[0].Message, tc.wantErr) {
				t.Fatalf("期望图片数量限制 %q，实际 %v", tc.wantErr, errs)
			}
		})
	}
}

func TestJSONSchema_I2VLimit(t *testing.T) {
	var schema map[string]any
	if err := json.Unmarshal(modelcfg.JSONSchema(), &schema); err != nil {
		t.Fatal(err)
	}
	refs := mcDig(schema, "properties.capabilities.properties.refs.properties")
	for _, kind := range []string{"image", "video", "audio"} {
		props := mcDig(refs, kind+".properties")
		req := mcDig(refs, kind)["required"].([]any)
		if kind != "image" {
			if props["max_i2v"] != nil {
				t.Errorf("%s 不应声明图生上限", kind)
			}
			continue
		}
		spec, ok := props["max_i2v"].(map[string]any)
		if !ok || spec["type"] != "integer" || spec["minimum"] != 0.0 || slices.Contains(req, any("max_i2v")) {
			t.Errorf("图生上限应为可选非负整数：%v", props)
		}
	}
}
