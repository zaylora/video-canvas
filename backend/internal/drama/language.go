package drama

import "unicode"

// 原文语言取值。当前只支持中文与英文，判断不了时返回 unknown，由用户手选。
const (
	LanguageZH      = "zh"
	LanguageEN      = "en"
	LanguageUnknown = "unknown"
)

// PromptLanguages 是提示词与成片语言的全部取值，顺序即界面顺序。
// 新增语种时改这里，目录、预设分组和前端 tab 都跟着走。
var PromptLanguages = []string{LanguageZH, LanguageEN}

// NormalizeLanguage 把任意语言值规整成提示词体系认的两种：只认 en，其余一律中文。
func NormalizeLanguage(lang string) string {
	if lang == LanguageEN {
		return LanguageEN
	}
	return LanguageZH
}

// DetectLanguage 按字符占比判断原文语言。
//
// 规则：假名占非空白字母 2% 以上直接判 unknown（日文常被汉字掩盖，不能当中文处理）；
// 汉字占 15% 以上判中文；拉丁字母占 85% 以上判英文；其余（俄文、阿拉伯文等）判 unknown。
// 只统计字母，数字与标点不参与，避免表格与代码块影响结果。
func DetectLanguage(text string) string {
	var han, latin, kana, other int
	for _, r := range text {
		switch {
		case unicode.In(r, unicode.Han):
			han++
		case unicode.In(r, unicode.Hiragana, unicode.Katakana):
			kana++
		case unicode.In(r, unicode.Latin):
			latin++
		case unicode.IsLetter(r):
			other++
		}
	}
	total := han + latin + kana + other
	if total == 0 {
		return LanguageUnknown
	}
	if kana*50 >= total {
		return LanguageUnknown
	}
	if han*100 >= total*15 {
		return LanguageZH
	}
	if latin*100 >= total*85 {
		return LanguageEN
	}
	return LanguageUnknown
}
