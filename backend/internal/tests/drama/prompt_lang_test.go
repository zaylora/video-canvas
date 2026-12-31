package drama_test

import (
	"strings"
	"testing"

	"video-canvas/internal/drama"
)

// creativeSteps 是必须有英文正文的创作环节，与 internal/drama 的 promptBodyEN 一一对应。
var creativeSteps = []string{"analyze", "plan", "scripts", "breakdown", "asset_prompts", "storyboard"}

// TestEnglishPromptBodyExists 挡住「切了英文其实还是中文模板」：每个创作环节都要有非空英文正文。
func TestEnglishPromptBodyExists(t *testing.T) {
	for _, step := range creativeSteps {
		body := drama.PromptBodyLang(step, drama.LanguageEN)
		if strings.TrimSpace(body) == "" {
			t.Fatalf("%s 没有英文正文", step)
		}
		if body == drama.PromptBody(step) {
			t.Fatalf("%s 的英文正文与中文正文相同", step)
		}
		if strings.Contains(body, "每秒四到五字") {
			t.Fatalf("%s 的英文正文里还留着中文字数语速，应改用 speech_rate", step)
		}
		// "in Chinese" 本身是合法标记（英文剧里的一句中文台词），只挡「整篇用中文写」这类说法
		for _, bad := range []string{"用中文", "中文剧本", "write in Chinese", "written in Chinese"} {
			if strings.Contains(body, bad) {
				t.Fatalf("%s 的英文正文里出现 %q", step, bad)
			}
		}
	}
}

// TestEnglishPromptKeepsProtocol 是这套拆法的硬约束：协议段（输入变量、输出约定、校验规则）语言中立，
// 中英两份提示词只有「提示词正文」那一段不同，别处必须逐字一致。
func TestEnglishPromptKeepsProtocol(t *testing.T) {
	vars := map[string]any{"source": "原文", "episode_seconds": 60}
	for _, step := range creativeSteps {
		zh, err := drama.PromptWithBodyLang(step, vars, "", drama.LanguageZH)
		if err != nil {
			t.Fatalf("%s 中文提示词：%v", step, err)
		}
		en, err := drama.PromptWithBodyLang(step, vars, "", drama.LanguageEN)
		if err != nil {
			t.Fatalf("%s 英文提示词：%v", step, err)
		}
		zhHead, zhTail := protocolParts(zh)
		if step == "scripts" && !strings.Contains(en, "# Episode {N}") {
			t.Fatal("英文剧本提示词没有换进英文正文")
		}
		if step == "scripts" && strings.Contains(en, "全集以「第N集」一行开头") {
			t.Fatal("英文剧本提示词里还留着中文格式规则")
		}
		enHead, enTail := protocolParts(en)
		if zhHead != enHead || zhTail != enTail {
			t.Fatalf("%s 的协议段被改动：\n中文头=%q\n英文头=%q", step, zhHead, enHead)
		}
	}
}

// TestScriptEnglishBodyKeepsFormatMarkers 防英文正文写成「纯英文格式」：解析器认的是这套标记，
// 少一个整集就会塌成一场，或台词全部降级成动作。
func TestScriptEnglishBodyKeepsFormatMarkers(t *testing.T) {
	body := drama.PromptBodyLang("scripts", drama.LanguageEN)
	for _, want := range []string{"# Episode", "## Scene", "INT.", "Characters:", "WIDE SHOT", "CLOSE-UP", "SUPER:", "Music cue", "End Hook"} {
		if !strings.Contains(body, want) {
			t.Fatalf("英文剧本正文缺少格式标记 %q", want)
		}
	}
}

// TestStoryboardEnglishBodyKeepsProtocol 分镜稿的栏名与台词引号是格式段解析用的协议，英文正文必须照抄。
func TestStoryboardEnglishBodyKeepsProtocol(t *testing.T) {
	body := drama.PromptBodyLang("storyboard", drama.LanguageEN)
	for _, want := range []string{"【画幅风格】", "【时间轴】", "【限制】", "『", "speech_rate"} {
		if !strings.Contains(body, want) {
			t.Fatalf("英文分镜正文缺少协议标记 %q", want)
		}
	}
}

// TestFormatStepHasNoEnglishBody 格式段不本地化：英文项目里仍用中文格式段，不得报错。
func TestFormatStepHasNoEnglishBody(t *testing.T) {
	if _, err := drama.PromptWithBodyLang("storyboard_format", map[string]any{"draft_md": "x"}, "", drama.LanguageEN); err != nil {
		t.Fatalf("格式段不该要求英文正文：%v", err)
	}
}

// protocolParts 把提示词切成「正文之前的协议头」和「正文之后的协议尾」。
func protocolParts(prompt string) (head, tail string) {
	const heading = "## 提示词正文\n"
	i := strings.Index(prompt, heading)
	if i < 0 {
		return prompt, ""
	}
	head = prompt[:i+len(heading)]
	rest := prompt[i+len(heading):]
	if j := strings.Index(rest, "\n## "); j >= 0 {
		return head, rest[j:]
	}
	return head, ""
}
