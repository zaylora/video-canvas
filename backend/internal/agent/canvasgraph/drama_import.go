package canvasgraph

import (
	"fmt"
	"regexp"
	"slices"
	"strings"
)

// DramaImportSpec 描述已选定的剧集及本次需要承接的内容。
type DramaImportSpec struct {
	Episodes []DramaImportEpisode
	All      bool
	Script   bool
	Assets   bool
	Media    bool
	Timeline bool
	Extra    []Node
}

// DramaImportEpisode 提供尚未同步到专属画布的剧本文本。
type DramaImportEpisode struct {
	Number int
	Title  string
	Script string
}

// DramaImportReport 汇总迁移结果，关系问题按是否影响续作区分。
type DramaImportReport struct {
	Nodes            int      `json:"nodes"`
	Groups           int      `json:"groups"`
	Relations        int      `json:"relations"`
	RelationsOmitted int      `json:"relations_omitted"`
	ScopeOmissions   []string `json:"scope_omissions"`
	Gaps             []string `json:"gaps"`
}

// ImportedRelation 是无法继续作为画布连线的原关系。它保留原端点、端口和原因，
// 使导入后的用户可以定位并手动修复关系，而不是只看到一段不可追踪的文字。
type ImportedRelation struct {
	OriginalEdgeID string                   `json:"originalEdgeId,omitempty"`
	Source         ImportedRelationEndpoint `json:"source"`
	Target         ImportedRelationEndpoint `json:"target"`
	Reason         string                   `json:"reason"`
	Field          string                   `json:"field,omitempty"`
}

// ImportedRelationEndpoint 定位原节点、映射后的节点及端口。
type ImportedRelationEndpoint struct {
	OriginalID string `json:"originalId,omitempty"`
	NodeID     string `json:"nodeId,omitempty"`
	Label      string `json:"label,omitempty"`
	Handle     string `json:"handle,omitempty"`
}

// DramaImportResult 是独立的目标图及预览信息。
type DramaImportResult struct {
	Graph  *Graph
	Report DramaImportReport
}

type dramaImportBuilder struct {
	result    *DramaImportResult
	source    *Graph
	oldToNew  map[string]string
	dest      map[string]Node
	buckets   map[int][]Node
	edgesFrom map[string][]string
	spec      DramaImportSpec
	options   Options
}

// BuildDramaImport 从专属画布复制可编辑节点，切断短剧回填绑定并重新解析图内引用。
func BuildDramaImport(source *Graph, spec DramaImportSpec, opt Options) (*DramaImportResult, error) {
	graph, err := Parse(nil)
	if err != nil {
		return nil, err
	}
	builder := dramaImportBuilder{
		result: &DramaImportResult{Graph: graph}, source: source, oldToNew: map[string]string{}, dest: map[string]Node{},
		buckets: map[int][]Node{}, edgesFrom: map[string][]string{}, spec: spec, options: opt,
	}
	builder.addNodes(source)
	builder.groupNodes()
	builder.addEdges(source)
	for _, node := range graph.Nodes {
		if !node.IsGroup() {
			builder.rewriteData(node)
		}
	}
	return builder.result, nil
}

func (builder *dramaImportBuilder) addNodes(source *Graph) {
	knownScripts := map[int]bool{}
	nodes := append(slices.Clone(source.Nodes), builder.spec.Extra...)
	for _, original := range nodes {
		if original.IsGroup() || original.ID() == "" {
			continue
		}
		meta, _ := original.Data()["drama"].(map[string]any)
		episode, include := builder.selectNode(original, meta)
		if !include {
			continue
		}
		node := Node(deepCopy(map[string]any(original)).(map[string]any))
		builder.addNode(node, episode)
		knownScripts[episode] = knownScripts[episode] || str(importMap(meta["scriptDocument"])["doc"]) == "episode"
	}
	if builder.spec.Script {
		for _, episode := range builder.spec.Episodes {
			if episode.Script != "" && !knownScripts[episode.Number] {
				builder.addNode(Node{"type": "canvas", "data": map[string]any{
					"kind": KindScript, "label": fmt.Sprintf("第 %d 集 · 剧本", episode.Number), "text": episode.Script, "status": "done",
				}}, episode.Number)
			}
		}
	}
}

func (builder *dramaImportBuilder) selectNode(node Node, meta map[string]any) (int, bool) {
	if !builder.includeKind(node, meta) {
		return 0, false
	}
	episodes, _ := meta["episodes"].([]any)
	if len(episodes) == 0 {
		return 0, builder.spec.All || episodes != nil
	}
	selected := []int{}
	for _, episode := range builder.spec.Episodes {
		if slices.Contains(episodes, any(float64(episode.Number))) {
			selected = append(selected, episode.Number)
		}
	}
	if len(selected) == 1 {
		return selected[0], true
	}
	return 0, builder.spec.All || len(selected) > 1
}

func (builder *dramaImportBuilder) includeKind(node Node, meta map[string]any) bool {
	switch {
	case node.Kind() == KindCut || meta["timelineAsset"] != nil:
		return builder.spec.Timeline
	case node.Kind() == KindScript || node.Kind() == KindStoryboard || meta["scriptDocument"] != nil:
		return builder.spec.Script
	case meta["video"] != nil:
		return builder.spec.Media || builder.spec.Timeline
	case meta["board"] != nil || meta["final"] != nil:
		return builder.spec.Media
	default:
		return builder.spec.Assets
	}
}

func (builder *dramaImportBuilder) addNode(node Node, episode int) {
	id := builder.options.newID("n_")
	if old := node.ID(); old != "" {
		builder.oldToNew[old] = id
	}
	node["id"] = id
	for _, key := range []string{"parentId", "extent", "selected", "dragging", "measured"} {
		delete(node, key)
	}
	builder.dest[id] = node
	builder.buckets[episode] = append(builder.buckets[episode], node)
	builder.result.Report.Nodes++
}

func (builder *dramaImportBuilder) groupNodes() {
	startY := 0.0
	episodes := append([]DramaImportEpisode{{Title: "共用资产"}}, builder.spec.Episodes...)
	for _, episode := range episodes {
		nodes := builder.buckets[episode.Number]
		if len(nodes) == 0 {
			continue
		}
		label := episode.Title
		if episode.Number > 0 {
			label = fmt.Sprintf("第 %02d 集 · %s", episode.Number, episode.Title)
		}
		id := builder.options.newID("g_")
		columns := min(4, len(nodes))
		height := float64((len(nodes)+columns-1)/columns)*510 + 70
		group := Node{"id": id, "type": "group", "data": map[string]any{"label": label},
			"width": float64(columns)*700 + 50, "height": height}
		group.SetPosition(Point{Y: startY})
		builder.result.Graph.Nodes = append(builder.result.Graph.Nodes, group)
		for index, node := range nodes {
			node["parentId"] = id
			node.SetPosition(Point{X: float64(index%columns)*700 + 42, Y: float64(index/columns)*510 + 66})
			builder.result.Graph.Nodes = append(builder.result.Graph.Nodes, node)
		}
		builder.result.Report.Groups++
		startY += height + 120
	}
}

func (builder *dramaImportBuilder) addEdges(source *Graph) {
	type relation struct{ source, sourceHandle, target, targetHandle, kind string }
	seen := make(map[relation]bool)
	for _, original := range source.Edges {
		from, to := builder.oldToNew[original.Source()], builder.oldToNew[original.Target()]
		if from == "" || to == "" {
			if from != "" || to != "" {
				builder.result.Report.ScopeOmissions = append(builder.result.Report.ScopeOmissions, "一条原连线的另一端不在导入范围")
				builder.preserveEdgeDetails(original, from, to, "outside_scope")
			}
			continue
		}
		key := relation{from, str(original["sourceHandle"]), to, str(original["targetHandle"]), str(original["type"])}
		if seen[key] {
			continue
		}
		seen[key] = true
		if !builder.keepEdge(from, to) {
			builder.preserveEdgeDetails(original, from, to, "incompatible_or_cycle")
			continue
		}
		edge := Edge(deepCopy(map[string]any(original)).(map[string]any))
		edge["id"], edge["source"], edge["target"] = builder.options.newID("e_"), from, to
		delete(edge, "selected")
		builder.result.Graph.Edges = append(builder.result.Graph.Edges, edge)
		builder.edgesFrom[from] = append(builder.edgesFrom[from], to)
		builder.result.Report.Relations++
	}
}

func (builder *dramaImportBuilder) keepEdge(from, to string) bool {
	source, target := builder.dest[from], builder.dest[to]
	cutInput := target.Kind() == KindCut && slices.Contains([]string{KindImage, KindVideo, KindAudio, KindCharacter}, source.Kind())
	return (cutInput || canLink(source.Kind(), target.Kind())) && !importPath(builder.edgesFrom, to, from)
}

func (builder *dramaImportBuilder) preserveEdgeDetails(edge Edge, from, to, reason string) {
	source := builder.dest[from]
	target := builder.dest[to]
	if target == nil {
		target = source
	}
	if target == nil {
		return
	}
	value := ImportedRelation{
		OriginalEdgeID: edge.ID(), Reason: reason,
		Source: builder.relationEndpoint(edge.Source(), from, str(edge["sourceHandle"])),
		Target: builder.relationEndpoint(edge.Target(), to, str(edge["targetHandle"])),
	}
	list := importedRelationValues(target.Data()["importedRelations"])
	encoded := map[string]any{"originalEdgeId": value.OriginalEdgeID, "source": value.Source, "target": value.Target, "reason": value.Reason}
	list = append(list, encoded)
	target.Data()["importedRelations"] = list
	detail := fmt.Sprintf("原连线：%s → %s（端口 %s → %s）", value.Source.Label, value.Target.Label, value.Source.Handle, value.Target.Handle)
	builder.result.Report.RelationsOmitted++
	builder.result.Report.Gaps = append(builder.result.Report.Gaps, detail)
}

func (builder *dramaImportBuilder) relationEndpoint(originalID, nodeID, handle string) ImportedRelationEndpoint {
	endpoint := ImportedRelationEndpoint{OriginalID: originalID, NodeID: nodeID, Handle: handle}
	if node := builder.dest[nodeID]; node != nil {
		endpoint.Label = node.Label()
	}
	if nodeID == "" {
		if node := builder.sourceNode(originalID); node != nil {
			endpoint.Label = node.Label()
		}
	}
	return endpoint
}

func (builder *dramaImportBuilder) sourceNode(id string) Node {
	if builder.source != nil {
		return builder.source.Node(id)
	}
	return nil
}

func (builder *dramaImportBuilder) rewriteMentionField(node Node, value, field string) string {
	if strings.TrimSpace(value) == "" {
		return value
	}
	return builder.rewriteMentions(value, node, field)
}

func (builder *dramaImportBuilder) rewriteNodePrompt(node Node, holder map[string]any, field string) {
	if prompt := str(holder[field]); prompt != "" {
		holder[field] = builder.rewriteMentionField(node, prompt, field)
	}
}

func (builder *dramaImportBuilder) rewritePromptVariants(node Node, variants map[string]any) {
	for format, prompt := range variants {
		variants[format] = builder.rewriteMentionField(node, str(prompt), "promptVariants."+format)
	}
}

func importPath(edges map[string][]string, from, to string) bool {
	queue, seen := []string{from}, map[string]bool{}
	for len(queue) > 0 {
		node := queue[0]
		queue = queue[1:]
		if node == to {
			return true
		}
		if !seen[node] {
			seen[node] = true
			queue = append(queue, edges[node]...)
		}
	}
	return false
}

var importMentions = regexp.MustCompile(`@\[([^\]\n]*)\]\(([^)\s]+)\)`)

func importMap(value any) map[string]any {
	object, _ := value.(map[string]any)
	return object
}

func (builder *dramaImportBuilder) rewriteData(node Node) {
	data := node.Data()
	if node.Kind() == KindCharacter {
		builder.copyEpisodeUsage(data)
	}
	for _, field := range []string{"drama", "dramaLayoutGroup", "taskId", "pendingTaskIds", "voiceTaskId", "errorTaskRef",
		"generationRevision", "voiceAfterImage", "voiceError", "characterImageTaskId", "storyboardSplitRunning", "error"} {
		delete(data, field)
	}
	if status := str(data["status"]); status == "running" || status == "error" {
		data["status"] = "idle"
		if str(data["assetId"]) != "" {
			data["status"] = "done"
		}
	}
	builder.rewriteNodeID(node, data, "outpaintFrom", "outpaintFrom")
	builder.rewriteFiledImageRefs(node)
	builder.rewriteTimelineRefs(node)
	builder.rewriteStoryboardRefs(node)
	builder.rewriteNodePrompt(node, data, "prompt")
	builder.rewriteNodePrompt(node, importMap(data["params"]), "prompt")
	builder.rewriteNodePrompt(node, data, "sourcePrompt")
	builder.rewritePromptVariants(node, importMap(data["promptVariants"]))
	outputs, _ := data["outputs"].([]any)
	for _, output := range outputs {
		delete(importMap(output), "taskId")
	}
}

func (builder *dramaImportBuilder) rewriteFiledImageRefs(node Node) {
	refs, ok := node.Data()["filedImageRefs"].([]any)
	if !ok || len(refs) == 0 {
		return
	}
	next := make([]any, 0, len(refs))
	for _, value := range refs {
		ref, _ := value.(string)
		if !strings.HasPrefix(ref, "source:") {
			next = append(next, value)
			continue
		}
		old := strings.TrimPrefix(ref, "source:")
		if id := builder.oldToNew[old]; id != "" {
			next = append(next, "source:"+id)
			continue
		}
		list := importedRelationValues(node.Data()["importedRelations"])
		node.Data()["importedRelations"] = append(list, ImportedRelation{
			Source: builder.relationEndpoint(old, "", ""), Target: builder.relationEndpoint("", node.ID(), ""),
			Reason: "reference_outside_scope", Field: "filedImageRefs",
		})
		builder.result.Report.RelationsOmitted++
		builder.result.Report.ScopeOmissions = append(builder.result.Report.ScopeOmissions, "一处备案来源节点不在导入范围")
	}
	node.Data()["filedImageRefs"] = next
}

func (builder *dramaImportBuilder) rewriteTimelineRefs(node Node) {
	tracks, _ := importMap(node.Data()["timeline"])["tracks"].([]any)
	for trackIndex, track := range tracks {
		clips, _ := importMap(track)["clips"].([]any)
		for clipIndex, clip := range clips {
			host := importMap(importMap(clip)["host"])
			field := fmt.Sprintf("timeline.tracks[%d].clips[%d].host.followNodeId", trackIndex, clipIndex)
			builder.rewriteNodeID(node, host, "followNodeId", field)
		}
	}
}

func (builder *dramaImportBuilder) rewriteStoryboardRefs(node Node) {
	data := node.Data()
	shots, _ := importMap(data["storyboard"])["shots"].([]any)
	for index, value := range shots {
		shot := importMap(value)
		for _, key := range []string{"imageNodeId", "videoNodeId"} {
			builder.rewriteNodeID(node, shot, key, fmt.Sprintf("storyboard.shots[%d].%s", index, key))
		}
		if scene := str(shot["scene"]); scene != "" {
			shot["scene"] = builder.rewriteMentionField(node, scene, fmt.Sprintf("storyboard.shots[%d].scene", index))
		}
	}
}

func (builder *dramaImportBuilder) copyEpisodeUsage(data map[string]any) {
	available := make([]int, 0, len(builder.spec.Episodes))
	selected := make([]int, 0, len(builder.spec.Episodes))
	source, known := importMap(data["drama"])["episodes"].([]any)
	for _, episode := range builder.spec.Episodes {
		if episode.Number <= 0 || slices.Contains(available, episode.Number) {
			continue
		}
		available = append(available, episode.Number)
		if known && (len(source) == 0 || slices.Contains(source, any(float64(episode.Number)))) {
			selected = append(selected, episode.Number)
		}
	}
	if len(available) == 0 {
		return
	}
	character := importMap(data["character"])
	if character == nil {
		character = map[string]any{"name": str(data["label"]), "look": defaultCharacterLook, "description": "", "extras": []any{}, "voice": nil}
		data["character"] = character
	}
	character["episodeUsage"] = map[string]any{"available": available, "selected": selected, "source": source}
}

func (builder *dramaImportBuilder) rewriteNodeID(node Node, object map[string]any, key, field string) {
	old := str(object[key])
	if old == "" {
		return
	}
	if id := builder.oldToNew[old]; id != "" {
		object[key] = id
		return
	}
	delete(object, key)
	list := importedRelationValues(node.Data()["importedRelations"])
	node.Data()["importedRelations"] = append(list, ImportedRelation{
		Source: builder.relationEndpoint(old, "", ""), Target: builder.relationEndpoint("", node.ID(), ""),
		Reason: "reference_outside_scope", Field: field,
	})
	builder.result.Report.RelationsOmitted++
	builder.result.Report.ScopeOmissions = append(builder.result.Report.ScopeOmissions, "一处节点引用的目标不在导入范围")
}

func (builder *dramaImportBuilder) rewriteMentions(prompt string, target Node, field string) string {
	return importMentions.ReplaceAllStringFunc(prompt, func(match string) string {
		parts := importMentions.FindStringSubmatch(match)
		if id := builder.oldToNew[parts[2]]; id != "" {
			return "@[" + parts[1] + "](" + id + ")"
		}
		builder.result.Report.RelationsOmitted++
		builder.result.Report.ScopeOmissions = append(builder.result.Report.ScopeOmissions, "一处提示词引用的节点不在导入范围")
		list := importedRelationValues(target.Data()["importedRelations"])
		list = append(list, map[string]any{
			"source": map[string]any{"originalId": parts[2], "label": parts[1]},
			"target": map[string]any{"nodeId": target.ID(), "label": target.Label()},
			"reason": "prompt_outside_scope", "field": field,
		})
		target.Data()["importedRelations"] = list
		return strings.TrimSpace(parts[1])
	})
}

func importedRelationValues(value any) []any {
	if list, ok := value.([]any); ok {
		out := make([]any, 0, len(list))
		for _, item := range list {
			if detail, ok := item.(string); ok {
				item = map[string]any{"reason": "legacy", "detail": detail}
			}
			out = append(out, item)
		}
		return out
	}
	if list, ok := value.([]string); ok {
		out := make([]any, 0, len(list))
		for _, item := range list {
			out = append(out, map[string]any{"reason": "legacy", "detail": item})
		}
		return out
	}
	return nil
}
