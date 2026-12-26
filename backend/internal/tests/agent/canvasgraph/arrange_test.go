package canvasgraph_test

import (
	"reflect"
	"testing"

	"video-canvas/internal/agent/canvasgraph"
)

const threeNodes = `{"nodes":[
  {"id":"a","type":"canvas","position":{"x":100,"y":50},"data":{"kind":"image","label":"A"}},
  {"id":"b","type":"canvas","position":{"x":900,"y":400},"data":{"kind":"image","label":"B"}},
  {"id":"c","type":"canvas","position":{"x":300,"y":700},"data":{"kind":"video","label":"C"}}]}`

func TestArrangeRow(t *testing.T) {
	g := mustParse(t, threeNodes)
	res, err := canvasgraph.Arrange(g, canvasgraph.ArrangeTarget{NodeIDs: []string{"a", "b", "c"}}, canvasgraph.LayoutRow, nil)
	if err != nil {
		t.Fatal(err)
	}
	// 按 x 排序 a(100) c(300) b(900)；起点是左上角 (100,50)；所有节点宽 576、间距 120。
	wantX := map[string]float64{"a": 100, "c": 100 + 576 + 120, "b": 100 + 576 + 120 + 576 + 120}
	for id, x := range wantX {
		p := node(t, res.Graph, id).Position()
		if p.X != x || p.Y != 50 {
			t.Errorf("%s 应在 (%.0f,50)，实际 (%.0f,%.0f)", id, x, p.X, p.Y)
		}
	}
	// a 本来就在起点，位置没变，不应出现在差异里。
	if len(res.Changes) != 2 {
		t.Errorf("应记录 2 个节点的位置变化: %d", len(res.Changes))
	}
}

func TestArrangeGridColumns(t *testing.T) {
	g := mustParse(t, `{"nodes":[`+
		`{"id":"1","type":"canvas","position":{"x":0,"y":0},"data":{"kind":"image","label":"1"}},`+
		`{"id":"2","type":"canvas","position":{"x":10,"y":0},"data":{"kind":"image","label":"2"}},`+
		`{"id":"3","type":"canvas","position":{"x":20,"y":0},"data":{"kind":"image","label":"3"}},`+
		`{"id":"4","type":"canvas","position":{"x":30,"y":0},"data":{"kind":"image","label":"4"}}]}`)
	res, err := canvasgraph.Arrange(g, canvasgraph.ArrangeTarget{NodeIDs: []string{"1", "2", "3", "4"}}, canvasgraph.LayoutGrid, nil)
	if err != nil {
		t.Fatal(err)
	}
	// 4 个节点 → 2 列；第 4 个在第 2 行第 2 列。
	p := node(t, res.Graph, "4").Position()
	if p.X != 576+120 || p.Y != 324+80 {
		t.Errorf("第 4 个应在 (696,404)，实际 (%.0f,%.0f)", p.X, p.Y)
	}
}

func TestArrangeGroupKeepsMembersInsideAndRefits(t *testing.T) {
	g := mustParse(t, basePayload)
	built := mustApply(t, g, shotOps)
	gid := built.IDMap["g1"]
	res, err := canvasgraph.Arrange(built.Graph, canvasgraph.ArrangeTarget{GroupID: gid}, canvasgraph.LayoutColumn, nil)
	if err != nil {
		t.Fatal(err)
	}
	grp := node(t, res.Graph, gid)
	for _, temp := range []string{"a", "b", "c"} {
		n := node(t, res.Graph, built.IDMap[temp])
		if n["parentId"] != gid {
			t.Errorf("%s 排列后仍应在组里", temp)
		}
		p := n.Position()
		if p.X < 0 || p.Y < 0 || p.X > grp.Width() || p.Y > grp.Height() {
			t.Errorf("%s 在组框外: %+v 组 %.0fx%.0f", temp, p, grp.Width(), grp.Height())
		}
	}
	// 竖排后组应该比横排时更高。
	if grp.Height() <= node(t, built.Graph, gid).Height() {
		t.Errorf("竖排后组应变高: %.0f → %.0f", node(t, built.Graph, gid).Height(), grp.Height())
	}
}

func TestArrangeErrors(t *testing.T) {
	g := mustParse(t, threeNodes)
	for name, tgt := range map[string]canvasgraph.ArrangeTarget{
		"空目标":    {},
		"不存在的节点": {NodeIDs: []string{"zzz"}},
		"不存在的组":  {GroupID: "zzz"},
	} {
		if _, err := canvasgraph.Arrange(g, tgt, canvasgraph.LayoutRow, nil); err == nil {
			t.Errorf("%s 应报错", name)
		}
	}
	if _, err := canvasgraph.Arrange(g, canvasgraph.ArrangeTarget{NodeIDs: []string{"a"}}, "spiral", nil); err == nil {
		t.Error("未知排列方式应报错")
	}
}

func TestArrangeAutoLayersByDependencies(t *testing.T) {
	g := mustParse(t, `{"nodes":[
		{"id":"a","type":"canvas","position":{"x":0,"y":0},"data":{"kind":"image","label":"A"}},
		{"id":"b","type":"canvas","position":{"x":900,"y":0},"data":{"kind":"image","label":"B"}},
		{"id":"c","type":"canvas","position":{"x":100,"y":900},"data":{"kind":"image","label":"C"}},
		{"id":"d","type":"canvas","position":{"x":50,"y":100},"data":{"kind":"audio","label":"D"}}],
		"edges":[
		{"id":"e1","source":"a","target":"b"},
		{"id":"e2","source":"b","target":"c"}]}`)
	res, err := canvasgraph.Arrange(g, canvasgraph.ArrangeTarget{NodeIDs: []string{"a", "b", "c", "d"}}, "auto", nil)
	if err != nil {
		t.Fatal(err)
	}
	// 依赖 a → b → c 分三列；d 无连线与 a 同在第 0 列，按原 y 排在 a 下面。
	want := map[string]canvasgraph.Point{
		"a": {X: 0, Y: 0},
		"d": {X: 0, Y: 324 + 80},
		"b": {X: 576 + 120, Y: 0},
		"c": {X: 576 + 120 + 576 + 120, Y: 0},
	}
	for id, p := range want {
		got := node(t, res.Graph, id).Position()
		if got != p {
			t.Errorf("%s 应在 (%.0f,%.0f)，实际 (%.0f,%.0f)", id, p.X, p.Y, got.X, got.Y)
		}
	}
}

func TestArrangeAutoGroupRefitsMembers(t *testing.T) {
	g := mustParse(t, basePayload)
	built := mustApply(t, g, shotOps)
	gid := built.IDMap["g1"]
	res, err := canvasgraph.Arrange(built.Graph, canvasgraph.ArrangeTarget{GroupID: gid}, "auto", nil)
	if err != nil {
		t.Fatal(err)
	}
	grp := node(t, res.Graph, gid)
	for _, temp := range []string{"a", "b", "c"} {
		n := node(t, res.Graph, built.IDMap[temp])
		if n["parentId"] != gid {
			t.Errorf("%s 排列后仍应在组里", temp)
		}
		p := n.Position()
		if p.X < 0 || p.Y < 0 || p.X > grp.Width() || p.Y > grp.Height() {
			t.Errorf("%s 在组框外: %+v 组 %.0fx%.0f", temp, p, grp.Width(), grp.Height())
		}
	}
}

func TestArrangeAutoCycleAndJoin(t *testing.T) {
	g := mustParse(t, `{"nodes":[
 {"id":"end","position":{"x":20,"y":0},"data":{"kind":"video"}},
 {"id":"a","position":{"x":0,"y":10},"data":{"kind":"image","params":{"ratio":"9:16"}}},
 {"id":"b","position":{"x":0,"y":20},"data":{"kind":"image","mediaAspect":2}},
 {"id":"c","position":{"x":10,"y":25},"data":{"kind":"audio"}},
 {"id":"out","position":{"x":10000,"y":999},"data":{"kind":"image"}}],
 "edges":[{"source":"a","target":"b"},{"source":"b","target":"a"},
 {"source":"a","target":"b"},{"source":"a","target":"end"},{"source":"b","target":"end"},
 {"source":"c","target":"end"},{"source":"out","target":"a"},
 {"source":"a","target":"a"},{"source":"gone","target":"c"}]}`)
	target := canvasgraph.ArrangeTarget{NodeIDs: []string{"end", "b", "c", "a", "a"}}
	for range 2 {
		res, err := canvasgraph.Arrange(g, target, "auto", nil)
		if err != nil {
			t.Fatal(err)
		}
		for id, want := range map[string]canvasgraph.Point{
			"a": {}, "b": {X: 444}, "c": {Y: 656}, "end": {X: 1212}, "out": {X: 10000, Y: 999},
		} {
			if got := node(t, res.Graph, id).Position(); got != want {
				t.Errorf("%s 的位置为 %+v，期望 %+v", id, got, want)
			}
		}
		if !reflect.DeepEqual(res.Graph.Edges, g.Edges) {
			t.Fatal("排列不能修改连线")
		}
		g = res.Graph
	}
}
