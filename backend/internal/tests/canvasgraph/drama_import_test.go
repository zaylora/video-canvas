package canvasgraph_test

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"video-canvas/internal/agent/canvasgraph"
)

func TestDramaCanvasImportDetachesNodesAndRetainsRelations(t *testing.T) {
	source, err := canvasgraph.Parse([]byte(`{
		"nodes":[
			{"id":"actor","type":"canvas","data":{"kind":"character","label":"林默","outputs":[{"id":"out-1","src":"https://cdn/image.png","mediaType":"image","assetId":"asset-1","taskId":"source-task","createdAt":10}],"importedRelations":[{"reason":"legacy","originalEdgeId":"source-edge"}],"drama":{"type":"character","episodes":[]}}},
			{"id":"shot","type":"canvas","data":{"kind":"video","label":"镜头","status":"running","taskId":"old-task","drama":{"episodes":[1],"video":{"segmentId":"old-segment"}},"params":{"prompt":"@[林默](actor)"}}},
			{"id":"other","type":"canvas","data":{"kind":"script","drama":{"episodes":[2]}}}
		],
		"edges":[{"id":"before","source":"actor","target":"shot","sourceHandle":"source","targetHandle":"target"},{"id":"duplicate","source":"actor","target":"shot","sourceHandle":"source","targetHandle":"target"},{"id":"outside","source":"other","target":"shot"}],
		"chatSessions":[{"id":"original-chat"}]
	}`))
	if err != nil {
		t.Fatal(err)
	}
	result, err := canvasgraph.BuildDramaImport(source, canvasgraph.DramaImportSpec{
		Episodes: []canvasgraph.DramaImportEpisode{{Number: 1, Title: "雾港"}},
		Script:   true, Assets: true, Media: true,
	}, canvasgraph.Options{})
	if err != nil {
		t.Fatal(err)
	}
	payload, err := result.Graph.Marshal()
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Graph.Edges) != 1 || result.Report.RelationsOmitted != 1 {
		t.Fatalf("edges=%v report=%+v", result.Graph.Edges, result.Report)
	}
	edge := result.Graph.Edges[0]
	actor, shot := result.Graph.Node(edge.Source()), result.Graph.Node(edge.Target())
	if actor == nil || shot == nil || actor.ID() == "actor" || shot.ID() == "shot" || edge["targetHandle"] != "target" {
		t.Fatalf("unexpected relation or reused node: %v", edge)
	}
	if shot.Data()["params"].(map[string]any)["prompt"] != "@[林默]("+actor.ID()+")" || shot.Data()["status"] != "idle" {
		t.Fatalf("unexpected prompt or task state: %v", shot.Data())
	}
	if _, exists := shot.Data()["importedRelations"]; exists {
		t.Fatalf("源关系诊断不得进入独立画布：%v", shot.Data()["importedRelations"])
	}
	if !strings.Contains(string(payload), `"episodeUsage":{"available":[1],"selected":[1]}`) || strings.Contains(string(payload), `"episodeUsage":{"source"`) {
		t.Fatalf("missing portable episode information: %s", payload)
	}
	for _, excluded := range []string{`"drama":`, `"importedRelations":`, "old-task", "old-segment", "original-chat", `"originalId"`} {
		if strings.Contains(string(payload), excluded) {
			t.Fatalf("source binding %q survived: %s", excluded, payload)
		}
	}
	if !strings.Contains(string(payload), `"episodePlan":{"episodes":[{"number":1,"title":"雾港"}]}`) ||
		!strings.Contains(string(payload), `"episodeRefs":[1]`) {
		t.Fatalf("missing target-canvas episode semantics: %s", payload)
	}
	if strings.Contains(string(payload), `"originalEdgeId"`) {
		t.Fatalf("import diagnostics must not survive in independent canvas: %s", payload)
	}
	if !strings.Contains(string(payload), `"generated":true`) || strings.Contains(string(payload), `"taskId"`) {
		t.Fatalf("generated output semantics should survive without source task ids: %s", payload)
	}
	if source.Node("shot").Data()["taskId"] != "old-task" {
		t.Fatal("source graph was changed")
	}
}

func TestDramaCanvasImportRetainsOutOfScopeStructuredReferences(t *testing.T) {
	source, err := canvasgraph.Parse([]byte(`{
		"nodes":[
			{"id":"extra","type":"canvas","data":{"kind":"image","label":"场景","drama":{"episodes":[2]}}},
			{"id":"board","type":"canvas","data":{"kind":"storyboard","label":"分镜","drama":{"episodes":[1]},"storyboard":{"shots":[{"imageNodeId":"extra"}]}}},
			{"id":"cut","type":"canvas","data":{"kind":"cut","label":"剪辑","drama":{"episodes":[1]},"timeline":{"tracks":[{"clips":[{"host":{"followNodeId":"extra"}}]}]}}}
		], "edges":[]
	}`))
	if err != nil {
		t.Fatal(err)
	}
	result, err := canvasgraph.BuildDramaImport(source, canvasgraph.DramaImportSpec{
		Episodes: []canvasgraph.DramaImportEpisode{{Number: 1}}, Script: true, Assets: true, Media: true, Timeline: true,
	}, canvasgraph.Options{})
	if err != nil {
		t.Fatal(err)
	}
	raw, err := result.Graph.Marshal()
	if err != nil {
		t.Fatal(err)
	}
	reloaded, err := canvasgraph.Parse(raw)
	if err != nil {
		t.Fatal(err)
	}
	fields := map[string]string{"storyboard": "storyboard.shots[0].imageNodeId", "cut": "timeline.tracks[0].clips[0].host.followNodeId"}
	for _, node := range reloaded.Nodes {
		field, ok := fields[node.Kind()]
		if !ok {
			continue
		}
		if _, exists := node.Data()["importedRelations"]; exists || strings.Contains(string(raw), field) || strings.Contains(string(raw), `"originalId":"extra"`) {
			t.Fatalf("out-of-scope source reference leaked into target graph: %s (%s)", field, raw)
		}
		delete(fields, node.Kind())
	}
	if len(fields) != 0 {
		t.Fatalf("missing converted nodes: %v", fields)
	}
}

func TestDramaCanvasImportGroupingStrategiesChangeOnlyLayout(t *testing.T) {
	source, err := canvasgraph.Parse([]byte(`{
		"nodes":[
			{"id":"script1","type":"canvas","position":{"x":0,"y":0},"data":{"kind":"script","label":"剧本一","drama":{"scriptDocument":{"doc":"episode"},"episodes":[1]}}},
			{"id":"script2","type":"canvas","position":{"x":500,"y":0},"data":{"kind":"script","label":"剧本二","drama":{"scriptDocument":{"doc":"episode"},"episodes":[2]}}},
			{"id":"actor","type":"canvas","position":{"x":100,"y":400},"data":{"kind":"character","label":"林默","drama":{"type":"character","episodes":[1,2]}}},
			{"id":"place","type":"canvas","position":{"x":400,"y":400},"data":{"kind":"video","label":"雾港","drama":{"type":"scene","episodes":[1]}}}
		],
		"edges":[{"id":"e1","source":"actor","target":"place"}]
	}`))
	if err != nil {
		t.Fatal(err)
	}
	strategies := []canvasgraph.DramaImportGrouping{
		canvasgraph.DramaImportGroupByEpisode,
		canvasgraph.DramaImportGroupByAssetType,
		canvasgraph.DramaImportGroupHybrid,
		canvasgraph.DramaImportGroupByWorkflow,
		canvasgraph.DramaImportGroupPreserveLayout,
		canvasgraph.DramaImportGroupNone,
	}
	var baseline string
	for index, strategy := range strategies {
		idSequence := 0
		result, buildErr := canvasgraph.BuildDramaImport(source, canvasgraph.DramaImportSpec{
			Episodes: []canvasgraph.DramaImportEpisode{{Number: 1, Title: "雾港"}, {Number: 2, Title: "雨夜"}},
			Script:   true, Assets: true, Grouping: strategy,
		}, canvasgraph.Options{NewID: func(prefix string) string {
			idSequence++
			return prefix + "same" + fmt.Sprint(idSequence)
		}})
		if buildErr != nil {
			t.Fatal(buildErr)
		}
		encoded, marshalErr := json.Marshal(result.Graph.Nodes)
		if marshalErr != nil {
			t.Fatal(marshalErr)
		}
		if index == 0 {
			baseline = string(encoded)
		} else if string(encoded) == baseline {
			t.Fatalf("strategy %q did not produce a distinct layout", strategy)
		}
		if len(result.Graph.Edges) != 1 || result.Report.Nodes != 4 {
			t.Fatalf("strategy %q changed node/edge semantics: report=%+v edges=%v", strategy, result.Report, result.Graph.Edges)
		}
		if result.Graph.Node(result.Graph.Edges[0].Source()) == nil || result.Graph.Node(result.Graph.Edges[0].Target()) == nil {
			t.Fatalf("strategy %q broke edge endpoints", strategy)
		}
		if strategy == canvasgraph.DramaImportGroupPreserveLayout {
			positions := map[string]canvasgraph.Point{
				"剧本一": {X: 0, Y: 0}, "剧本二": {X: 500, Y: 0},
				"林默": {X: 100, Y: 400}, "雾港": {X: 400, Y: 400},
			}
			for _, node := range result.Graph.Nodes {
				if node.IsGroup() {
					continue
				}
				group := result.Graph.Node(node.ParentID())
				if group == nil {
					t.Fatalf("preserve layout node %q missing group", node.Label())
				}
				position, groupPosition := node.Position(), group.Position()
				want := positions[node.Label()]
				if position.X+groupPosition.X != want.X || position.Y+groupPosition.Y != want.Y {
					t.Fatalf("preserve layout moved %q: got (%v,%v), want (%v,%v)", node.Label(), position.X+groupPosition.X, position.Y+groupPosition.Y, want.X, want.Y)
				}
			}
		}
		for _, node := range result.Graph.Nodes {
			if node.IsGroup() {
				continue
			}
			if _, exists := node.Data()["drama"]; exists {
				t.Fatalf("strategy %q retained platform data", strategy)
			}
			if node.Label() == "雾港" {
				usage := node.Data()["episodeUsage"]
				if usage == nil || node.Data()["episodeRefs"] != nil {
					t.Fatalf("strategy %q should convert the scene to asset episodeUsage, got %v", strategy, node.Data())
				}
			}
		}
	}
}

func TestDramaCanvasImportHybridGroupsAssetsByType(t *testing.T) {
	source, err := canvasgraph.Parse([]byte(`{
		"nodes":[
			{"id":"script","type":"canvas","position":{"x":0,"y":0},"data":{"kind":"script","label":"剧本一","drama":{"scriptDocument":{"doc":"episode"},"episodes":[1]}}},
			{"id":"actor","type":"canvas","position":{"x":0,"y":400},"data":{"kind":"character","label":"林默","drama":{"type":"character","episodes":[1]}}},
			{"id":"scene","type":"canvas","position":{"x":700,"y":400},"data":{"kind":"video","label":"雾港","drama":{"type":"scene","episodes":[1]}}}
		],"edges":[]
	}`))
	if err != nil {
		t.Fatal(err)
	}
	result, err := canvasgraph.BuildDramaImport(source, canvasgraph.DramaImportSpec{
		Episodes: []canvasgraph.DramaImportEpisode{{Number: 1}}, Script: true, Assets: true,
		Grouping: canvasgraph.DramaImportGroupHybrid,
	}, canvasgraph.Options{})
	if err != nil {
		t.Fatal(err)
	}
	labels := map[string]string{}
	for _, node := range result.Graph.Nodes {
		if node.IsGroup() {
			continue
		}
		group := result.Graph.Node(node.ParentID())
		if group == nil {
			t.Fatalf("node %q has no group", node.Label())
		}
		labels[node.Label()] = group.Label()
	}
	if labels["剧本一"] != "第 1 集" || labels["林默"] != "角色" || labels["雾港"] != "场景" {
		t.Fatalf("hybrid layout must separate story nodes by episode and assets by type: %v", labels)
	}
}

func TestDramaCanvasImportPreserveLayoutFlattensSourceGroupCoordinates(t *testing.T) {
	source, err := canvasgraph.Parse([]byte(`{
		"nodes":[
			{"id":"source-group","type":"group","position":{"x":800,"y":600},"width":900,"height":700,"data":{"label":"短剧平台分组"}},
			{"id":"actor","type":"canvas","parentId":"source-group","position":{"x":120,"y":180},"data":{"kind":"character","label":"林默","drama":{"type":"character","episodes":[1]}}}
		],"edges":[]
	}`))
	if err != nil {
		t.Fatal(err)
	}
	result, err := canvasgraph.BuildDramaImport(source, canvasgraph.DramaImportSpec{
		Episodes: []canvasgraph.DramaImportEpisode{{Number: 1}}, Assets: true, Grouping: canvasgraph.DramaImportGroupPreserveLayout,
	}, canvasgraph.Options{})
	if err != nil {
		t.Fatal(err)
	}
	var group, actor canvasgraph.Node
	for _, node := range result.Graph.Nodes {
		if node.IsGroup() {
			group = node
		} else {
			actor = node
		}
	}
	if group == nil || actor == nil || actor.ParentID() != group.ID() {
		t.Fatalf("expected one target group and grouped actor: nodes=%v", result.Graph.Nodes)
	}
	groupPosition, actorPosition := group.Position(), actor.Position()
	if groupPosition.X+actorPosition.X != 920 || groupPosition.Y+actorPosition.Y != 780 {
		t.Fatalf("preserve layout lost source parent offset: group=(%v,%v), actor=(%v,%v)", groupPosition.X, groupPosition.Y, actorPosition.X, actorPosition.Y)
	}
	if strings.Contains(group.Label(), "短剧平台分组") {
		t.Fatalf("source group label leaked: %q", group.Label())
	}
}
