package script

import (
	"fmt"
	"regexp"
	"strings"
	"unicode"
)

// LangEN 是英文（出海）剧本方言的语言代码；空串和 "zh" 都走现有中文格式。
const LangEN = "en"

// Meta 是一集剧本的文头与文末信息，只有英文方言渲染它；中文格式不写、不读。
type Meta struct {
	Title      string   `json:"title,omitempty"`
	Keywords   []string `json:"keywords,omitempty"`
	HookType   string   `json:"hook_type,omitempty"`
	Previously string   `json:"previously,omitempty"`
	Hook       string   `json:"hook,omitempty"`
	Next       string   `json:"next,omitempty"`
}

// Empty 判断文头里没有任何内容。
func (m Meta) Empty() bool {
	return m.Title == "" && len(m.Keywords) == 0 && m.HookType == "" &&
		m.Previously == "" && m.Hook == "" && m.Next == ""
}

// Opts 是解析和渲染的方言与文头信息。Language 为空等于中文，行为与老函数完全一致。
type Opts struct {
	Language string
	Meta     Meta
}

func (o Opts) english() bool { return o.Language == LangEN }

var (
	// reEpisodeEN 是「# Episode 3: The Door」去掉 Markdown 井号后的形式。
	reEpisodeEN = regexp.MustCompile(`(?i)^episode\s+\d+\s*(?:[:：]\s*(.*))?$`)
	// reSceneEN 是「## Scene 1」；后面紧跟的加粗场景标题负责补内外景、地点和时间。
	reSceneEN = regexp.MustCompile(`(?i)^scene\s+(\d+)\s*(?:[:：]\s*(.*))?$`)
	// reHeadingEN 比中文侧宽松：放过 INT./EXT.、I/E.，时间词也从 DAY/NIGHT 扩到常见几种。
	reHeadingEN = regexp.MustCompile(`(?i)^(INT\.\s*/\s*EXT\.?|I/E\.?|INT\.?|EXT\.?)\s*(.+?)\s*[-–—]\s*` +
		`(DAY|NIGHT|DAWN|DUSK|MORNING|AFTERNOON|EVENING|CONTINUOUS|LATER|MOMENTS LATER|SAME TIME)$`)
	// reCastEN 是「**Characters: A, B**」去掉整行加粗后的形式。
	reCastEN = regexp.MustCompile(`(?i)^characters?\s*[:：]\s*(.+)$`)
	// rePropsEN 是「Props: A, B」。
	rePropsEN = regexp.MustCompile(`(?i)^props?\s*[:：]\s*(.+)$`)
	// reDialogueEN 是「**MARY JANE** (low): "I'm not going."」，说话人加粗，语气在括号里。
	reDialogueEN = regexp.MustCompile(`^\*\*(.+?)\*\*\s*(?:\(([^)]*)\))?\s*[:：]\s*(.*)$`)
	// reSuperEN 是画面内文字（字卡），合成时叠加，不进分镜画面生成。
	reSuperEN = regexp.MustCompile(`(?i)^(?:SUPER|TITLE CARD)\s*[:：]\s*(.+)$`)
	// reShotEN 是镜头行「WIDE SHOT - 描写」。只认行首的固定镜头术语，避免把「MARY: …」当成镜头。
	reShotEN = regexp.MustCompile(`(?i)^(WIDE SHOT|MEDIUM SHOT|CLOSE[- ]?UP|EXTREME CLOSE[- ]?UP|` +
		`FULL SHOT|LONG SHOT|ESTABLISHING SHOT|OVER[- ]THE[- ]SHOULDER|POV SHOT|AERIAL SHOT|INSERT|MONTAGE)\s*[-–—:]\s*(.+)$`)
	// reMusicEN 是音乐提示行「♪ Music cue: …」，原样留成动作，给分镜的配乐参考。
	reMusicEN = regexp.MustCompile(`(?i)^(?:♪|♫|MUSIC CUE|MUSIC)\s*[:：]?\s*(.+)$`)
)

// metaKeys 是文头/文末里认得的字段名，统一成小写比较。
var metaKeys = map[string]bool{
	"key words": true, "keywords": true, "hook type": true, "previously": true,
	"end hook": true, "hook": true, "next": true, "next episode": true,
}

// reservedLabelsEN 是英文剧本里「字段名：内容」的字段名，它们不是说话人。
var reservedLabelsEN = map[string]bool{
	"characters": true, "character": true, "key words": true, "keywords": true,
	"hook type": true, "previously": true, "end hook": true, "next": true,
	"music cue": true, "super": true, "title card": true, "insert": true,
	"cut to": true, "fade in": true, "fade out": true, "the end": true,
}

func isEN(lang string) bool { return lang == LangEN }

// parseHeadingEN 识别英文场景标题，返回内外景、时间（原样保留英文词）和地点。
func parseHeadingEN(s string) (heading, bool) {
	m := reHeadingEN.FindStringSubmatch(s)
	if m == nil {
		return heading{}, false
	}
	h := heading{intExt: Interior, tm: strings.ToUpper(strings.TrimSpace(m[3]))}
	if tag := strings.ToUpper(strings.ReplaceAll(m[1], " ", "")); strings.HasPrefix(tag, "EXT") {
		h.intExt = Exterior
	} else if strings.HasPrefix(tag, "INT./EXT") || strings.HasPrefix(tag, "I/E") || strings.HasPrefix(tag, "INT/EXT") {
		h.intExt = InteriorExterior
	}
	h.loc = strings.TrimSpace(m[2])
	return h, true
}

// parseMetaLine 把「End Hook: …」拆成字段名和内容；字段名前的 emoji 和符号会被去掉。
func parseMetaLine(s string) (key, val string, ok bool) {
	i := strings.IndexAny(s, ":：")
	if i <= 0 {
		return "", "", false
	}
	key = strings.TrimSpace(strings.TrimLeftFunc(s[:i], func(r rune) bool { return !unicode.IsLetter(r) }))
	key = strings.ToLower(strings.TrimSpace(key))
	if !metaKeys[key] {
		return "", "", false
	}
	return key, strings.TrimSpace(s[i+1:]), true
}

// applyMeta 把一行文头/文末写进 meta；关键词按逗号或、拆开。
func (m *Meta) applyMeta(key, val string) {
	switch key {
	case "key words", "keywords":
		m.Keywords = splitList(val)
	case "hook type":
		m.HookType = val
	case "previously":
		m.Previously = val
	case "end hook", "hook":
		m.Hook = val
	case "next", "next episode":
		m.Next = val
	}
}

// trimQuotes 去掉台词两侧的引号，英文剧本的台词是带引号的。
func trimQuotes(s string) string {
	s = strings.TrimSpace(s)
	if len(s) >= 2 {
		if (s[0] == '"' && s[len(s)-1] == '"') || (strings.HasPrefix(s, "“") && strings.HasSuffix(s, "”")) {
			return strings.TrimSpace(s[1 : len(s)-1])
		}
	}
	return s
}

var intExtEN = map[string]string{
	Interior: "INT.", Exterior: "EXT.", InteriorExterior: "INT./EXT.",
}

// timeEN 把内部时间词换成英文；已经是的英文原样大写。
func timeEN(tm string) string {
	switch tm {
	case "日", "白天":
		return "DAY"
	case "夜", "夜晚", "深夜":
		return "NIGHT"
	case "晨", "清晨", "早晨", "早上":
		return "MORNING"
	case "黄昏", "傍晚":
		return "DUSK"
	case "上午":
		return "MORNING"
	case "中午", "午后", "下午":
		return "AFTERNOON"
	case "凌晨", "黎明":
		return "DAWN"
	}
	return strings.ToUpper(strings.TrimSpace(tm))
}

// renderEN 按出海格式渲染：文头、每场一个 --- 分隔的场景块、文末钩子与预告。
func renderEN(scenes []Scene, episodeNo int, names Names, meta Meta) string {
	var out []string
	head := fmt.Sprintf("# Episode %d", episodeNo)
	if meta.Title != "" {
		head += ": " + meta.Title
	}
	out = append(out, head)
	if len(meta.Keywords) > 0 {
		out = append(out, "> Key Words: "+strings.Join(meta.Keywords, ", "))
	}
	if meta.HookType != "" {
		out = append(out, "> Hook Type: "+meta.HookType)
	}
	if meta.Previously != "" {
		out = append(out, "> Previously: "+meta.Previously)
	}
	for i, sc := range scenes {
		out = append(out, "---", fmt.Sprintf("## Scene %d", i+1))
		if line := sceneHeadingEN(sc, names); line != "" {
			out = append(out, line)
		}
		if cast := castLineEN(sc, names); cast != "" {
			out = append(out, cast)
		}
		if len(sc.Props) > 0 {
			out = append(out, "Props: "+strings.Join(sc.Props, ", "))
		}
		out = append(out, renderElementsEN(sc.Elements, names)...)
	}
	if meta.Hook != "" || meta.Next != "" {
		out = append(out, "---")
		if meta.Hook != "" {
			out = append(out, "> 🎣 End Hook: "+meta.Hook)
		}
		if meta.Next != "" {
			out = append(out, "> 📺 Next: "+meta.Next)
		}
	}
	return strings.Join(out, "\n")
}

func sceneHeadingEN(sc Scene, names Names) string {
	parts := []string{}
	if v := intExtEN[sc.IntExt]; v != "" {
		parts = append(parts, v)
	}
	if name := names.LocationName(sc.LocationID); sc.LocationID != 0 && name != "" {
		parts = append(parts, name)
	}
	line := strings.Join(parts, " ")
	if tm := timeEN(sc.TimeLabel); tm != "" {
		if line != "" {
			line += " - "
		}
		line += tm
	}
	if line == "" {
		return ""
	}
	return "**" + line + "**"
}

func castLineEN(sc Scene, names Names) string {
	list := castNames(sc, names)
	if len(list) == 0 {
		return ""
	}
	return "**Characters: " + strings.Join(list, ", ") + "**"
}

// castNames 返回本场的说话人（按首次出现）加不说话的出场人物。
func castNames(sc Scene, names Names) []string {
	var ids []uint64
	seen := map[uint64]bool{}
	for _, e := range sc.Elements {
		if e.Type == Character && e.CharacterID != 0 && !seen[e.CharacterID] {
			seen[e.CharacterID] = true
			ids = append(ids, e.CharacterID)
		}
	}
	for _, id := range sc.ExtraCharacterIDs {
		if !seen[id] {
			seen[id] = true
			ids = append(ids, id)
		}
	}
	var list []string
	for _, id := range ids {
		if name := names.CharacterName(id); name != "" {
			list = append(list, name)
		}
	}
	return list
}

func renderElementsEN(els []Element, names Names) []string {
	var out []string
	var who Element
	var paren []string
	for _, e := range els {
		switch e.Type {
		case Character:
			who, paren = e, nil
		case Parenthetical:
			if e.Text != "" {
				paren = append(paren, e.Text)
			}
		case Dialogue:
			if e.Text != "" {
				out = append(out, dialogueLineEN(who, paren, e.Text, names))
			}
			paren = nil
		default:
			if line := plainLineEN(e); line != "" {
				out = append(out, line)
			}
		}
	}
	return out
}

func dialogueLineEN(who Element, paren []string, text string, names Names) string {
	name := names.CharacterName(who.CharacterID)
	if name == "" {
		name = "UNKNOWN"
	}
	tags := paren
	if who.Language != "" {
		tags = append([]string{languageLabelEN(who.Language)}, tags...)
	}
	if who.Extension != "" {
		tags = append([]string{extensionEN(who.Extension)}, tags...)
	}
	line := "**" + name + "**"
	if len(tags) > 0 {
		line += " (" + strings.Join(tags, ", ") + ")"
	}
	return line + `: "` + strings.Trim(text, `"“”`) + `"`
}

func extensionEN(ext string) string {
	switch strings.ToUpper(ext) {
	case ExtOS:
		return "O.S."
	case ExtVO:
		return "V.O."
	}
	return ext
}

// plainLineEN 渲染不涉及人物的元素；动作行原样输出（镜头行自带 WIDE SHOT 这类前缀）。
func plainLineEN(e Element) string {
	switch e.Type {
	case Action:
		return e.Text
	case Subtitle:
		if e.Text != "" {
			return `SUPER: "` + strings.Trim(e.Text, `"“”`) + `"`
		}
	case Shot:
		if e.Text != "" {
			return "INSERT - " + e.Text
		}
	case FlashbackStart:
		return "[FLASHBACK]"
	case FlashbackEnd:
		return "[END FLASHBACK]"
	case Transition:
		return e.Text
	}
	return ""
}
