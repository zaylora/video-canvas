package script

import "strings"

// langWords 是中文剧本里认得的语言说法，对应到语言代码。
// 英文剧里偶尔说一句中文（"他用中文说"）、中文剧里偶尔说一句英文，都靠这组标记区分。
var langWords = map[string]string{
	"中文": "zh", "汉语": "zh", "普通话": "zh", "国语": "zh",
	"英文": "en", "英语": "en",
	"日文": "ja", "日语": "ja",
	"韩文": "ko", "韩语": "ko",
	"西班牙语": "es", "西语": "es",
	"葡萄牙语": "pt", "葡语": "pt",
	"法语": "fr", "德语": "de", "俄语": "ru", "阿拉伯语": "ar",
	"泰语": "th", "越南语": "vi", "意大利语": "it",
}

// langWordsEN 是英文剧本里的语言说法。
var langWordsEN = map[string]string{
	"chinese": "zh", "mandarin": "zh", "cantonese": "zh",
	"english": "en", "japanese": "ja", "korean": "ko",
	"spanish": "es", "portuguese": "pt", "french": "fr", "german": "de",
	"russian": "ru", "arabic": "ar", "thai": "th", "vietnamese": "vi", "italian": "it",
}

// langLabelZH 是渲染回中文剧本时用的说法。
var langLabelZH = map[string]string{
	"zh": "中文", "en": "英文", "ja": "日文", "ko": "韩文", "es": "西班牙语", "pt": "葡萄牙语",
	"fr": "法语", "de": "德语", "ru": "俄语", "ar": "阿拉伯语", "th": "泰语", "vi": "越南语", "it": "意大利语",
}

// langLabelEN 是渲染回英文剧本时用的说法。
var langLabelEN = map[string]string{
	"zh": "in Chinese", "en": "in English", "ja": "in Japanese", "ko": "in Korean",
	"es": "in Spanish", "pt": "in Portuguese", "fr": "in French", "de": "in German",
	"ru": "in Russian", "ar": "in Arabic", "th": "in Thai", "vi": "in Vietnamese", "it": "in Italian",
}

// languageTag 判断一个括号片段是不是语言标记，是则返回语言代码。
func languageTag(token string) string {
	t := strings.TrimSpace(token)
	if code, ok := langWords[t]; ok {
		return code
	}
	lower := strings.ToLower(strings.TrimPrefix(strings.ToLower(t), "in "))
	if code, ok := langWordsEN[lower]; ok {
		return code
	}
	return ""
}

// languageLabelZH 返回中文剧本里的语言说法，未知代码原样返回。
func languageLabelZH(code string) string { return labelOr(langLabelZH, code) }

// languageLabelEN 返回英文剧本里的语言说法，未知代码原样返回。
func languageLabelEN(code string) string { return labelOr(langLabelEN, code) }

func labelOr(labels map[string]string, code string) string {
	if label, ok := labels[code]; ok {
		return label
	}
	return strings.TrimSpace(code)
}
