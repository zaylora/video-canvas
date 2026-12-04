package script

import (
	"strings"
	"unicode"
	"unicode/utf8"
)

// 行内小工具：规整、引号、说话人姓名与括号拆分。都是纯函数，不碰 parser 状态。

// normalize 去掉空白、Markdown 标题井号和整行加粗。
func normalize(raw string) string {
	s := strings.TrimSpace(raw)
	s = reHeadWrap.ReplaceAllString(s, "")
	if m := reBoldWrap.FindStringSubmatch(s); m != nil {
		s = m[1]
	}
	return strings.TrimSpace(s)
}

// isOpeningCue 识别场次标题前也可以独立出现的剧本元素。
func isOpeningCue(line string) bool {
	return reAction.MatchString(line) || reScreen.MatchString(line) || reShot.MatchString(line) ||
		reSubtitle.MatchString(line) || reTransit.MatchString(line) ||
		line == "【闪回】" || reFlashIn.MatchString(line)
}

func splitList(s string) []string {
	var out []string
	for _, v := range reListSplit.Split(s, -1) {
		if v = strings.Trim(v, "。.．；;：:！!？?"); v != "" {
			out = append(out, v)
		}
	}
	return out
}

// notSpeaker 判断「名字：」里的名字其实是字段名或镜头说明。
func notSpeaker(name string) bool {
	if reservedLabels[name] || reShotLabel.MatchString(name) {
		return true
	}
	return reservedLabelsEN[strings.ToLower(strings.TrimSpace(name))]
}

// splitNameExt 把「林牧OS」「林牧VO」这类紧贴名字的画外音标记拆出来；后缀前面必须是非字母（如汉字），免得拆坏英文名。
func splitNameExt(name string) (string, string) {
	if len(name) <= 2 {
		return name, ""
	}
	rest, tail := name[:len(name)-2], name[len(name)-2:]
	for _, ext := range []string{ExtOS, ExtVO} {
		if !strings.EqualFold(tail, ext) {
			continue
		}
		if r, _ := utf8.DecodeLastRuneInString(rest); r >= utf8.RuneSelf || !unicode.IsLetter(r) {
			return rest, ext
		}
	}
	return name, ""
}

// splitTags 把括号里的内容拆成画外音标记（OS/VO）、语言标记和语气文字。
// 「（英文，压低声音）」里的语言说法不算语气，改记到语言上：英文剧里偶尔一句中文就靠它。
func splitTags(s string) (ext, lang, paren string) {
	var rest []string
	for _, t := range reTagSplit.Split(s, -1) {
		t = strings.TrimSpace(t)
		if code := languageTag(t); code != "" {
			lang = code
			continue
		}
		switch strings.ToUpper(t) {
		case "":
		case ExtOS, ExtVO:
			ext = strings.ToUpper(t)
		case "画外音", "旁白":
			ext = ExtVO
		case "内心独白", "心声", "内心":
			ext = ExtOS
		default:
			rest = append(rest, t)
		}
	}
	return ext, lang, strings.Join(rest, "，")
}
