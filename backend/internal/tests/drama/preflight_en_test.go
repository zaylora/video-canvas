package drama_test

import (
	"bytes"
	"testing"

	"video-canvas/internal/drama"
)

// englishTales 模仿童话集的真实结构：小节标题就是篇名，正文里有成对引号的对白。
const englishTales = `THE TALE OF PETER RABBIT

ONCE upon a time there were four little Rabbits, and their names were Flopsy, Mopsy, Cotton-tail, and Peter.

"Now, my dears," said old Mrs. Rabbit one morning, "you may go into the fields or down the lane."

THE TALE OF BENJAMIN BUNNY

ONE morning a little rabbit sat on a bank. He pricked his ears and listened.
`

func TestPreflightEnglishTales(t *testing.T) {
	p := drama.Preflight(englishTales, "novel")
	if p.UnitKind != "chapter" {
		t.Fatalf("unit_kind=%s，篇名标题没有被认成章节标记", p.UnitKind)
	}
	if len(p.Units) != 2 {
		t.Fatalf("units=%d，期望两篇各自成单元：%+v", len(p.Units), p.Units)
	}
	if p.Language != drama.LanguageEN {
		t.Fatalf("language=%s，期望 en", p.Language)
	}
	if p.KindGuess != "novel" {
		t.Fatalf("kind_guess=%s，期望 novel", p.KindGuess)
	}
}

func TestPreflightEnglishChapters(t *testing.T) {
	text := "Chapter 1\nHe walked in.\n\nChapter 2\nShe waited.\n\nCHAPTER III\nThe end.\n"
	p := drama.Preflight(text, "")
	if p.UnitKind != "chapter" || len(p.Units) != 3 {
		t.Fatalf("unit_kind=%s units=%d", p.UnitKind, len(p.Units))
	}
}

// TestPreflightChineseUnchanged 是回归：中文样本的判定与切分不能被英文规则带偏。
func TestPreflightChineseUnchanged(t *testing.T) {
	p := drama.Preflight("第1章 开始\n他来了。\n第2章 结束\n她走了。", "novel")
	if p.UnitKind != "chapter" || p.Language != drama.LanguageZH {
		t.Fatalf("unit_kind=%s language=%s", p.UnitKind, p.Language)
	}
}

func TestDetectLanguage(t *testing.T) {
	for _, tc := range []struct{ name, text, want string }{
		{"空文本", "", drama.LanguageUnknown},
		{"纯中文", "他推开门，走了进去，屋里没有人。", drama.LanguageZH},
		{"中文夹英文词", "他用 iPhone 拍了一张照片，然后走进咖啡馆。", drama.LanguageZH},
		{"纯英文", "He pushed the door open and walked into the room.", drama.LanguageEN},
		{"英文夹一个汉字", "She said the word 爱 and left.", drama.LanguageEN},
		{"日文", "彼はドアを開けて、部屋の中に入った。", drama.LanguageUnknown},
		{"俄文", "Он открыл дверь и вошёл в комнату.", drama.LanguageUnknown},
	} {
		if got := drama.DetectLanguage(tc.text); got != tc.want {
			t.Fatalf("%s: got=%s want=%s", tc.name, got, tc.want)
		}
	}
}

// TestParseSourceUTF16BOM 覆盖 Windows 记事本「Unicode」保存的 txt。
func TestParseSourceUTF16BOM(t *testing.T) {
	body := "第1章 开始\n他来了。"
	if got, err := drama.ParseSource("书.txt", utf16le(body)); err != nil || got != body {
		t.Fatalf("utf16le: got=%q err=%v", got, err)
	}
}

func TestParseSourceInvalidEncoding(t *testing.T) {
	// 0x81 在 UTF-8 里是非法起始字节，也不带 BOM，必须继续报错。
	if _, err := drama.ParseSource("书.txt", []byte{0x81, 0x82, 0x83}); err == nil {
		t.Fatal("非法编码应当报错")
	}
}

// utf16le 手工编码，避免测试依赖额外的编码库。
func utf16le(s string) []byte {
	var buf bytes.Buffer
	buf.Write([]byte{0xFF, 0xFE})
	for _, r := range s {
		buf.WriteByte(byte(r))
		buf.WriteByte(byte(r >> 8))
	}
	return buf.Bytes()
}
