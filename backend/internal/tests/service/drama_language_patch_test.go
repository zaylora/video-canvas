package service_test

import (
	"context"
	"errors"
	"strings"
	"testing"

	"video-canvas/internal/drama"
	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/i18n"
	"video-canvas/internal/pkg/idcodec"
)

// 同一次保存既切换成片语言又选模板时，模板必须匹配保存后的语言。
func TestDramaLanguagePatchUsesFinalLanguage(t *testing.T) {
	for _, lang := range []string{drama.LanguageEN, drama.LanguageZH} {
		t.Run(lang, func(t *testing.T) {
			mem := newDramaMemory()
			store := defaultPresetSnapshotStore()
			svc, registry := dramaTestService(mem, &dramaTextStreamer{}, nil, store)
			dramaModelRegistry(registry, nil)
			if err := createWithModels(mem, svc, "", model.DramaImageModels{}); err != nil {
				t.Fatal(err)
			}
			row := model.DramaPromptPreset{
				ID: 99, Step: "board", Language: lang, Name: "分镜参考", Body: "New {{画面}}",
				Status: model.DramaPresetEnabled, Revision: 1,
			}
			store.rows = append(store.rows, model.DramaPromptPresetRow{DramaPromptPreset: row})
			target := drama.LanguageEN
			before := mem.project.Revision
			patch := &model.UpdateDramaReq{
				Revision: before, Language: &target,
				Prompts: map[string]model.DramaPromptChoice{
					row.Step: {Source: "preset", ID: idcodec.ID(row.ID), Revision: row.Revision},
				},
			}
			got, err := svc.Update(context.Background(), 7, mem.project.ID, patch)
			if lang != target {
				dramaCheckCode(t, err, 67031)
				var biz *errcode.Error
				if !errors.As(err, &biz) {
					t.Fatal(err)
				}
				message := i18n.T(i18n.EnUS, biz.Key, biz.Msg, biz.Params)
				if !strings.Contains(message, row.Name) || !strings.Contains(message, "Chinese") || !strings.Contains(message, "English") {
					t.Fatalf("英文错误提示应保留模板名并说明两种语言，实际为 %q", message)
				}
				if mem.project.Revision != before || mem.project.Language != drama.LanguageZH {
					t.Fatal("语言不匹配时不应修改项目")
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if got.Language != target || got.PromptSettings[row.Step].Language != target {
				t.Fatal("项目和提示词应同时切换到英文")
			}
			assertBoardPresetSnapshot(t, svc, mem, row.Body, false, false)
		})
	}
}
