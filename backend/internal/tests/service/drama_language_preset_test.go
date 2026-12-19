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

// 用已发布迁移里的真实正文，避免在测试里再维护旧版提示词。
func originalChinesePreset(t *testing.T, step string) string {
	t.Helper()
	sql, err := migrations.FS.ReadFile("0048_drama_prompt_presets.sql")
	if err != nil {
		t.Fatal(err)
	}
	_, tail, ok := strings.Cut(string(sql), "('"+step+"', '标准版', '沿用原内置提示词', $drama_body$")
	body, _, end := strings.Cut(tail, "$drama_body$")
	if !ok || !end {
		t.Fatalf("找不到原始 %s 标准版", step)
	}
	return body
}

func TestDramaLanguagePresetOnlyRefreshesUneditedChineseSeeds(t *testing.T) {
	for _, step := range []string{"scripts", "video"} {
		old := originalChinesePreset(t, step)
		current := drama.PromptBody(service.DramaPromptPages(step)[0])
		for _, tc := range []struct {
			name, lang, body string
			revision         int
			actor            uint64
			want             string
		}{
			{"未编辑种子", "zh", old, 1, 0, current},
			{"修改正文", "zh", old + "补充", 1, 0, old + "补充"},
			{"另存同文", "zh", old, 1, 7, old},
			{"编辑后还原", "zh", old, 2, 0, old},
			{"英文组同文", "en", old, 1, 0, old},
		} {
			t.Run(step+"/"+tc.name, func(t *testing.T) {
				store := defaultPresetSnapshotStore()
				for i := range store.rows {
					store.rows[i].Language = tc.lang
				}
				index := slices.Index(service.DramaPromptSteps, step)
				row := &store.rows[index]
				row.Body, row.Revision, row.UpdatedBy = tc.body, tc.revision, tc.actor
				memory := newDramaMemory()
				svc, registry := dramaTestService(memory, &dramaTextStreamer{}, nil, store)
				dramaModelRegistry(registry, nil)
				templates, err := svc.PromptTemplates(context.Background(), tc.lang)
				if err != nil || templates[index].Pages[0].Body != tc.want {
					t.Fatalf("个人编辑器默认正文不符，err=%v", err)
				}
				if tc.lang == drama.LanguageZH {
					assertLanguagePresetSelection(t, svc, memory, row.DramaPromptPreset, tc.want)
				}
				if row.Body != tc.body || row.Revision != tc.revision || row.UpdatedBy != tc.actor {
					t.Fatal("读取模板修改了原始行")
				}
			})
		}
	}
}

// 默认选择和按编号重选应冻结同一正文，保留版本号。
func assertLanguagePresetSelection(t *testing.T, svc *service.DramaService, memory *dramaMemory, row model.DramaPromptPreset, want string) {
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
		got := settings[row.Step]
		if got.Source != "preset" || got.Version != row.Revision || got.Bodies[service.DramaPromptPages(row.Step)[0]] != want {
			t.Fatal("项目未冻结正确的预设正文或修订号")
		}
	}
	check()
	patch := &model.UpdateDramaReq{Revision: memory.project.Revision, Prompts: map[string]model.DramaPromptChoice{
		row.Step: {Source: "preset", ID: idcodec.ID(row.ID), Revision: row.Revision},
	}}
	if _, err := svc.Update(context.Background(), 7, memory.project.ID, patch); err != nil {
		t.Fatal(err)
	}
	check()
}
