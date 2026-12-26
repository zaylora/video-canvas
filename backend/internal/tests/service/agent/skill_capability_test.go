package agent_test

import (
	"context"
	"strings"
	"testing"

	"video-canvas/internal/pkg/i18n"
	"video-canvas/internal/provider"
	. "video-canvas/internal/service/agent"
)

func TestAgentBridge_SkillCapabilityNote(t *testing.T) {
	ctx := context.Background()
	setup := func(t *testing.T, body string) (*skillEnv, string) {
		t.Helper()
		se := newSkillEnv(t)
		mustConfirm(t, se, 1, standardPkg(t, "guarded", body))
		if _, err := se.svc.SetEnabled(ctx, 1, "guarded", true); err != nil {
			t.Fatal(err)
		}
		return se, "guarded"
	}

	t.Run("视觉、视频和联网能力缺失时给出明确降级提示", func(t *testing.T) {
		se, name := setup(t, "先 canvas_inspect_image 检查画面，再用 canvas_inspect_video 看视频；需要资料时 web_search；整理用 canvas_arrange。")
		b := newBridgeEnvWith(t, se.svc, nil)
		b.reg.snap.Model.Capabilities.Vision = false
		b.reg.snap.Model.Capabilities.Video = false
		tok, _ := b.token(t, "all")

		res := b.tool(t, tok, "skill_read", map[string]any{"name": name})
		if res.IsError {
			t.Fatalf("skill_read 失败: %+v", res)
		}
		for _, want := range []string{
			"<运行时能力提示>",
			"工具 canvas_inspect_image 当前不可用：当前模型不支持看图",
			"工具 canvas_inspect_video 当前不可用：当前模型不支持看图或看视频",
			"工具 web_search 当前不可用：当前站点未启用联网能力",
			"不要假装看过",
		} {
			if !strings.Contains(res.Content, want) {
				t.Errorf("缺少 %q:\n%s", want, res.Content)
			}
		}
		if strings.Contains(res.Content, "工具 canvas_arrange 当前不可用") {
			t.Errorf("canvas_arrange 在 all 模式可用，不该提示缺失:\n%s", res.Content)
		}
	})

	t.Run("能力齐全时不附加提示，停用与模式限制给出对应原因", func(t *testing.T) {
		se, name := setup(t, "先 canvas_inspect_image 和 canvas_inspect_video，再 canvas_arrange。")
		b := newBridgeEnvWithSkills(t, se.svc)
		b.reg.snap.Model.Capabilities.Video = true
		tok, _ := b.token(t, "all")
		res := b.tool(t, tok, "skill_read", map[string]any{"name": name})
		if res.IsError || strings.Contains(res.Content, "<运行时能力提示>") {
			t.Fatalf("能力齐全时不应有降级提示: %+v", res)
		}

		b.br.SetDisabledTools([]string{"canvas_arrange"})
		tok2, _ := b.token(t, "all")
		disabled := b.tool(t, tok2, "skill_read", map[string]any{"name": name})
		if !strings.Contains(disabled.Content, "工具 canvas_arrange 当前不可用：当前配置已停用该工具") {
			t.Errorf("应提示停用原因:\n%s", disabled.Content)
		}
		if strings.Contains(disabled.Content, "canvas_inspect_image 当前不可用") {
			t.Errorf("视觉能力齐全时不应提示看图缺失:\n%s", disabled.Content)
		}
	})

	t.Run("任务模式限制与否定句不误报", func(t *testing.T) {
		se, name := setup(t, "当前剧本模式只写文本；canvas_arrange 不适用。\n这里不调用 canvas_compose。")
		b := newBridgeEnvWithSkills(t, se.svc)
		tok, _ := b.token(t, "script")
		res := b.tool(t, tok, "skill_read", map[string]any{"name": name})
		if res.IsError || !strings.Contains(res.Content, "工具 canvas_arrange 当前不可用：当前任务模式「剧本创编」不开放该工具") {
			t.Errorf("应提示模式限制:\n%s", res.Content)
		}
		if strings.Contains(res.Content, "工具 canvas_compose") {
			t.Errorf("否定句里的工具名不应被当成依赖:\n%s", res.Content)
		}
	})
}

func TestAgentBridge_SkillCapabilityNoteVideoFrames(t *testing.T) {
	ctx := context.Background()
	setup := func(t *testing.T, body string, tune func(*BridgeDeps)) (*skillEnv, *bridgeEnv, string) {
		t.Helper()
		se := newSkillEnv(t)
		mustConfirm(t, se, 1, standardPkg(t, "video-cap", body))
		if _, err := se.svc.SetEnabled(ctx, 1, "video-cap", true); err != nil {
			t.Fatal(err)
		}
		b := newBridgeEnvWithTune(t, se.svc, nil, tune)
		return se, b, "video-cap"
	}
	const body = "用 canvas_inspect_video 看视频，必要时用 canvas_capture_frame 截帧。"

	t.Run("视频工具停用时不建议用同一工具抽帧", func(t *testing.T) {
		_, b, name := setup(t, body, nil)
		b.reg.snap.Model.Capabilities.Vision = true
		b.reg.snap.Model.Capabilities.Video = false
		b.br.SetDisabledTools([]string{"canvas_inspect_video"})
		tok, _ := b.token(t, "all")
		res := b.tool(t, tok, "skill_read", map[string]any{"name": name})
		if res.IsError || !strings.Contains(res.Content, "canvas_inspect_video 当前不可用") || strings.Contains(res.Content, "只能先抽帧再分析抽样画面") {
			t.Fatalf("视频工具停用时不应给出矛盾提示 %s", res.Content)
		}
	})

	t.Run("仅支持看图且能抽帧时只分析抽样画面，不能分析声音", func(t *testing.T) {
		_, b, name := setup(t, body, nil)
		b.reg.snap.Model.Capabilities.Vision = true
		b.reg.snap.Model.Capabilities.Video = false
		tok, _ := b.token(t, "all")
		res := b.tool(t, tok, "skill_read", map[string]any{"name": name})
		if res.IsError {
			t.Fatalf("skill_read 失败: %+v", res)
		}
		for _, want := range []string{
			"<运行时能力提示>", "只能先抽帧再分析抽样画面", "不能分析声音",
		} {
			if !strings.Contains(res.Content, want) {
				t.Errorf("缺少 %q:\n%s", want, res.Content)
			}
		}
		for _, unexpected := range []string{
			"canvas_inspect_video 当前不可用", "canvas_capture_frame 当前不可用",
		} {
			if strings.Contains(res.Content, unexpected) {
				t.Errorf("有抽帧和帧存储时不应提示不可用 %q:\n%s", unexpected, res.Content)
			}
		}
	})

	t.Run("仅支持看图且服务器无法抽帧时提示提供关键帧或文字说明", func(t *testing.T) {
		for _, tc := range []struct {
			name string
			tune func(*BridgeDeps)
		}{
			{name: "没有抽帧器", tune: func(d *BridgeDeps) { d.Frames = nil }},
			{name: "抽帧器不可用", tune: func(d *BridgeDeps) { d.Frames = &fakeFrames{unavailable: true} }},
		} {
			t.Run(tc.name, func(t *testing.T) {
				_, b, name := setup(t, body, tc.tune)
				b.reg.snap.Model.Capabilities.Vision = true
				b.reg.snap.Model.Capabilities.Video = false
				tok, _ := b.token(t, "all")
				res := b.tool(t, tok, "skill_read", map[string]any{"name": name})
				for _, want := range []string{
					"工具 canvas_inspect_video 当前不可用：当前模型不支持原生看视频，且服务器无法抽帧",
					"请让用户提供关键帧图片或文字说明画面",
					"工具 canvas_capture_frame 当前不可用：服务器无法抽帧",
					"截取帧",
				} {
					if !strings.Contains(res.Content, want) {
						t.Errorf("缺少 %q:\n%s", want, res.Content)
					}
				}
				if strings.Contains(res.Content, "只能先抽帧再分析抽样画面") {
					t.Errorf("无法抽帧时不应提示可以抽帧分析:\n%s", res.Content)
				}
			})
		}
	})

	t.Run("原生视频可用时优先直读，不提示抽帧降级", func(t *testing.T) {
		_, b, name := setup(t, body, func(d *BridgeDeps) {
			d.Frames = nil
			d.FrameStore = nil
		})
		b.reg.snap.Model.Capabilities.Vision = true
		b.reg.snap.Model.Capabilities.Video = true
		tok, _ := b.token(t, "all")
		res := b.tool(t, tok, "skill_read", map[string]any{"name": name})
		if strings.Contains(res.Content, "canvas_inspect_video 当前不可用") ||
			strings.Contains(res.Content, "只能先抽帧再分析抽样画面") {
			t.Errorf("原生视频可用时不应提示看视频不可用或抽帧降级:\n%s", res.Content)
		}
		for _, want := range []string{
			"工具 canvas_capture_frame 当前不可用：服务器无法抽帧",
		} {
			if !strings.Contains(res.Content, want) {
				t.Errorf("截帧依赖抽帧，缺少 %q:\n%s", want, res.Content)
			}
		}
	})

	t.Run("有抽帧但没有帧存储时截帧单独不可用", func(t *testing.T) {
		_, b, name := setup(t, body, func(d *BridgeDeps) { d.FrameStore = nil })
		b.reg.snap.Model.Capabilities.Vision = true
		b.reg.snap.Model.Capabilities.Video = true
		tok, _ := b.token(t, "all")
		res := b.tool(t, tok, "skill_read", map[string]any{"name": name})
		if strings.Contains(res.Content, "canvas_inspect_video 当前不可用") {
			t.Errorf("原生视频可用时看视频不应不可用:\n%s", res.Content)
		}
		if !strings.Contains(res.Content, "工具 canvas_capture_frame 当前不可用：服务器未启用帧存储") {
			t.Errorf("缺少帧存储提示:\n%s", res.Content)
		}
	})
}

func TestAgentBridge_SkillCapabilityScanning(t *testing.T) {
	ctx := context.Background()
	setup := func(t *testing.T, body string, web provider.WebAccess) (*bridgeEnv, string) {
		t.Helper()
		se := newSkillEnv(t)
		mustConfirm(t, se, 1, standardPkg(t, "scan-cap", body))
		if _, err := se.svc.SetEnabled(ctx, 1, "scan-cap", true); err != nil {
			t.Fatal(err)
		}
		b := newBridgeEnvWithTune(t, se.svc, web, nil)
		return b, "scan-cap"
	}

	t.Run("否定词只跳过所在短句，同句前的工具照常检测", func(t *testing.T) {
		b, name := setup(t, "先调用 canvas_inspect_image 检查画面，不调用 generate_media。", &fakeWeb{})
		b.reg.snap.Model.Capabilities.Vision = false
		tok, _ := b.token(t, "script")
		res := b.tool(t, tok, "skill_read", map[string]any{"name": name})
		if !strings.Contains(res.Content, "工具 canvas_inspect_image 当前不可用") {
			t.Errorf("否定词不应让同句前面的工具漏报:\n%s", res.Content)
		}
		if strings.Contains(res.Content, "工具 generate_media 当前不可用") {
			t.Errorf("否定短句里的工具不应算依赖:\n%s", res.Content)
		}
	})

	t.Run("数据字段不当成未注册工具", func(t *testing.T) {
		b, name := setup(t, "读取返回的 canvas_id、drama_project_id 字段，再用 canvas_get_state 查看画布。", &fakeWeb{})
		tok, _ := b.token(t, "all")
		res := b.tool(t, tok, "skill_read", map[string]any{"name": name})
		if strings.Contains(res.Content, "<运行时能力提示>") {
			t.Errorf("普通数据字段不应触发工具提示:\n%s", res.Content)
		}
	})

	t.Run("停用的 Agent 本地工具给出停用提示", func(t *testing.T) {
		b, name := setup(t, "批量修改用 codemode，联网缓存用 get_search_content。", &fakeWeb{})
		b.br.SetDisabledTools([]string{"codemode", "get_search_content"})
		tok, _ := b.token(t, "all")
		res := b.tool(t, tok, "skill_read", map[string]any{"name": name})
		for _, want := range []string{
			"工具 codemode 当前不可用：当前配置已停用该工具",
			"工具 get_search_content 当前不可用：当前配置已停用该工具",
		} {
			if !strings.Contains(res.Content, want) {
				t.Errorf("缺少 %q:\n%s", want, res.Content)
			}
		}
	})

	t.Run("全站关闭联网给出具体原因而不是通用停用", func(t *testing.T) {
		b, name := setup(t, "需要资料时 web_search，分页用 get_search_content。", nil)
		b.br.SetDisabledTools([]string{"web_search", "web_fetch"})
		tok, _ := b.token(t, "all")
		res := b.tool(t, tok, "skill_read", map[string]any{"name": name})
		for _, want := range []string{
			"工具 web_search 当前不可用：当前站点未启用联网能力",
			"工具 get_search_content 当前不可用：当前站点未启用联网能力",
		} {
			if !strings.Contains(res.Content, want) {
				t.Errorf("缺少 %q:\n%s", want, res.Content)
			}
		}
		if strings.Contains(res.Content, "当前配置已停用该工具") {
			t.Errorf("关闭联网不应被通用停用文案覆盖:\n%s", res.Content)
		}
	})

	t.Run("停用 web_fetch 时联网缓存读取提示依赖不可用", func(t *testing.T) {
		b, name := setup(t, "分页用 get_search_content。", &fakeWeb{})
		b.br.SetDisabledTools([]string{"web_fetch"})
		tok, _ := b.token(t, "all")
		res := b.tool(t, tok, "skill_read", map[string]any{"name": name})
		if !strings.Contains(res.Content, "工具 get_search_content 当前不可用：依赖的 web_fetch 当前不可用") {
			t.Errorf("应提示依赖的 web_fetch 不可用:\n%s", res.Content)
		}
	})
}

// 英文技能的否定步骤不要求调用工具，句号或转折后的另一个工具仍要检查。
func TestAgentBridge_SkillCapabilityEnglishInstructions(t *testing.T) {
	const body = "Do not call `canvas_compose`. Use canvas_arrange. NEVER USE generate_media; " +
		"don’t invoke web_fetch, but use web_search. 请保留我的标题。"
	ctx := context.Background()
	se := newSkillEnv(t)
	mustConfirm(t, se, 1, standardPkg(t, "mixed-language", body))
	if _, err := se.svc.SetEnabled(ctx, 1, "mixed-language", true); err != nil {
		t.Fatal(err)
	}
	b := newBridgeEnvWith(t, se.svc, nil)
	for _, locale := range []string{i18n.ZhCN, i18n.EnUS} {
		t.Run(locale, func(t *testing.T) {
			tok, _ := b.token(t, "script")
			res, err := b.br.ExecutePlatformTool(i18n.WithLocale(ctx, locale), b.rcs[tok], "read-mixed", "skill_read", []byte(`{"name":"mixed-language"}`))
			if err != nil || res.IsError {
				t.Fatalf("读取技能失败：%+v, %v", res, err)
			}
			original, note, ok := strings.Cut(res.Content, "<运行时能力提示>")
			if !ok || !strings.Contains(original, body) {
				t.Fatalf("缺少原始正文或能力提示：%s", res.Content)
			}
			for _, excluded := range []string{"canvas_compose", "generate_media", "web_fetch"} {
				if strings.Contains(note, excluded) {
					t.Errorf("否定句里的 %s 被误报为依赖：%s", excluded, note)
				}
			}
			want := []string{"工具 canvas_arrange 当前不可用：当前任务模式「剧本创编」", "工具 web_search 当前不可用：当前站点未启用联网能力"}
			if locale == i18n.EnUS {
				want = []string{"Tool canvas_arrange is unavailable", "script mode", "Tool web_search is unavailable", "Web access is disabled"}
			}
			for _, part := range want {
				if !strings.Contains(note, part) {
					t.Errorf("缺少 %q：%s", part, note)
				}
			}
		})
	}
}
