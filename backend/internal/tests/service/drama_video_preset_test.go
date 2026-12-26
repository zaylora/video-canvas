package service_test

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"testing"

	"video-canvas/internal/drama"
	"video-canvas/internal/model"
	"video-canvas/internal/pkg/idcodec"
	"video-canvas/internal/service"
	"video-canvas/migrations"
)

// 从已发布的迁移取原始种子，不在测试里再抄一份旧提示词。
func originalVideoPreset(t *testing.T) string {
	t.Helper()
	sql, err := migrations.FS.ReadFile("0048_drama_prompt_presets.sql")
	if err != nil {
		t.Fatal(err)
	}
	_, tail, ok := strings.Cut(string(sql), "('video', '标准版', '沿用原内置提示词', $drama_body$")
	body, _, end := strings.Cut(tail, "$drama_body$")
	if !ok || !end || !strings.Contains(body, "同一运镜不超过两三秒") {
		t.Fatal("找不到 0048 的 video 标准版")
	}
	return body
}

// 目录展示、个人编辑器与新项目快照须一致，且不能写回原始行。相同的名字或几乎相同的正文都不足以判断是种子。
func TestDramaVideoPresetOnlyRefreshesOriginalSeed(t *testing.T) {
	old, current := originalVideoPreset(t), drama.PromptBody("storyboard")
	for _, tc := range []struct {
		name  string
		body  string
		rev   int
		actor uint64
		want  string
	}{
		{"未改动的种子", old, 1, 0, current},
		{"同名自定义", old + "\n全程固定机位。", 1, 0, old + "\n全程固定机位。"},
		{"管理员另存旧版本", old, 1, 7, old},
		{"已编辑再还原", old, 2, 0, old},
	} {
		t.Run(tc.name, func(t *testing.T) {
			store := defaultPresetSnapshotStore()
			index := slices.Index(service.DramaPromptSteps, "video")
			if index < 0 {
				t.Fatal("缺少视频预设")
			}
			row := &store.rows[index]
			row.Body, row.Revision, row.UpdatedBy = tc.body, tc.rev, tc.actor
			memory := newDramaMemory()
			svc, registry := dramaTestService(memory, &dramaTextStreamer{}, nil, store)
			dramaModelRegistry(registry, nil)
			groups, err := svc.PromptPresetCatalog(context.Background(), true)
			if err != nil {
				t.Fatal(err)
			}
			templates, err := svc.PromptTemplates(context.Background())
			if err != nil {
				t.Fatal(err)
			}
			if groups[index].Items[0].Body != tc.want || groups[index].OriginalBody != current || templates[index].Pages[0].Body != tc.want {
				t.Fatal("后台目录、原始内置正文或个人编辑器显示错误")
			}
			assertNewVideoSnapshot(t, svc, memory, row.DramaPromptPreset, tc.want)
			if row.Body != tc.body || row.Revision != tc.rev || row.UpdatedBy != tc.actor {
				t.Fatal("读取模板修改了原始行")
			}
		})
	}
}

// 未指定预设和按 ID 选择必须使用同一份创作正文、保留原有版本号。
func assertNewVideoSnapshot(t *testing.T, svc *service.DramaService, memory *dramaMemory, preset model.DramaPromptPreset, want string) {
	t.Helper()
	if err := createWithModels(memory, svc, "", model.DramaImageModels{}); err != nil {
		t.Fatal(err)
	}
	check := func() {
		t.Helper()
		var settings map[string]model.DramaPromptSetting
		if err := json.Unmarshal(memory.project.PromptSettings, &settings); err != nil {
			t.Fatal(err)
		}
		got := settings["video"]
		if got.Source != "preset" || got.Version != preset.Revision || got.Bodies["storyboard"] != want {
			t.Fatal("视频预设项目快照不符")
		}
	}
	check()
	patch := &model.UpdateDramaReq{Revision: memory.project.Revision, Prompts: map[string]model.DramaPromptChoice{
		"video": {Source: "preset", ID: idcodec.ID(preset.ID), Revision: preset.Revision},
	}}
	if _, err := svc.Update(context.Background(), 7, memory.project.ID, patch); err != nil {
		t.Fatal(err)
	}
	check()
}

// 旧项目存下来的完整正文即使与旧种子相同，也不应在执行任务时被替换。
func TestDramaVideoPresetKeepsFrozenBody(t *testing.T) {
	old := originalVideoPreset(t)
	for _, source := range []string{"preset", "mine", "skill"} {
		t.Run(source, func(t *testing.T) {
			selection := map[string]model.DramaPromptSetting{"video": {
				Source: source, ID: 5, Version: 1, Bodies: map[string]string{"storyboard": old},
			}}
			snapshot, err := json.Marshal(selection)
			if err != nil {
				t.Fatal(err)
			}
			creative, format := runStoryboardWithFormat(t, "seedance", string(snapshot))
			if !strings.Contains(creative, old) || strings.Contains(creative, "主运动") || strings.Contains(format, "主运动") {
				t.Fatal("任务应保留既有创作快照，格式段不受运镜建议影响")
			}
		})
	}
}
