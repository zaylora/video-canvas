package service_test

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"video-canvas/internal/drama"
	"video-canvas/internal/llmgateway"
	"video-canvas/internal/model"
	"video-canvas/internal/pkg/idcodec"
)

// scene_views 的创作段标题与 asset_prompts 不同，用标题区分这次调用走的是哪一套模板。
const (
	sceneViewsHeading     = "# 场景模板提示词创作"
	assetPromptsHeading   = "# 资产图提示词创作"
	customSceneMarker     = "自写场景模板：主视图加平面图"
	customAssetMarker     = "自写资产模板：角色四视图"
	sceneNodeID           = "node-村口"
	characterNodeID       = "node-苏晚"
	propNodeID            = "node-钥匙"
	sceneAssetDescription = "村口夜戏，空间布局固定"
)

// sceneFakeModel 让拆解按测试需要的资产类型作答，提示词调用复用 dramaFakeModel 按 node_id 回填。
func sceneFakeModel(assets []drama.Asset) (*dramaFakeModel, func(context.Context, string) (*llmgateway.Result, error)) {
	base := &dramaFakeModel{}
	raw, _ := json.Marshal(drama.BreakdownOutput{Assets: assets})
	respond := func(ctx context.Context, prompt string) (*llmgateway.Result, error) {
		if strings.Contains(prompt, `"node_id"`) {
			return base.respond(ctx, prompt)
		}
		if strings.Contains(prompt, `"episode_numbers"`) || strings.Contains(prompt, "第1集正文") {
			return &llmgateway.Result{Text: string(raw)}, nil
		}
		return base.respond(ctx, prompt)
	}
	return base, respond
}

// runSceneBreakdown 用给定项目提示词设置和拆解资产跑一次单集拆解，返回发出的全部提示词。
func runSceneBreakdown(t *testing.T, assets []drama.Asset, settings string) []string {
	t.Helper()
	r := newDramaMemory()
	r.project.Ratio = "9:16"
	r.project.ImageParams = []byte(`{"scene":{"aspect_ratio":"1:1"}}`)
	if settings != "" {
		r.project.PromptSettings = []byte(settings)
	}
	dramaAddEpisode(r, 1, "第1集正文")
	c := &dramaPipelineCanvas{mem: r}
	_, respond := sceneFakeModel(assets)
	e := &dramaTextStreamer{respond: respond}
	s, _ := dramaTestService(r, e, c)
	j, err := s.CreateJob(context.Background(), 7, 1, &model.DramaJobReq{Step: "breakdown", Episodes: []int{1}})
	if err != nil {
		t.Fatal(err)
	}
	if err = s.HandleDrama(context.Background(), 7, 1, uint64(j.ID)); err != nil {
		t.Fatal(err)
	}
	if got := r.jobs[0]; got.Status != "succeeded" {
		t.Fatalf("拆解应成功：%s %d %q", got.Status, got.ErrorCode, got.ErrorMessage)
	}
	return e.prompts
}

func creativePrompts(prompts []string) (scene, asset []string) {
	for _, prompt := range prompts {
		if strings.Contains(prompt, sceneViewsHeading) {
			scene = append(scene, prompt)
		}
		if strings.Contains(prompt, assetPromptsHeading) {
			asset = append(asset, prompt)
		}
	}
	return scene, asset
}

func scenePreset(t *testing.T) string {
	t.Helper()
	raw, err := json.Marshal(map[string]model.DramaPromptSetting{"scene_views": {Source: "preset", ID: 5, Version: 1, Bodies: map[string]string{"scene_views": drama.PromptBody("scene_views")}}})
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}

// 选用独立模板后，场景资产单独走 scene_views，角色与道具走 asset_prompts；两组各自带自己的节点，不互相带入。
func TestDramaBreakdownRoutesAssetPromptsByType(t *testing.T) {
	character := drama.Asset{Type: "character", Name: "苏晚", Aliases: []string{}, Episodes: []int{1}, Description: "女主"}
	prop := drama.Asset{Type: "prop", Name: "钥匙", Aliases: []string{}, Episodes: []int{1}, Description: "铜钥匙"}
	scene := drama.Asset{Type: "scene", Name: "村口", Aliases: []string{}, Episodes: []int{1}, Description: sceneAssetDescription}

	t.Run("默认沿用原资产图提示词并保留顺序", func(t *testing.T) {
		prompts := runSceneBreakdown(t, []drama.Asset{character, scene, prop}, "")
		scenes, assets := creativePrompts(prompts)
		if len(scenes) != 0 || len(assets) != 1 || !strings.Contains(assets[0], "场景：空间格局图") {
			t.Fatalf("默认应共用一套资产图提示词：scene=%d asset=%d", len(scenes), len(assets))
		}
		first, second, third := strings.Index(assets[0], characterNodeID), strings.Index(assets[0], sceneNodeID), strings.Index(assets[0], propNodeID)
		if first < 0 || first >= second || second >= third || len(prompts) != 4 {
			t.Fatalf("同批资产顺序或调用次数不符：%d %d %d，调用 %d 次", first, second, third, len(prompts))
		}
	})

	t.Run("只有角色道具时不调用场景模板", func(t *testing.T) {
		scenePrompts, assetPrompts := creativePrompts(runSceneBreakdown(t, []drama.Asset{character, prop}, scenePreset(t)))
		if len(scenePrompts) != 0 || len(assetPrompts) != 1 {
			t.Fatalf("只应走资产图提示词：scene=%d asset=%d", len(scenePrompts), len(assetPrompts))
		}
		if !strings.Contains(assetPrompts[0], characterNodeID) || !strings.Contains(assetPrompts[0], propNodeID) || strings.Contains(assetPrompts[0], sceneNodeID) {
			t.Fatalf("资产图提示词应只带角色与道具节点：%s", assetPrompts[0])
		}
	})

	t.Run("只有场景时只走场景模板", func(t *testing.T) {
		scenePrompts, assetPrompts := creativePrompts(runSceneBreakdown(t, []drama.Asset{scene}, scenePreset(t)))
		if len(scenePrompts) != 1 || len(assetPrompts) != 0 {
			t.Fatalf("只应走场景模板：scene=%d asset=%d", len(scenePrompts), len(assetPrompts))
		}
		if !strings.Contains(scenePrompts[0], sceneNodeID) || strings.Contains(scenePrompts[0], characterNodeID) {
			t.Fatalf("场景模板应只带场景节点：%s", scenePrompts[0])
		}
		if !strings.Contains(scenePrompts[0], "空间地图") || !strings.Contains(scenePrompts[0], "反向 180°") {
			t.Fatalf("场景模板应包含空间地图与辅助视图要求：%s", scenePrompts[0])
		}
	})

	t.Run("混合资产分两组各自写回", func(t *testing.T) {
		prompts := runSceneBreakdown(t, []drama.Asset{character, prop, scene}, scenePreset(t))
		scenePrompts, assetPrompts := creativePrompts(prompts)
		if len(scenePrompts) != 1 || len(assetPrompts) != 1 {
			t.Fatalf("场景与角色道具应各调用一次：scene=%d asset=%d", len(scenePrompts), len(assetPrompts))
		}
		if !strings.Contains(scenePrompts[0], sceneNodeID) || strings.Contains(scenePrompts[0], characterNodeID) || strings.Contains(scenePrompts[0], propNodeID) {
			t.Fatalf("场景模板不应带入角色与道具节点：%s", scenePrompts[0])
		}
		if strings.Contains(assetPrompts[0], sceneNodeID) || !strings.Contains(assetPrompts[0], characterNodeID) || !strings.Contains(assetPrompts[0], propNodeID) {
			t.Fatalf("资产图提示词不应带入场景节点：%s", assetPrompts[0])
		}
		if !strings.Contains(scenePrompts[0], `"ratio":"1:1"`) || !strings.Contains(assetPrompts[0], `"ratio":"9:16"`) {
			t.Fatal("独立场景模板应优先使用场景图片画幅，其他资产仍按原画幅")
		}
		// 两组分别调用格式段整理，格式段输入只含各自节点
		formatCalls := 0
		for _, prompt := range prompts {
			if strings.Contains(prompt, `"draft_md"`) && strings.Contains(prompt, "资产图提示词格式化") {
				formatCalls++
				if strings.Contains(prompt, sceneNodeID) && strings.Contains(prompt, characterNodeID) {
					t.Fatalf("格式段不应把两组节点混在一起：%s", prompt)
				}
			}
		}
		if formatCalls != 2 {
			t.Fatalf("两组应各调用一次格式段，实际 %d", formatCalls)
		}
	})
}

// 项目里选了「我的 · 场景模板」时拆解写场景提示词要用它，且不影响角色道具那一组。
func TestDramaBreakdownUsesSceneViewsSetting(t *testing.T) {
	character := drama.Asset{Type: "character", Name: "苏晚", Aliases: []string{}, Episodes: []int{1}, Description: "女主"}
	scene := drama.Asset{Type: "scene", Name: "村口", Aliases: []string{}, Episodes: []int{1}, Description: sceneAssetDescription}
	settings := `{
		"asset_prompts":{"source":"mine","id":3,"label":"我的 · 资产","bodies":{"asset_prompts":"` + customAssetMarker + `"}},
		"scene_views":{"source":"mine","id":4,"label":"我的 · 场景","bodies":{"scene_views":"` + customSceneMarker + `"}}
	}`
	prompts := runSceneBreakdown(t, []drama.Asset{character, scene}, settings)
	scenePrompts, assetPrompts := creativePrompts(prompts)
	if len(scenePrompts) != 1 || len(assetPrompts) != 1 {
		t.Fatalf("场景与角色应各调用一次：scene=%d asset=%d", len(scenePrompts), len(assetPrompts))
	}
	if !strings.Contains(scenePrompts[0], customSceneMarker) || strings.Contains(scenePrompts[0], customAssetMarker) || strings.Contains(scenePrompts[0], "多视图") || strings.Contains(scenePrompts[0], "不写编号") {
		t.Fatalf("场景调用应使用场景模板的自定义正文：%s", scenePrompts[0])
	}
	if !strings.Contains(assetPrompts[0], customAssetMarker) || strings.Contains(assetPrompts[0], customSceneMarker) {
		t.Fatalf("资产图调用应使用资产图提示词的自定义正文：%s", assetPrompts[0])
	}
}

// 旧项目与显式恢复默认的项目均复用既有资产图正文，历史 builtin 正文也不得被误激活。
func TestDramaSceneViewsFollowAssetSetting(t *testing.T) {
	scene := drama.Asset{Type: "scene", Name: "村口", Aliases: []string{}, Episodes: []int{1}, Description: sceneAssetDescription}
	for _, extra := range []string{"", `,"scene_views":{"source":"builtin","bodies":{"scene_views":"旧版五格"}}`, `,"scene_views":{"source":"mine","bodies":{}}`} {
		settings := `{"asset_prompts":{"source":"mine","id":3,"label":"我的 · 构图","bodies":{"asset_prompts":"旧项目资产模板"}}` + extra + "}"
		scenes, assets := creativePrompts(runSceneBreakdown(t, []drama.Asset{scene}, settings))
		if len(scenes) != 0 || len(assets) != 1 || !strings.Contains(assets[0], "旧项目资产模板") {
			t.Errorf("应沿用原有资产图模板：额外设置 %q，scene=%d asset=%d", extra, len(scenes), len(assets))
		}
	}
}

func TestDramaSceneViewsProjectDefaultAndReset(t *testing.T) {
	ctx := context.Background()
	r := newDramaMemory()
	store := defaultPresetSnapshotStore()
	svc, registry := dramaTestService(r, &dramaTextStreamer{}, nil, store)
	dramaModelRegistry(registry, nil)
	if err := createWithModels(r, svc, "", model.DramaImageModels{}); err != nil {
		t.Fatal(err)
	}
	check := func(want string) {
		t.Helper()
		view, err := svc.Get(ctx, 7, r.project.ID)
		if err != nil {
			t.Fatal(err)
		}
		setting := view.PromptSettings["scene_views"]
		if setting.Source != want || (want == "builtin" && (setting.ID != 0 || setting.Label != "跟随资产图提示词")) || view.PromptSettings["asset_prompts"].Source != "preset" {
			t.Errorf("场景选择应为 %s 且不影响资产图预设，实际 %+v", want, setting)
		}
	}
	check("builtin")
	update := func(choice model.DramaPromptChoice) {
		t.Helper()
		if _, err := svc.Update(ctx, 7, r.project.ID, &model.UpdateDramaReq{Revision: r.project.Revision, Prompts: map[string]model.DramaPromptChoice{"scene_views": choice}}); err != nil {
			t.Fatal(err)
		}
	}
	row := store.rows[4]
	update(model.DramaPromptChoice{Source: "preset", ID: idcodec.ID(row.ID), Revision: row.Revision})
	check("preset")
	store.rows = nil // 即使目录暂缺也能恢复跟随。
	update(model.DramaPromptChoice{Source: "builtin"})
	check("builtin")
}

func TestDramaSceneViewsQuoteAndQueuedChoice(t *testing.T) {
	ctx := context.Background()
	for _, tc := range []struct {
		name, settings, changed string
		calls                   int
	}{
		{"默认", "", scenePreset(t), 2},
		{"独立场景", scenePreset(t), "", 4},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := newDramaMemory()
			r.project.Ratio = "9:16"
			r.project.PromptSettings = []byte(tc.settings)
			dramaAddEpisode(r, 1, "第1集正文")
			_, respond := sceneFakeModel([]drama.Asset{
				{Type: "scene", Name: "村口", Aliases: []string{}, Episodes: []int{1}, Description: sceneAssetDescription},
				{Type: "prop", Name: "钥匙", Aliases: []string{}, Episodes: []int{1}, Description: "铜钥匙"},
			})
			e := &dramaTextStreamer{respond: respond}
			s, _ := dramaTestService(r, e, &dramaPipelineCanvas{mem: r})
			for _, step := range []string{"breakdown", "asset_prompts"} {
				r.project.PromptSettings = []byte(tc.settings)
				req := &model.DramaJobReq{Step: step, Episodes: []int{1}}
				calls := tc.calls
				if step == "breakdown" {
					calls += 2
				}
				quote, err := s.Estimate(ctx, 7, 1, req)
				if err != nil || quote != 5*calls {
					t.Fatalf("%s 估价=%d，期望 %d，err=%v", step, quote, 5*calls, err)
				}
				j, err := s.CreateJob(ctx, 7, 1, req)
				if err != nil {
					t.Fatal(err)
				}
				if r.credit.Frozen != quote {
					t.Fatalf("冻结积分=%d，估价=%d", r.credit.Frozen, quote)
				}
				r.project.PromptSettings = []byte(tc.changed)
				before := len(e.prompts)
				if err = s.HandleDrama(ctx, 7, 1, uint64(j.ID)); err != nil {
					t.Fatal(err)
				}
				if len(e.prompts)-before != calls || r.jobs[len(r.jobs)-1].Status != "succeeded" {
					t.Fatalf("%s 必须按入队时选择执行，实际调用 %d 次，期望 %d", step, len(e.prompts)-before, calls)
				}
			}
		})
	}
}
