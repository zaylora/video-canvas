package script_test

import (
	"reflect"
	"testing"

	"video-canvas/internal/drama/script"
)

// englishDialogue 覆盖英文姓名最常见的三种写法：带空格、带撇号、带语气括号。
// 场次标题仍用内置中文格式，本用例只验证说话人识别，不涉及格式差异。
const englishDialogue = `1-1 日/内 · 客厅
△ Mary Jane sets the cup down on the table.
MARY JANE（低声）： I'm not going.
O'Brien: Then don't.
`

func TestParseEnglishSpeakerNames(t *testing.T) {
	r := newRoster()
	res := script.Parse(englishDialogue, r)
	if len(res.Scenes) != 1 {
		t.Fatalf("场次数=%d", len(res.Scenes))
	}
	els := res.Scenes[0].Elements
	want := []script.ElementType{script.Action, script.Character, script.Parenthetical, script.Dialogue, script.Character, script.Dialogue}
	if got := types(els); !reflect.DeepEqual(got, want) {
		t.Fatalf("元素序列=%v %+v", got, els)
	}
	if els[1].CharacterID == 0 || els[4].CharacterID == 0 {
		t.Fatalf("说话人没有解析成人物：%+v", els)
	}
	if els[2].Text != "低声" || els[3].Text != "I'm not going." {
		t.Fatalf("括号与台词：%+v", els[2:4])
	}
	if els[5].Text != "Then don't." {
		t.Fatalf("带撇号的姓名后应接台词：%+v", els[5])
	}
	// 姓名整段进人物名单：带空格的 Mary Jane 没有被拆成两个人。
	for _, name := range []string{"MARY JANE", "O'Brien"} {
		if _, ok := r.chars[name]; !ok {
			t.Fatalf("人物名单缺少 %q：%v", name, r.chars)
		}
	}
}

// TestParseChapterLineNotSpeaker 是回归：放宽姓名后，英文标题行不能被当成说话人。
func TestParseChapterLineNotSpeaker(t *testing.T) {
	res := script.Parse("Chapter 1: The Beginning\n△ 门被推开。\n", newRoster())
	for _, e := range res.Scenes[0].Elements {
		if e.Type == script.Character {
			t.Fatalf("标题行被识别成说话人：%+v", e)
		}
	}
}
