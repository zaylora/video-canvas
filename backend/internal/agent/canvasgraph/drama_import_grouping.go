package canvasgraph

import (
	"fmt"
	"slices"
)

func (builder *dramaImportBuilder) groupKey(node Node, meta map[string]any, refs []int) string {
	if builder.spec.Grouping == "" {
		builder.spec.Grouping = DramaImportGroupHybrid
	}
	if builder.spec.Grouping == DramaImportGroupNone {
		builder.result.Graph.Nodes = append(builder.result.Graph.Nodes, node)
		return ""
	}
	if builder.spec.Grouping == DramaImportGroupPreserveLayout {
		return "创作画布"
	}
	episode := episodeGroupLabel(refs)
	assetType := assetGroupLabel(node, meta)
	workflow := workflowGroupLabel(node, meta)
	switch builder.spec.Grouping {
	case DramaImportGroupByEpisode:
		return episode
	case DramaImportGroupByAssetType:
		return assetType
	case DramaImportGroupByWorkflow:
		return workflow
	default:
		if dramaAssetType(meta) != "" {
			return assetType
		}
		if episode != "跨集 / 未归集" {
			return episode
		}
		return assetType
	}
}

func dramaAssetType(meta map[string]any) string {
	switch str(meta["type"]) {
	case "character", "scene", "prop":
		return str(meta["type"])
	default:
		return ""
	}
}

func episodeGroupLabel(refs []int) string {
	if len(refs) == 1 {
		return fmt.Sprintf("第 %d 集", refs[0])
	}
	return "跨集 / 未归集"
}

func assetGroupLabel(node Node, meta map[string]any) string {
	switch str(meta["type"]) {
	case "character":
		return "角色"
	case "scene":
		return "场景"
	case "prop":
		return "道具"
	}
	switch node.Kind() {
	case KindScript:
		return "剧本"
	case KindStoryboard:
		return "分镜"
	case KindCut:
		return "剪辑"
	case KindCharacter:
		return "角色"
	case KindVideo:
		return "视频"
	case KindAudio:
		return "音频"
	default:
		return "视觉素材"
	}
}

func workflowGroupLabel(node Node, meta map[string]any) string {
	switch {
	case node.Kind() == KindScript || meta["scriptDocument"] != nil:
		return "故事与剧本"
	case node.Kind() == KindStoryboard || meta["board"] != nil:
		return "分镜设计"
	case node.Kind() == KindCut || meta["timelineAsset"] != nil:
		return "剪辑与成片"
	case meta["video"] != nil || meta["final"] != nil || node.Kind() == KindVideo || node.Kind() == KindAudio:
		return "生成媒体"
	default:
		return "资产准备"
	}
}

func (builder *dramaImportBuilder) groupNodes() {
	if builder.spec.Grouping == DramaImportGroupNone {
		return
	}
	startY := 0.0
	keys := make([]string, 0, len(builder.buckets))
	for key := range builder.buckets {
		keys = append(keys, key)
	}
	slices.Sort(keys)
	for _, key := range keys {
		nodes := builder.buckets[key]
		if len(nodes) == 0 {
			continue
		}
		group := builder.newGroup(key, nodes, startY)
		builder.result.Graph.Nodes = append(builder.result.Graph.Nodes, group)
		builder.placeGroupNodes(group.ID(), nodes)
		builder.result.Report.Groups++
		startY += nodeDimension(group, "height", 0) + 120
	}
}

func (builder *dramaImportBuilder) newGroup(label string, nodes []Node, startY float64) Node {
	columns := min(4, len(nodes))
	width := float64(columns)*700 + 50
	height := float64((len(nodes)+columns-1)/columns)*510 + 70
	group := Node{"id": builder.options.newID("g_"), "type": "group", "data": map[string]any{"label": label},
		"width": width, "height": height}
	if builder.spec.Grouping == DramaImportGroupPreserveLayout {
		width, height = preservedGroupSize(nodes)
		group["width"], group["height"] = width, height
		minX, minY := preservedGroupOrigin(nodes)
		group.SetPosition(Point{X: minX - 42, Y: minY - 66})
	} else {
		group.SetPosition(Point{Y: startY})
	}
	return group
}

func (builder *dramaImportBuilder) placeGroupNodes(groupID string, nodes []Node) {
	columns := min(4, len(nodes))
	minX, minY := 0.0, 0.0
	if builder.spec.Grouping == DramaImportGroupPreserveLayout {
		minX, minY = preservedGroupOrigin(nodes)
	}
	for index, node := range nodes {
		node["parentId"] = groupID
		if builder.spec.Grouping == DramaImportGroupPreserveLayout {
			position := node.Position()
			node.SetPosition(Point{X: position.X - minX + 42, Y: position.Y - minY + 66})
		} else {
			node.SetPosition(Point{X: float64(index%columns)*700 + 42, Y: float64(index/columns)*510 + 66})
		}
		builder.result.Graph.Nodes = append(builder.result.Graph.Nodes, node)
	}
}

func preservedGroupOrigin(nodes []Node) (float64, float64) {
	minX, minY := nodes[0].Position().X, nodes[0].Position().Y
	for _, node := range nodes[1:] {
		position := node.Position()
		minX, minY = min(minX, position.X), min(minY, position.Y)
	}
	return minX, minY
}

func preservedGroupSize(nodes []Node) (float64, float64) {
	minX, minY := preservedGroupOrigin(nodes)
	maxX, maxY := minX, minY
	for _, node := range nodes {
		position := node.Position()
		maxX = max(maxX, position.X+nodeDimension(node, "width", 640))
		maxY = max(maxY, position.Y+nodeDimension(node, "height", 480))
	}
	return maxX - minX + 84, maxY - minY + 132
}

func nodeDimension(node Node, key string, fallback float64) float64 {
	if value := num(node[key]); value > 0 {
		return value
	}
	return fallback
}
