package script_test

import (
	"strings"
	"testing"

	"video-canvas/internal/drama/script"
)

// mixedZH 是中文剧里偶尔一句英文台词；括号里的语言说法不是语气。
const mixedZH = `1-1 日/内 · 林家老宅客厅
林川（英文，压低声音）：Let's go.
苏晚：你说什么？
`

// TestParseForeignLineInChineseScript 中文剧本里的一句英文要留下语言标记，语音合成才知道该换音色。
func TestParseForeignLineInChineseScript(t *testing.T) {
	r := newRoster()
	res := script.Parse(mixedZH, r)
	els := res.Scenes[0].Elements
	if len(els) < 4 {
		t.Fatalf("元素=%+v", els)
	}
	if els[0].Language != script.LangEN {
		t.Fatalf("角色行应带英文标记：%+v", els[0])
	}
	if els[1].Text != "压低声音" {
		t.Fatalf("语气里不该留下语言说法：%+v", els[1])
	}
	if els[2].Text != "Let's go." {
		t.Fatalf("台词=%q", els[2].Text)
	}
	md := script.Render(res.Scenes, 1, r)
	if !strings.Contains(md, "（英文，压低声音）：Let's go.") {
		t.Fatalf("渲染丢了语言标记：\n%s", md)
	}
	// 再解析一次必须稳定，否则每次保存都会改写这一行。
	again := script.Parse(md, r).Scenes[0].Elements
	if again[0].Language != script.LangEN || again[1].Text != "压低声音" {
		t.Fatalf("往返不稳定：%+v", again[:3])
	}
}

// TestParseForeignLineInEnglishScript 英文剧里偶尔一句中文，标记写成 in Chinese。
func TestParseForeignLineInEnglishScript(t *testing.T) {
	text := `## Scene 1
**INT. KITCHEN - DAY**
**MARY** (in Chinese, low): "你好。"
`
	r := newENRoster()
	opts := script.Opts{Language: script.LangEN}
	res := script.ParseLang(text, r, opts)
	els := res.Scenes[0].Elements
	if len(els) != 3 || els[0].Language != "zh" {
		t.Fatalf("元素=%+v", els)
	}
	if els[1].Text != "low" || els[2].Text != "你好。" {
		t.Fatalf("语气与台词：%+v", els[1:])
	}
	md := script.RenderLang(res.Scenes, 1, r, opts)
	if !strings.Contains(md, `**MARY** (in Chinese, low): "你好。"`) {
		t.Fatalf("渲染丢了语言标记：\n%s", md)
	}
}

// TestLanguageTagNotATone 回归：普通语气词不是语言标记。
func TestLanguageTagNotATone(t *testing.T) {
	res := script.Parse("1-1 日/内 · 客厅\n林川（低声）：走。\n", newRoster())
	els := res.Scenes[0].Elements
	if els[0].Language != "" {
		t.Fatalf("低声被当成语言：%+v", els[0])
	}
}
