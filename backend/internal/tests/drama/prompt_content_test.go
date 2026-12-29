package drama_test

import (
	"strings"
	"testing"

	. "video-canvas/internal/drama"
)

// TestPromptContentRequirements 锁定内置提示词的关键质量要求，防止被改回小说腔或笼统写法。
func TestPromptContentRequirements(t *testing.T) {
	tests := []struct {
		step string
		want []string
	}{
		{"scripts", []string{"集尾钩子", "禁止小说式写法", "对白要口语化", "△", "场次标题行", "集号-场号 日/夜 内/外", "（OS）", "（VO）", "【闪回】", "【字幕：", "【本集完】"}},
		{"breakdown", []string{"角色表、场景表、道具表", "变体划分", "别名", "群演", "复用", "跨集"}},
		{"asset_prompts", []string{"四视图设定图", "四画面不对称分栏", "胸部以上的正面平视特写", "严格90度侧面", "脚底对齐同一水平线", "正面", "背面", "空间格局图", "产品参考图", "纯净", "不出现人物", "未成年角色"}},
		{"scene_views", []string{"全景基准", "空间地图", "反向 180°", "左侧视角", "右侧视角", "画幅宽大于高", "画幅高大于宽", "不出现人物"}},
	}
	for _, tt := range tests {
		t.Run(tt.step, func(t *testing.T) {
			prompt, err := Prompt(tt.step, map[string]any{})
			if err != nil {
				t.Fatal(err)
			}
			for _, w := range tt.want {
				if !strings.Contains(prompt, w) {
					t.Errorf("%s 提示词缺少关键要求 %q", tt.step, w)
				}
			}
			for _, banned := range []string{"Seedance", "Minimax", "MiniMax"} {
				if strings.Contains(prompt, banned) {
					t.Errorf("%s 提示词不应出现平台名 %q", tt.step, banned)
				}
			}
		})
	}
}

// 拆解、资产图提示词、分镜的输入说明里要讲清人物设定和地点描述怎么用。
func TestPromptsMentionCharacterAndLocationSettings(t *testing.T) {
	for _, step := range []string{"breakdown", "asset_prompts", "storyboard"} {
		prompt, err := Prompt(step, map[string]any{})
		if err != nil {
			t.Fatal(err)
		}
		for _, w := range []string{"characters_md", "locations_md"} {
			if !strings.Contains(prompt, w) {
				t.Errorf("%s 提示词的输入说明缺少 %q", step, w)
			}
		}
	}
}

// 竖屏剧（9:16）的角色四视图必须是 2x2 四宫格，不能沿用横版「左40%特写 + 右60%三全身」。
// 生成参数早已按剧集画幅走，提示词不分画幅就会出现「竖版参数 + 横版构图」的错配：
// 出图看上去仍是横版分栏，特写被压扁在三全身旁边。
func TestAssetPromptFourViewAdaptsRatio(t *testing.T) {
	prompt, err := Prompt("asset_prompts", map[string]any{})
	if err != nil {
		t.Fatal(err)
	}
	for _, w := range []string{
		"宽大于高", "高大于宽", "2x2 四宫格", "四画面不对称分栏",
		"左上", "右上", "左下", "右下", "严格90度侧面", "背面",
	} {
		if !strings.Contains(prompt, w) {
			t.Errorf("资产图提示词的四视图构图缺少画幅分支关键要求 %q", w)
		}
	}
	// 正文不要出现「横屏 / 竖屏 / 横版 / 竖版」：asset_prompts_format 要求最终 prompt 删掉版式写法，
	// 正文教模型写这些词，整理时会被删掉，构图分支反而失效。
	for _, bad := range []string{"横屏", "竖屏", "横版", "竖版"} {
		if strings.Contains(prompt, bad) {
			t.Errorf("资产图提示词正文不该出现版式词 %q（格式段要求最终 prompt 不含版式写法）", bad)
		}
	}
}
