package canvasgraph_test

import (
	"encoding/json"
	"strings"
	"testing"

	"video-canvas/internal/agent/canvasgraph"
)

func TestDramaCanvasImportDetachesNodesAndRetainsRelations(t *testing.T) {
	source, err := canvasgraph.Parse([]byte(`{
		"nodes":[
			{"id":"actor","type":"canvas","data":{"kind":"character","label":"林默","drama":{"type":"character","episodes":[]}}},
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
	var archived []struct {
		Reason string `json:"reason"`
		Source struct {
			OriginalID string `json:"originalId"`
		} `json:"source"`
		Target struct {
			NodeID string `json:"nodeId"`
		} `json:"target"`
	}
	relations, _ := json.Marshal(shot.Data()["importedRelations"])
	if err := json.Unmarshal(relations, &archived); err != nil || len(archived) != 1 || archived[0].Reason != "outside_scope" || archived[0].Source.OriginalID != "other" || archived[0].Target.NodeID != shot.ID() {
		t.Fatalf("原关系必须保留可定位的端点：%s (%v)", relations, err)
	}
	if !strings.Contains(string(payload), `"episodeUsage":{"available":[1],"selected":[1],"source":[]}`) {
		t.Fatalf("missing portable episode information: %s", payload)
	}
	for _, excluded := range []string{`"drama":`, "old-task", "old-segment", "original-chat"} {
		if strings.Contains(string(payload), excluded) {
			t.Fatalf("source binding %q survived: %s", excluded, payload)
		}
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
		relations, _ := json.Marshal(node.Data()["importedRelations"])
		if !strings.Contains(string(relations), field) || !strings.Contains(string(relations), `"originalId":"extra"`) || !strings.Contains(string(relations), node.ID()) {
			t.Fatalf("expected source and target of %s after saving: %s", field, relations)
		}
		delete(fields, node.Kind())
	}
	if len(fields) != 0 {
		t.Fatalf("missing converted nodes: %v", fields)
	}
}

func TestDramaCanvasImportRewritesFiledImageSourceReferences(t *testing.T) {
	source, err := canvasgraph.Parse([]byte(`{
		"nodes":[
			{"id":"role","type":"canvas","data":{"kind":"character","label":"角色","drama":{"episodes":[1]}}},
			{"id":"shot","type":"canvas","data":{"kind":"video","label":"镜头","drama":{"episodes":[1]},"filedImageRefs":["source:role","asset:51"]}}
		],
		"edges":[{"id":"role-shot","source":"role","target":"shot"}]
	}`))
	if err != nil {
		t.Fatal(err)
	}
	result, err := canvasgraph.BuildDramaImport(source, canvasgraph.DramaImportSpec{
		Episodes: []canvasgraph.DramaImportEpisode{{Number: 1}}, Assets: true, Media: true,
	}, canvasgraph.Options{})
	if err != nil {
		t.Fatal(err)
	}
	var roleID string
	var refs []any
	for _, node := range result.Graph.Nodes {
		switch node.Kind() {
		case canvasgraph.KindCharacter:
			roleID = node.ID()
		case canvasgraph.KindVideo:
			refs, _ = node.Data()["filedImageRefs"].([]any)
		}
	}
	if roleID == "" || len(refs) != 2 || refs[0] != "source:"+roleID || refs[1] != "asset:51" {
		t.Fatalf("备案来源应指向转换后的节点且保留素材引用: role=%q refs=%#v", roleID, refs)
	}
}

func TestDramaCanvasImportArchivesOutOfScopeFiledImageSource(t *testing.T) {
	source, err := canvasgraph.Parse([]byte(`{"nodes":[{"id":"shot","type":"canvas","data":{"kind":"video","label":"镜头","drama":{"episodes":[1],"video":{}},"filedImageRefs":["source:outside","asset:51"]}}],"edges":[]}`))
	if err != nil {
		t.Fatal(err)
	}
	result, err := canvasgraph.BuildDramaImport(source, canvasgraph.DramaImportSpec{
		Episodes: []canvasgraph.DramaImportEpisode{{Number: 1}}, Media: true,
	}, canvasgraph.Options{})
	if err != nil {
		t.Fatal(err)
	}
	var shot canvasgraph.Node
	for _, node := range result.Graph.Nodes {
		if node.Kind() == canvasgraph.KindVideo {
			shot = node
		}
	}
	if shot == nil {
		t.Fatal("缺少转换后的视频节点")
	}
	refs, _ := shot.Data()["filedImageRefs"].([]any)
	if len(refs) != 1 || refs[0] != "asset:51" {
		t.Fatalf("范围外来源不应残留，素材引用应保留: %#v", refs)
	}
	relations, _ := json.Marshal(shot.Data()["importedRelations"])
	if !strings.Contains(string(relations), `"field":"filedImageRefs"`) || !strings.Contains(string(relations), `"originalId":"outside"`) {
		t.Fatalf("范围外备案来源应留下可定位提示: %s", relations)
	}
	if result.Report.RelationsOmitted != 1 {
		t.Fatalf("遗漏关系应计入报告: %+v", result.Report)
	}
}
