package drama_test

import (
	"encoding/json"
	"strings"
	"testing"

	. "video-canvas/internal/drama"
)

// assetJSON 拼一份资产清单 JSON：只有 description / voice_prompt 两个字段按参数变长，
// 其余字段取合法值，方便只观察字数上限这一条规则。
func assetJSON(kind, description, voice string) []byte {
	body := map[string]any{
		"assets": []map[string]any{{
			"type":         kind,
			"name":         "Peter",
			"look":         "",
			"aliases":      []string{},
			"episodes":     []int{1},
			"description":  description,
			"voice_prompt": voice,
		}},
	}
	raw, err := json.Marshal(body)
	if err != nil {
		panic(err)
	}
	return raw
}

// TestAssetTextLimitChineseUnchanged 锁住中文项目的老口径：角色描述与音色都不得超过 500 字。
// 中文是最早的口径，属于既有行为，改英文上限时不能顺带把它放开。
func TestAssetTextLimitChineseUnchanged(t *testing.T) {
	ok := strings.Repeat("剑", 500)
	if _, err := DecodeOutput("breakdown_format", assetJSON("character", ok, ok)); err != nil {
		t.Fatalf("500 字应当通过，得到 %v", err)
	}
	// 显式传中文与不传语言等价
	if _, err := DecodeOutputLang("breakdown_format", assetJSON("character", ok, ok), LanguageZH); err != nil {
		t.Fatalf("显式中文 500 字应当通过，得到 %v", err)
	}
	over := strings.Repeat("剑", 501)
	if _, err := DecodeOutput("breakdown_format", assetJSON("character", over, "")); err == nil {
		t.Fatal("501 字应当判不合格")
	}
}

// TestAssetTextLimitEnglishRelaxed 检查英文项目的角色描述与音色按字符放宽：
// 英文提示词写的是 500 词，折算约 3000 字符，用中文的 500 字去卡必然判不合格。
func TestAssetTextLimitEnglishRelaxed(t *testing.T) {
	desc := strings.Repeat("a", 1200)
	voice := strings.Repeat("b", 1200)
	if _, err := DecodeOutputLang("breakdown_format", assetJSON("character", desc, voice), LanguageEN); err != nil {
		t.Fatalf("英文 1200 字符应当通过，得到 %v", err)
	}
	over := strings.Repeat("a", 3001)
	if _, err := DecodeOutputLang("breakdown_format", assetJSON("character", over, ""), LanguageEN); err == nil {
		t.Fatal("英文超过 3000 字符应当判不合格")
	}
	// 放宽的只是长度：场景 / 道具仍然不能带音色
	if _, err := DecodeOutputLang("breakdown_format", assetJSON("scene", desc, voice), LanguageEN); err == nil {
		t.Fatal("场景带音色仍应判不合格")
	}
}
