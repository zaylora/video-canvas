package script

import (
	"fmt"
	"regexp"
	"strings"
)

var (
	reEpisode  = regexp.MustCompile(`^第\s*[\d一二三四五六七八九十百]+\s*集`)
	reHeading  = regexp.MustCompile(`^\d+\s*[-–]\s*\d+\s*(?:(.+?)\s*)?[·•]\s*(.+)$`)
	reHeadBare = regexp.MustCompile(`^\d+\s*[-–]\s*\d+$`)
	// reHeadNo 是空格分隔标题「2-1 地点 日 外」的编号前缀
	reHeadNo   = regexp.MustCompile(`^\d+\s*[-–]\s*\d+\s+(.+)$`)
	reHeadEN   = regexp.MustCompile(`(?i)^(INT|EXT)\.\s*(.+?)\s*[-–]\s*(DAY|NIGHT)$`)
	reCast     = regexp.MustCompile(`^人物[:：]\s*(.+)$`)
	reProps    = regexp.MustCompile(`^道具[:：]\s*(.+)$`)
	reSubtitle = regexp.MustCompile(`^【字幕[:：](.+)】$`)
	reShot     = regexp.MustCompile(`^【空镜】(.*)$`)
	reNote     = regexp.MustCompile(`^【备注[:：](.+)】$`)
	reAction   = regexp.MustCompile(`^△\s*(.+)$`)
	reTransit  = regexp.MustCompile(`^(?:切至|切回|淡入|淡出|叠化|黑场)`)
	// 说话人姓名最多 32 字：英文名允许空格与撇号（Mary Jane / O'Brien），中文名的引号与间隔号照旧；
	// 不含数字，避免把「Chapter 1: ...」这类标题行当成台词。
	reDialogue = regexp.MustCompile(`^([\p{Han}A-Za-z·“”"「」][\p{Han}A-Za-z\s'’·“”"「」.-]{0,31})\s*(?:[（(]([^）)]*)[）)])?\s*[:：]\s*(.+)$`)
	// reSpeaker 是单独一行的说话人「人物（语气）：」，台词在下一行
	reSpeaker = regexp.MustCompile(`^([\p{Han}A-Za-z·“”"「」][\p{Han}A-Za-z\s'’·“”"「」.-]{0,31})\s*(?:[（(]([^）)]*)[）)])?\s*[:：]$`)
	// reHeadNum 是「第一场：地点 · 时间 · 内外（备注）」「场景3：…」这类编号场次标题
	reHeadNum   = regexp.MustCompile(`^(?:第\s*[\d一二三四五六七八九十百零]+\s*场|场景\s*[\d一二三四五六七八九十百零]+)(?:\s*[:：、.．]\s*|\s+|$)(.*)$`)
	reHeadNote  = regexp.MustCompile(`\s*[（(]([^）)]*)[）)]\s*$`)
	reHeadSplit = regexp.MustCompile(`[·•｜|\s]+`)
	reLeadParen = regexp.MustCompile(`^[（(]([^）)]*)[）)]\s*(.*)$`)
	reScreen    = regexp.MustCompile(`^【(?:画面|镜头|镜头语言|镜头转换)】\s*(.*)$`)
	reFlashIn   = regexp.MustCompile(`^【闪回[^】]+】`)
	reFlashOut  = regexp.MustCompile(`^【(?:回到现实|闪回结束)[^】]*】`)
	// reShotLabel 是「动作特写：」「全景：」这类镜头说明，不是说话人
	reShotLabel = regexp.MustCompile(`(?:特写|镜头|画面|全景|中景|近景|远景|空镜|蒙太奇|转场)$`)
	reHeadWrap  = regexp.MustCompile(`^#{1,6}\s+`)
	reBoldWrap  = regexp.MustCompile(`^\*\*(.+)\*\*$`)
	reListSplit = regexp.MustCompile(`[、，,\s]+`)
	reTimeSplit = regexp.MustCompile(`[/／\s]+`)
	reTagSplit  = regexp.MustCompile(`[，,]`)
	rePropSplit = regexp.MustCompile(`[、，,]+`)
)

// reservedLabels 是剧本里常见的「字段名：内容」的字段名，它们不是说话人。
var reservedLabels = map[string]bool{
	"剧名": true, "片名": true, "标题": true, "题材": true, "类型": true, "风格": true, "画风": true,
	"时代背景": true, "背景": true, "核心视觉基调": true, "视觉基调": true, "主题": true, "简介": true, "梗概": true,
	"大纲": true, "概述": true, "总述": true, "主要人物": true, "人物": true, "人物设定": true, "人物小传": true,
	"角色": true, "场景": true, "地点": true, "时间": true, "道具": true, "画面": true,
	"备注": true, "说明": true, "注": true, "提示": true, "要求": true,
	"对标剧": true, "对标": true, "核心梗": true, "一句话故事": true, "一句话梗概": true, "故事梗概": true,
	"卖点": true, "看点": true, "亮点": true, "集数": true, "时长": true,
}

// parser 逐行读文本，把每行归到当前场次。
type parser struct {
	r     Resolver
	res   ParseResult
	lang  string
	head  *Meta // 英文方言的文头/文末，中文为 nil
	fill  bool  // 刚读完「## Scene N」，下一行场景标题填进这场而不是新开一场
	cur   *Scene
	extra []string // 当前场「人物：」行里的名字，场次结束时再去掉说话人
	// preamble 为 true 表示还在文头：文本里有场次标题，而现在还没读到第一个。
	// 文头通常是剧名、时代背景、人物介绍这类「字段名：内容」，不是台词，不能当说话人。
	preamble bool
	// pending 是单独一行的说话人，等下一行文字作为台词；speaking 表示上一句台词还可以续行
	pending  *pendingSpeaker
	speaking bool
}

// pendingSpeaker 是读到「人物：」单独一行后挂起的说话人，raw 用于没等到台词时原样存为动作。
type pendingSpeaker struct {
	raw   string
	name  string
	ext   string
	lang  string
	paren string
}

// Parse 把内置格式（也容忍常见变体）的文本解析成场次和元素。
// 认不出的行当作动作保存并给出警告，原文不丢；第一个场次标题之前的内容放进一个无地点的场次。
func Parse(text string, r Resolver) ParseResult {
	return ParseLang(text, r, Opts{})
}

// ParseLang 按方言解析：中文与 Parse 完全一致，英文另认 Episode/Scene 标记、加粗场景标题、
// Characters 行、镜头行和加粗说话人，并把文头写进 ParseResult.Meta。
func ParseLang(text string, r Resolver, opts Opts) ParseResult {
	lines := strings.Split(strings.ReplaceAll(text, "\r\n", "\n"), "\n")
	p := &parser{r: r, lang: opts.Language, preamble: hasHeading(lines, opts.Language)}
	if opts.english() {
		p.head = &Meta{}
	}
	for i, raw := range lines {
		p.line(i+1, normalize(raw))
	}
	p.flushPending()
	p.closeScene()
	if p.head != nil && !p.head.Empty() {
		p.res.Meta = p.head
	}
	return p.res
}

// enBlock 处理英文方言特有的结构行：分隔线、文头/文末、Episode/Scene 标记，
// 以及「## Scene N」下一行补进来的场景标题。
func (p *parser) enBlock(s string) bool {
	if !isEN(p.lang) {
		return false
	}
	switch s {
	case "---", "***", "___", "- - -":
		return true
	}
	if strings.HasPrefix(s, ">") {
		if key, val, ok := parseMetaLine(strings.TrimSpace(strings.TrimPrefix(s, ">"))); ok {
			p.head.applyMeta(key, val)
		}
		return true
	}
	if m := reEpisodeEN.FindStringSubmatch(s); m != nil {
		if title := strings.TrimSpace(m[1]); title != "" && p.head.Title == "" {
			p.head.Title = title
		}
		return true
	}
	if m := reSceneEN.FindStringSubmatch(s); m != nil {
		p.flushPending()
		p.preamble = false
		p.openScene(heading{})
		if title := strings.TrimSpace(m[2]); title != "" {
			p.cur.Title = title
		}
		p.fill = true
		return true
	}
	if p.fill {
		if h, ok := parseHeadingEN(s); ok {
			p.applyHeading(h)
			return true
		}
	}
	return false
}

// applyHeading 把场景标题补进当前场：英文的「## Scene N」先开一场，内外景、地点、时间在下一行。
func (p *parser) applyHeading(h heading) {
	p.fill = false
	p.cur.IntExt, p.cur.TimeLabel = h.intExt, h.tm
	if h.title != "" {
		p.cur.Title = h.title
	}
	if h.loc != "" {
		p.cur.LocationID = p.r.Location(h.loc)
	}
}

func (p *parser) line(no int, s string) {
	if s == "" {
		p.speaking = false // 空行结束续行，但挂起的说话人继续等台词
		return
	}
	if p.enBlock(s) {
		return
	}
	if reEpisode.MatchString(s) {
		return
	}
	if h, ok := headingLang(s, p.lang); ok {
		p.flushPending()
		p.preamble = false
		p.openScene(h)
		return
	}
	p.ensureScene(no)
	if !p.preamble && p.continueSpeech(s) {
		return
	}
	p.flushPending()
	p.speaking = false
	// 文头里只认方括号标注和 △ 动作，其余原样作为动作保存，不识别台词；
	// 文头已经在 ensureScene 里提示过一次，这里不再逐行警告
	if p.meta(s) || p.marker(s) || (!p.preamble && (p.speech(no, s) || p.speaker(s))) {
		return
	}
	p.add(Element{Type: Action, Text: s})
	if !p.preamble {
		p.warn(no, "未识别的行已作为动作保存")
	}
}

func (p *parser) openScene(h heading) {
	p.closeScene()
	sc := Scene{IntExt: h.intExt, TimeLabel: h.tm, Title: h.title, Emotions: []string{}, Props: []string{}}
	if h.loc != "" {
		sc.LocationID = p.r.Location(h.loc)
	}
	p.cur = &sc
}

// ensureScene 在没有场次标题时补一个无地点的场次并提示。
func (p *parser) ensureScene(no int) {
	if p.cur != nil {
		return
	}
	p.openScene(heading{})
	p.warn(no, "场次标题之前的内容已放进一个没有地点的场次")
}

func (p *parser) closeScene() {
	if p.cur == nil {
		return
	}
	speakers := map[uint64]bool{}
	for _, e := range p.cur.Elements {
		if e.Type == Character {
			speakers[e.CharacterID] = true
		}
	}
	seen := map[uint64]bool{}
	for _, name := range p.extra {
		id := p.r.Character(name)
		if id == 0 || speakers[id] || seen[id] {
			continue
		}
		seen[id] = true
		p.cur.ExtraCharacterIDs = append(p.cur.ExtraCharacterIDs, id)
	}
	p.res.Scenes = append(p.res.Scenes, *p.cur)
	p.cur, p.extra = nil, nil
}

// meta 处理「人物：」「道具：」行；英文方言认「Characters: …」「Props: …」。
func (p *parser) meta(s string) bool {
	if isEN(p.lang) {
		if m := reCastEN.FindStringSubmatch(s); m != nil {
			p.extra = append(p.extra, splitList(m[1])...)
			return true
		}
		if m := rePropsEN.FindStringSubmatch(s); m != nil {
			p.cur.Props = append(p.cur.Props, splitList(m[1])...)
			return true
		}
	}
	if m := reCast.FindStringSubmatch(s); m != nil {
		p.extra = append(p.extra, splitList(m[1])...)
		return true
	}
	if m := reProps.FindStringSubmatch(s); m != nil {
		for _, name := range rePropSplit.Split(m[1], -1) {
			if name = strings.TrimSpace(name); name != "" {
				p.cur.Props = append(p.cur.Props, name)
			}
		}
		return true
	}
	return false
}

// marker 处理方括号标注、△ 动作和转场。
// 「【闪回 / 幻想画面：…】」「【回到现实：…】」这类带说明的闪回标注拆成闪回标记加一行动作，说明不丢。
func (p *parser) marker(s string) bool {
	if isEN(p.lang) {
		switch {
		case s == "[FLASHBACK]":
			p.add(Element{Type: FlashbackStart})
			return true
		case s == "[END FLASHBACK]":
			p.add(Element{Type: FlashbackEnd})
			return true
		case reSuperEN.MatchString(s):
			p.add(Element{Type: Subtitle, Text: trimQuotes(reSuperEN.FindStringSubmatch(s)[1])})
			return true
		case reShotEN.MatchString(s):
			// 镜头行原样留成动作：分镜要看的正是 WIDE SHOT / CLOSE-UP 这些机位词
			p.add(Element{Type: Action, Text: s})
			return true
		case reMusicEN.MatchString(s):
			p.add(Element{Type: Action, Text: s})
			return true
		}
	}
	switch {
	case s == "【闪回】":
		p.add(Element{Type: FlashbackStart})
	case s == "【闪回结束】":
		p.add(Element{Type: FlashbackEnd})
	case reFlashOut.MatchString(s):
		p.add(Element{Type: FlashbackEnd})
		p.add(Element{Type: Action, Text: s})
	case reFlashIn.MatchString(s):
		p.add(Element{Type: FlashbackStart})
		p.add(Element{Type: Action, Text: s})
	case reScreen.MatchString(s):
		// 【画面】【镜头语言】只是段落标签，后面跟着文字时文字是动作
		if rest := strings.TrimSpace(reScreen.FindStringSubmatch(s)[1]); rest != "" {
			p.add(Element{Type: Action, Text: rest})
		}
	case reSubtitle.MatchString(s):
		p.add(Element{Type: Subtitle, Text: strings.TrimSpace(reSubtitle.FindStringSubmatch(s)[1])})
	case reShot.MatchString(s):
		p.add(Element{Type: Shot, Text: strings.TrimSpace(reShot.FindStringSubmatch(s)[1])})
	case reNote.MatchString(s):
		p.add(Element{Type: Note, Text: strings.TrimSpace(reNote.FindStringSubmatch(s)[1])})
	case reAction.MatchString(s):
		p.add(Element{Type: Action, Text: strings.TrimSpace(reAction.FindStringSubmatch(s)[1])})
	case reTransit.MatchString(s):
		p.add(Element{Type: Transition, Text: s})
	default:
		return false
	}
	return true
}

// speech 处理「人物（语气）：台词」，拆成角色行、括号行和对白行；人物解析不出来时放弃，交给动作兜底。
// 英文方言额外认加粗说话人「**MARY** (low): "…"」，台词两侧的引号去掉。
func (p *parser) speech(no int, s string) bool {
	if isEN(p.lang) {
		if m := reDialogueEN.FindStringSubmatch(s); m != nil {
			name := strings.TrimSpace(m[1])
			if notSpeaker(name) {
				return false
			}
			ext, lang, paren := splitTags(m[2])
			return p.speak(name, ext, lang, paren, trimQuotes(m[3]))
		}
	}
	m := reDialogue.FindStringSubmatch(s)
	if m == nil || notSpeaker(m[1]) {
		return false
	}
	name, suffix := splitNameExt(m[1])
	ext, lang, paren := splitTags(m[2])
	if ext == "" {
		ext = suffix
	}
	text := strings.TrimSpace(m[3])
	if isEN(p.lang) {
		text = trimQuotes(text)
	}
	return p.speak(name, ext, lang, paren, text)
}

// speak 写一组角色行 + 括号行 + 对白行；人物解析不出来或台词为空时不动，返回 false。
func (p *parser) speak(name, ext, lang, paren, text string) bool {
	id := p.r.Character(name)
	if id == 0 || text == "" {
		return false
	}
	p.add(Element{Type: Character, CharacterID: id, Extension: ext, Language: lang})
	if paren != "" {
		p.add(Element{Type: Parenthetical, Text: paren})
	}
	p.add(Element{Type: Dialogue, Text: text})
	return true
}

// speaker 处理单独一行的「人物（语气）：」，挂起等下一行台词；等到台词才登记人物，
// 免得「画面一：」这类后面跟着动作的段落标签变成人物。
func (p *parser) speaker(s string) bool {
	m := reSpeaker.FindStringSubmatch(s)
	if m == nil || notSpeaker(m[1]) {
		return false
	}
	name, suffix := splitNameExt(m[1])
	ext, lang, paren := splitTags(m[2])
	if ext == "" {
		ext = suffix
	}
	p.pending = &pendingSpeaker{raw: s, name: name, ext: ext, lang: lang, paren: paren}
	return true
}

// continueSpeech 把普通文字行接到挂起的说话人或上一句台词后面；遇到标题、标注、新的说话人等结构行时返回 false。
func (p *parser) continueSpeech(s string) bool {
	if p.pending == nil && !p.speaking {
		return false
	}
	if p.isStructural(s) {
		return false
	}
	if ps := p.pending; ps != nil {
		id := p.r.Character(ps.name)
		if id == 0 {
			p.flushPending() // 人物登记不了，说话人行原样存成动作，这一行按普通行处理
			return false
		}
		p.pending = nil
		p.add(Element{Type: Character, CharacterID: id, Extension: ps.ext, Language: ps.lang})
		if ps.paren != "" {
			p.add(Element{Type: Parenthetical, Text: ps.paren})
		}
		text := s
		if m := reLeadParen.FindStringSubmatch(s); m != nil && strings.TrimSpace(m[2]) != "" {
			p.add(Element{Type: Parenthetical, Text: strings.TrimSpace(m[1])})
			text = m[2]
		}
		p.add(Element{Type: Dialogue, Text: strings.TrimSpace(text)})
		p.speaking = true
		return true
	}
	last := &p.cur.Elements[len(p.cur.Elements)-1]
	last.Text += s
	return true
}

// isStructural 判断一行是不是结构行（标注、动作、转场、人物/道具行、台词或说话人），这些行不能当台词续行。
func (p *parser) isStructural(s string) bool {
	if isEN(p.lang) && p.enStructural(s) {
		return true
	}
	if strings.HasPrefix(s, "【") || reAction.MatchString(s) || reTransit.MatchString(s) ||
		reCast.MatchString(s) || reProps.MatchString(s) {
		return true
	}
	if m := reDialogue.FindStringSubmatch(s); m != nil && !notSpeaker(m[1]) {
		return true
	}
	m := reSpeaker.FindStringSubmatch(s)
	return m != nil && !notSpeaker(m[1])
}

// enStructural 是英文方言里的结构行：分隔线、文头、Episode/Scene 标记、镜头与字卡行、人物道具行、加粗说话人。
func (p *parser) enStructural(s string) bool {
	switch s {
	case "---", "***", "___", "[FLASHBACK]", "[END FLASHBACK]":
		return true
	}
	if strings.HasPrefix(s, ">") || reSceneEN.MatchString(s) || reEpisodeEN.MatchString(s) ||
		reShotEN.MatchString(s) || reSuperEN.MatchString(s) ||
		reCastEN.MatchString(s) || rePropsEN.MatchString(s) {
		return true
	}
	m := reDialogueEN.FindStringSubmatch(s)
	return m != nil && !notSpeaker(strings.TrimSpace(m[1]))
}

// flushPending 挂起的说话人没等到台词时，原样存成动作，原文不丢。
func (p *parser) flushPending() {
	if p.pending == nil {
		return
	}
	p.add(Element{Type: Action, Text: p.pending.raw})
	p.pending = nil
}

func (p *parser) add(e Element) { p.cur.Elements = append(p.cur.Elements, e) }

func (p *parser) warn(line int, msg string) {
	p.res.Warnings = append(p.res.Warnings, Warning{Line: line, Message: fmt.Sprintf("第 %d 行：%s", line, msg)})
}
