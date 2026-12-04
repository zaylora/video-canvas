package script

import "strings"

// 场次标题的识别与拆解：中文「1-1 日/内 · 林家客厅」、英文 slugline、整篇扫描（hasHeading / BodyStart）。
// 单独成文件是因为它只依赖正则与纯函数，放进 parse.go 会把逐行归位的逻辑淹没。

// hasHeading 判断文本里有没有场次标题。没有标题的文本是粘贴来的片段（几行对白），不存在文头。
func hasHeading(lines []string, lang string) bool {
	for _, raw := range lines {
		s := normalize(raw)
		if _, ok := headingLang(s, lang); ok {
			return true
		}
	}
	return false
}

// headingLang 按方言识别场次标题；英文额外认 INT./EXT. 与更多时间词。
func headingLang(s, lang string) (heading, bool) {
	if isEN(lang) {
		if h, ok := parseHeadingEN(s); ok {
			return h, true
		}
	}
	return parseHeading(s)
}

// BodyStart 返回导入时首个明确的剧本结构所在的字节位置，找不到时返回 len(text)。
// 「名称：内容」既可能是对白也可能是文头字段，不能单独用来确定边界。
func BodyStart(text string) int {
	offset := 0
	for rest := text; rest != ""; {
		raw, next, _ := strings.Cut(rest, "\n")
		line := normalize(raw)
		if _, ok := parseHeading(line); ok || reEpisode.MatchString(line) || isOpeningCue(line) {
			return offset
		}
		offset += len(rest) - len(next)
		rest = next
	}
	return len(text)
}

// heading 是场次标题里读出的信息。
type heading struct {
	intExt, tm, loc, title string
}

// parseHeading 识别场次标题，返回内外景、时间、地点名和标题括号里的短标题。
func parseHeading(s string) (heading, bool) {
	var h heading
	if m := reHeadEN.FindStringSubmatch(s); m != nil {
		h.intExt = Interior
		if strings.EqualFold(m[1], "EXT") {
			h.intExt = Exterior
		}
		h.tm = "日"
		if strings.EqualFold(m[3], "NIGHT") {
			h.tm = "夜"
		}
		h.loc = strings.TrimSpace(m[2])
		return h, true
	}
	if m := reHeading.FindStringSubmatch(s); m != nil {
		for _, tok := range reTimeSplit.Split(strings.TrimSpace(m[1]), -1) {
			if !h.setIntExt(tok) && tok != "" {
				h.tm = tok
			}
		}
		h.loc = strings.TrimSpace(m[2])
		return h, true
	}
	if m := reHeadNum.FindStringSubmatch(s); m != nil {
		return parseNumberedHeading(m[1]), true
	}
	if reHeadBare.MatchString(s) {
		return h, true
	}
	return parseSpacedHeading(s)
}

// parseSpacedHeading 识别空格分隔的「2-1 大唐 立政殿 日/黄昏 内」和省掉编号的「小兕子寝宫 日 内」：
// 从行尾往前取时间、内外景，剩下的段落拼成地点。没有编号时时间和内外景都要有，免得把普通文字当成标题。
func parseSpacedHeading(s string) (heading, bool) {
	var h heading
	body, numbered := s, false
	if m := reHeadNo.FindStringSubmatch(s); m != nil {
		body, numbered = m[1], true
	}
	if strings.ContainsAny(body, "：:，,。！!？?△【】“”\"（）()") {
		return h, false
	}
	toks := strings.Fields(body)
	n := len(toks)
	for n > 1 && (h.tm == "" || h.intExt == "") && h.setSpacedSegment(toks[n-1]) {
		n--
	}
	if n == len(toks) || (!numbered && (h.tm == "" || h.intExt == "")) {
		return heading{}, false
	}
	h.loc = strings.Join(toks[:n], "·")
	return h, true
}

// setSpacedSegment 记下一段时间或内外景；「日/黄昏」这类全是时间词的段落整段作为时间。已经取过的项不重复取。
func (h *heading) setSpacedSegment(seg string) bool {
	all := true
	for _, tok := range reTimeSplit.Split(seg, -1) {
		all = all && timeWords[tok]
	}
	if all {
		if h.tm != "" {
			return false
		}
		h.tm = seg
		return true
	}
	if h.intExt != "" {
		return false
	}
	return h.setSegment(seg)
}

// parseNumberedHeading 拆「海边沙地 · 夜 · 外（意象镜头）」：能认出的时间、内外景取出，其余段落拼成地点，末尾括号作短标题。
func parseNumberedHeading(body string) heading {
	var h heading
	body = strings.TrimSpace(body)
	if m := reHeadNote.FindStringSubmatch(body); m != nil {
		h.title = strings.TrimSpace(m[1])
		body = strings.TrimSpace(body[:len(body)-len(m[0])])
	}
	var loc []string
	for _, seg := range reHeadSplit.Split(body, -1) {
		if seg == "" || h.setSegment(seg) {
			continue
		}
		loc = append(loc, seg)
	}
	h.loc = strings.Join(loc, "·")
	return h
}

// setSegment 把「夜」「内/外」「日/内」这类整段都是时间或内外景的段落记下；段落里有认不出的词时不动并返回 false。
func (h *heading) setSegment(seg string) bool {
	switch seg {
	case "内/外", "外/内", "内／外", "外／内":
		h.intExt = InteriorExterior
		return true
	}
	toks := reTimeSplit.Split(seg, -1)
	for _, tok := range toks {
		if !isIntExt(tok) && !timeWords[tok] {
			return false
		}
	}
	for _, tok := range toks {
		if !h.setIntExt(tok) {
			h.tm = tok
		}
	}
	return true
}

var timeWords = map[string]bool{
	"日": true, "夜": true, "晨": true, "晚": true, "白天": true, "夜晚": true, "清晨": true, "早晨": true, "早上": true,
	"上午": true, "中午": true, "午后": true, "下午": true, "傍晚": true, "黄昏": true, "深夜": true, "凌晨": true, "黎明": true,
}

func isIntExt(tok string) bool { return tok == "内" || tok == "外" || tok == "内外" }

func (h *heading) setIntExt(tok string) bool {
	switch tok {
	case "内":
		h.intExt = Interior
	case "外":
		h.intExt = Exterior
	case "内外":
		h.intExt = InteriorExterior
	default:
		return false
	}
	return true
}
