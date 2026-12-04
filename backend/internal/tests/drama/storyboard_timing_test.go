package drama_test

import (
	"errors"
	"strings"
	"testing"
	"unicode"

	"video-canvas/internal/drama"
)

// 英文创作稿按词计长度，同内容字符数约为中文的两三倍；上限必须按语言分，
// 否则英文项目在 2 万字处必被截，重试同样输入也过不去。
func TestDraftLimitFollowsLanguage(t *testing.T) {
	en := []byte(strings.Repeat("a", 45000))
	if _, err := drama.DecodeOutputLang("storyboard", en, drama.LanguageEN); err != nil {
		t.Fatalf("英文 45000 字符应在上限内: %v", err)
	}
	zh := []byte(strings.Repeat("字", 45000))
	if _, err := drama.DecodeOutputLang("storyboard", zh, drama.LanguageZH); !errors.Is(err, drama.ErrDraftTooLong) {
		t.Fatalf("中文 45000 字符应判超长，got %v", err)
	}
}

// 时间轴写法跟视频模型版本走：Seedance 2.0 只认镜头编号，2.5 认整数秒时间码。
func TestStoryboardTimingFollowsVideoFormat(t *testing.T) {
	vars := map[string]any{"max_seconds": 15}

	shot, err := drama.PromptWithTimingLang("storyboard", vars, "", drama.LanguageZH, drama.TimingShotNumber)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(shot, "镜头1") {
		t.Fatal("2.0 正文时间轴应写镜头编号")
	}
	if strings.Contains(shot, "0-3秒") {
		t.Fatal("2.0 正文不该出现绝对秒数示例")
	}

	stamp, err := drama.PromptWithTimingLang("storyboard", vars, "", drama.LanguageZH, drama.TimingTimestamp)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(stamp, "0-3秒") {
		t.Fatal("2.5 正文应保留整数秒时间码示例")
	}

	en, err := drama.PromptWithTimingLang("storyboard", vars, "", drama.LanguageEN, drama.TimingShotNumber)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(en, "Shot 1") || strings.Contains(en, "0-3s") {
		t.Fatal("英文 2.0 正文应写 Shot N 且不带绝对秒数")
	}
}

// 模型能力里的 prompt_format 要能区分 Seedance 2.0 与 2.5，未知值仍回落通用。
func TestNormalizePromptFormatSeedance25(t *testing.T) {
	for in, want := range map[string]string{
		"seedance":     drama.PromptFormatSeedance,
		"seedance-2.5": drama.PromptFormatSeedance25,
		"":             drama.PromptFormatGeneric,
		"unknown":      drama.PromptFormatGeneric,
	} {
		if got := drama.NormalizePromptFormat(in); got != want {
			t.Fatalf("NormalizePromptFormat(%q)=%q，应为 %q", in, got, want)
		}
	}
}

// 项目里的预设正文是建项目时复制的旧副本，没有占位符；时间轴那一栏仍要按视频模型版本改写，
// 否则 2.0 项目会一直拿到 2.5 的精确秒数写法。
func TestStoryboardTimingRewritesLegacyBody(t *testing.T) {
	vars := map[string]any{"max_seconds": 15}
	legacy := "5. 【时间轴】List the shots in order, each line starting with `start-end seconds:`."
	out, err := drama.PromptWithTimingLang("storyboard", vars, legacy, drama.LanguageEN, drama.TimingShotNumber)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out, "Shot 1") || strings.Contains(out, "start-end seconds") {
		t.Fatal("旧版预设正文的时间轴应被改写为镜头编号")
	}
}

// 英文分镜正文除协议标记外不许有汉字。
//
// 六个栏名（【画幅风格】…【限制】）与台词引号『』是固定协议：英文项目逐字复制，
// 属既有设计（TestEnglishPromptKeepsProtocol 守着）。其余都是内容——英文项目的
// 成片语言是英文，提示词里夹整句中文（负向约束、台词模板、括注说明）会让模型
// 收到一份中英混排的稿子。这条测试只留协议标记，其余汉字一律算残留。
func TestEnglishStoryboardHasNoProseChinese(t *testing.T) {
	body := drama.PromptBodyLang("storyboard", drama.LanguageEN)
	for _, marker := range []string{
		"【画幅风格】", "【场景与光】", "【参考与人物】",
		"【站位】", "【时间轴】", "【限制】", "『", "』",
	} {
		body = strings.ReplaceAll(body, marker, "")
	}
	var bad []rune
	for _, r := range body {
		if unicode.Is(unicode.Han, r) {
			bad = append(bad, r)
		}
	}
	if len(bad) > 0 {
		t.Fatalf("英文正文仍有 %d 个非协议汉字：%q", len(bad), string(bad))
	}
}
