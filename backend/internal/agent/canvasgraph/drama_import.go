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
	Grouping DramaImportGrouping
	All      bool
	Script   bool
	Assets   bool
	Media    bool
	Timeline bool
	Extra    []Node
}

// DramaImportGrouping selects a spatial grouping policy without changing story semantics.
type DramaImportGrouping string

const (
	// DramaImportGroupByEpisode groups imported nodes by episode.
	DramaImportGroupByEpisode DramaImportGrouping = "episode"
	// DramaImportGroupByAssetType groups nodes by asset kind.
	DramaImportGroupByAssetType DramaImportGrouping = "assetType"
	// DramaImportGroupHybrid groups story nodes by episode and assets by type.
	DramaImportGroupHybrid DramaImportGrouping = "hybrid"
	// DramaImportGroupByWorkflow groups nodes by creative workflow stage.
	DramaImportGroupByWorkflow DramaImportGrouping = "workflow"
	// DramaImportGroupPreserveLayout keeps the source spatial layout.
	DramaImportGroupPreserveLayout DramaImportGrouping = "preserve"
	// DramaImportGroupNone creates no parent groups.
	DramaImportGroupNone DramaImportGrouping = "none"
)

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
	buckets   map[string][]Node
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
		buckets: map[string][]Node{}, edgesFrom: map[string][]string{}, spec: spec, options: opt,
	}
	plan := make([]map[string]any, 0, len(spec.Episodes))
	for _, episode := range spec.Episodes {
		if episode.Number > 0 {
			plan = append(plan, map[string]any{"number": episode.Number, "title": episode.Title})
		}
	}
	if err := graph.SetValue("episodePlan", map[string]any{"episodes": plan}); err != nil {
		return nil, err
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
	if builder.spec.Grouping == DramaImportGroupPreserveLayout {
		node.SetPosition(builder.absoluteSourcePosition(node))
	}
	node["id"] = id
	for _, key := range []string{"parentId", "extent", "selected", "dragging", "measured"} {
		delete(node, key)
	}
	builder.dest[id] = node
	data := node.Data()
	meta := importMap(data["drama"])
	refs := builder.episodeRefs(meta, episode)
	if isStoryNode(node, meta) && len(refs) > 0 {
		data["episodeRefs"] = refs
	} else if len(builder.spec.Episodes) > 0 {
		builder.copyEpisodeUsage(data, meta)
	}
	key := builder.groupKey(node, meta, refs)
	if key != "" {
		builder.buckets[key] = append(builder.buckets[key], node)
	}
	builder.result.Report.Nodes++
}

func (builder *dramaImportBuilder) absoluteSourcePosition(node Node) Point {
	position := node.Position()
	parentID := node.ParentID()
	visited := map[string]bool{}
	for parentID != "" && !visited[parentID] {
		visited[parentID] = true
		parent := builder.source.Node(parentID)
		if parent == nil {
			break
		}
		parentPosition := parent.Position()
		position.X += parentPosition.X
		position.Y += parentPosition.Y
		parentID = parent.ParentID()
	}
	return position
}

func (builder *dramaImportBuilder) episodeRefs(meta map[string]any, fallback int) []int {
	selected := make(map[int]bool, len(builder.spec.Episodes))
	for _, episode := range builder.spec.Episodes {
		selected[episode.Number] = true
	}
	refs := make([]int, 0, len(builder.spec.Episodes))
	for _, value := range anySlice(meta["episodes"]) {
		number := int(num(value))
		if number > 0 && selected[number] && !slices.Contains(refs, number) {
			refs = append(refs, number)
		}
	}
	if len(refs) == 0 && fallback > 0 && selected[fallback] {
		refs = append(refs, fallback)
	}
	slices.Sort(refs)
	return refs
}

func isStoryNode(node Node, meta map[string]any) bool {
	return node.Kind() == KindScript || node.Kind() == KindStoryboard || meta["scriptDocument"] != nil || meta["board"] != nil || meta["final"] != nil || meta["video"] != nil || meta["timelineAsset"] != nil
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
	fromLabel, toLabel := builder.sourceNode(edge.Source()).Label(), builder.sourceNode(edge.Target()).Label()
	detail := fmt.Sprintf("未转换连线：%s → %s（%s）", fromLabel, toLabel, reason)
	builder.result.Report.RelationsOmitted++
	builder.result.Report.Gaps = append(builder.result.Report.Gaps, detail)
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

func anySlice(value any) []any {
	items, _ := value.([]any)
	return items
}

func (builder *dramaImportBuilder) rewriteData(node Node) {
	data := node.Data()
	generatedActiveOutput := str(data["taskId"]) != "" || data["generationRevision"] != nil
	activeOutputID := str(data["activeOutputId"])
	if node.Kind() == KindCharacter && generatedActiveOutput && len(anySlice(data["outputs"])) == 0 {
		data["generated"] = true
	}
	for _, field := range []string{"drama", "dramaLayoutGroup", "importedRelations", "taskId", "pendingTaskIds", "voiceTaskId", "errorTaskRef",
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
	builder.rewriteTimelineRefs(node)
	builder.rewriteStoryboardRefs(node)
	builder.rewriteNodePrompt(node, data, "prompt")
	builder.rewriteNodePrompt(node, importMap(data["params"]), "prompt")
	builder.rewriteNodePrompt(node, data, "sourcePrompt")
	builder.rewritePromptVariants(node, importMap(data["promptVariants"]))
	outputs, _ := data["outputs"].([]any)
	for _, output := range outputs {
		item := importMap(output)
		if str(item["taskId"]) != "" || (generatedActiveOutput && (activeOutputID == "" || str(item["id"]) == activeOutputID)) {
			item["generated"] = true
		}
		delete(item, "taskId")
	}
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

func (builder *dramaImportBuilder) copyEpisodeUsage(data, drama map[string]any) {
	available := make([]int, 0, len(builder.spec.Episodes))
	selected := make([]int, 0, len(builder.spec.Episodes))
	source, known := drama["episodes"].([]any)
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
	usage := map[string]any{"available": available, "selected": selected}
	data["episodeUsage"] = usage
	if data["kind"] == KindCharacter {
		character := importMap(data["character"])
		if character == nil {
			character = map[string]any{"name": str(data["label"]), "look": defaultCharacterLook, "description": "", "extras": []any{}, "voice": nil}
			data["character"] = character
		}
		character["episodeUsage"] = usage
	}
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
	builder.result.Report.RelationsOmitted++
	builder.result.Report.ScopeOmissions = append(builder.result.Report.ScopeOmissions, fmt.Sprintf("%s 引用了未导入的节点，引用已移除", field))
}

func (builder *dramaImportBuilder) rewriteMentions(prompt string, target Node, field string) string {
	return importMentions.ReplaceAllStringFunc(prompt, func(match string) string {
		parts := importMentions.FindStringSubmatch(match)
		if id := builder.oldToNew[parts[2]]; id != "" {
			return "@[" + parts[1] + "](" + id + ")"
		}
		builder.result.Report.RelationsOmitted++
		builder.result.Report.ScopeOmissions = append(builder.result.Report.ScopeOmissions, "一处提示词引用的节点不在导入范围")
		builder.result.Report.ScopeOmissions = append(builder.result.Report.ScopeOmissions, fmt.Sprintf("%s 中引用的节点未导入", field))
		return strings.TrimSpace(parts[1])
	})
}
