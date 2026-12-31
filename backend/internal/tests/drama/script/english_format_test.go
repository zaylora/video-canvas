package script_test

import (
	"reflect"
	"strings"
	"testing"

	"video-canvas/internal/drama/script"
)

// enRoster 是英文格式用例的人物/地点表：名字全大写，渲染时原样返回。
type enRoster struct {
	chars, locs map[string]uint64
	names       map[uint64]string
	next        uint64
}

func newENRoster() *enRoster {
	return &enRoster{
		chars: map[string]uint64{"MARY JANE": 1, "JOHN": 2},
		locs:  map[string]uint64{"LIVING ROOM": 3, "STREET": 4},
		names: map[uint64]string{1: "MARY JANE", 2: "JOHN", 3: "LIVING ROOM", 4: "STREET"},
		next:  100,
	}
}

func (r *enRoster) Character(name string) uint64 { return r.lookup(r.chars, r.names, name) }
func (r *enRoster) Location(name string) uint64  { return r.lookup(r.locs, r.names, name) }

func (r *enRoster) lookup(m map[string]uint64, names map[uint64]string, name string) uint64 {
	if id, ok := m[name]; ok {
		return id
	}
	r.next++
	m[name] = r.next
	names[r.next] = name
	return r.next
}

func (r *enRoster) CharacterName(id uint64) string { return r.names[id] }
func (r *enRoster) LocationName(id uint64) string  { return r.names[id] }

// episodeEN 是出海格式的整集样本：文头、两场、文末钩子。
const episodeEN = `# Episode 3: The Locked Door
> Key Words: sister, letter, storm
> Hook Type: revelation
> Previously: Mary found the letter under the floorboard.
---
## Scene 1
**INT. LIVING ROOM - NIGHT**
**Characters: MARY JANE, JOHN**
WIDE SHOT - Rain hammers the window. Mary Jane stands by the door.
MEDIUM SHOT - John sets the cup down.
**MARY JANE** (low): "I'm not going."
**JOHN**: "Then don't."
CLOSE-UP - The letter trembles in her hand.
♪ Music cue: low strings, rising.
---
## Scene 2
**EXT. STREET - DAWN**
**Characters: JOHN**
WIDE SHOT - John walks away in the rain.
SUPER: "THREE MONTHS EARLIER"
---
> 🎣 End Hook: The letter is addressed to her dead sister.
> 📺 Next: John opens the wrong door.
`

func TestParseEnglishDialect(t *testing.T) {
	res := script.ParseLang(episodeEN, newENRoster(), script.Opts{Language: script.LangEN})
	if len(res.Warnings) != 0 {
		t.Fatalf("不该有警告：%+v", res.Warnings)
	}
	if len(res.Scenes) != 2 {
		t.Fatalf("场次数=%d", len(res.Scenes))
	}
	if res.Meta == nil {
		t.Fatal("文头没有解析出来")
	}
	if res.Meta.Title != "The Locked Door" || res.Meta.HookType != "revelation" {
		t.Fatalf("文头：%+v", res.Meta)
	}
	if got := res.Meta.Keywords; !reflect.DeepEqual(got, []string{"sister", "letter", "storm"}) {
		t.Fatalf("关键词=%v", got)
	}
	if res.Meta.Hook == "" || res.Meta.Next == "" {
		t.Fatalf("文末钩子没解析：%+v", res.Meta)
	}

	first := res.Scenes[0]
	if first.IntExt != script.Interior || first.TimeLabel != "NIGHT" || first.LocationID == 0 {
		t.Fatalf("第一场场景头：%+v", first)
	}
	want := []script.ElementType{
		script.Action, script.Action, script.Character, script.Parenthetical, script.Dialogue,
		script.Character, script.Dialogue, script.Action, script.Action,
	}
	if got := types(first.Elements); !reflect.DeepEqual(got, want) {
		t.Fatalf("第一场元素=%v %+v", got, first.Elements)
	}
	if got := first.Elements[4].Text; got != "I'm not going." {
		t.Fatalf("台词应去掉引号：%q", got)
	}
	if got := first.Elements[7].Text; got != "CLOSE-UP - The letter trembles in her hand." {
		t.Fatalf("镜头行应原样保留：%q", got)
	}

	second := res.Scenes[1]
	if second.IntExt != script.Exterior || second.TimeLabel != "DAWN" {
		t.Fatalf("第二场场景头：%+v", second)
	}
	if len(second.Elements) != 2 || second.Elements[1].Type != script.Subtitle {
		t.Fatalf("字卡应识别为字幕：%+v", second.Elements)
	}
	// John 不说话但在场，应进本场出场人物。
	if !reflect.DeepEqual(second.ExtraCharacterIDs, []uint64{2}) {
		t.Fatalf("出场人物=%v", second.ExtraCharacterIDs)
	}
}

// TestRenderEnglishRoundTrip 是这套方言唯一的硬门禁：渲染后再解析，场次/元素数量与类型不变，二次渲染字节一致。
func TestRenderEnglishRoundTrip(t *testing.T) {
	r := newENRoster()
	opts := script.Opts{Language: script.LangEN}
	first := script.ParseLang(episodeEN, r, opts)
	md := script.RenderLang(script.Repair(first.Scenes), 3, r, script.Opts{Language: script.LangEN, Meta: *first.Meta})
	if !strings.HasPrefix(md, "# Episode 3: The Locked Door") {
		t.Fatalf("文头：%q", md)
	}
	if !strings.Contains(md, `**MARY JANE** (low): "I'm not going."`) {
		t.Fatalf("台词格式：%q", md)
	}
	second := script.ParseLang(md, r, opts)
	if len(second.Scenes) != len(first.Scenes) {
		t.Fatalf("场次数漂移：%d → %d\n%s", len(first.Scenes), len(second.Scenes), md)
	}
	for i := range first.Scenes {
		if got, want := types(second.Scenes[i].Elements), types(first.Scenes[i].Elements); !reflect.DeepEqual(got, want) {
			t.Fatalf("第 %d 场元素类型漂移：%v → %v\n%s", i+1, want, got, md)
		}
	}
	again := script.RenderLang(script.Repair(second.Scenes), 3, r, script.Opts{Language: script.LangEN, Meta: *second.Meta})
	if again != md {
		t.Fatalf("二次渲染不一致：\n--- 第一次\n%s\n--- 第二次\n%s", md, again)
	}
}

// TestChineseRenderUnchanged 是回归：不带语言时中文渲染与老格式逐字相同。
func TestChineseRenderUnchanged(t *testing.T) {
	r := newRoster()
	res := script.Parse(sample, r)
	if got, want := script.RenderLang(res.Scenes, 3, r, script.Opts{}), script.Render(res.Scenes, 3, r); got != want {
		t.Fatalf("空语言应走中文格式：\n%s\n---\n%s", got, want)
	}
	if !strings.HasPrefix(script.RenderLang(res.Scenes, 3, r, script.Opts{}), "第3集\n") {
		t.Fatal("中文格式被改动")
	}
}
