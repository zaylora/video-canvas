package canvasgraph

import (
	"fmt"
	"math"
	"slices"
)

// SegmentVideo 是片段任务投影到节点的数据。参数只用来初始化节点。
type SegmentVideo struct {
	EditorPrompt, EditorTask string
	Refs                     []string
	SegmentID                string
	Episode, Seq             int
	Revision                 int64
	Model                    string
	Params                   map[string]any
	Status, Error            string
	Pending                  []any
	ReferenceImages          []any
	Outputs                  []any
	ActiveOutput             map[string]any
}

// IsSegmentVideoNode 判断是不是片段自己的视频节点（id 为 video_{片段 id}），它的结果由片段服务按任务表投影。
// 复制出来的节点 id 不同，独立编辑。规则同前端 utils/drama/segment-video.ts 的 boundSegmentVideo。
func IsSegmentVideoNode(n Node) bool {
	d := n.Data()
	meta, _ := d["drama"].(map[string]any)
	video, _ := meta["video"].(map[string]any)
	segment := str(video["segmentId"])
	return str(d["kind"]) == KindVideo && segment != "" && n.ID() == "video_"+segment
}

// SyncSegmentVideos 更新普通视频节点，只修改片段拥有的结果字段。only 非空表示单段通知。
func SyncSegmentVideos(g *Graph, videos []SegmentVideo, only string) *Result {
	work := g.Clone()
	keep := map[string]bool{}
	for _, v := range videos {
		id := "video_" + v.SegmentID
		keep[id] = true
		n := work.Node(id)
		if n == nil {
			n = Node{"id": id, "type": "canvas", "data": map[string]any{"kind": "video", "model": v.Model, "params": v.Params}}
			n.SetPosition(videoPosition(work, v, n))
			work.Nodes = append(work.Nodes, n)
		}
		meta, _ := n.Data()["drama"].(map[string]any)
		binding, _ := meta["video"].(map[string]any)
		if binding == nil {
			binding = map[string]any{}
		}
		v.apply(n, binding)
		syncVideoEditor(work, n, v, binding)
	}
	gone := map[string]bool{}
	work.Nodes = slices.DeleteFunc(work.Nodes, func(n Node) bool {
		meta, _ := n.Data()["drama"].(map[string]any)
		video, _ := meta["video"].(map[string]any)
		segment := str(video["segmentId"])
		remove := segment != "" && n.ID() == "video_"+segment && !keep[n.ID()] && (only == "" || only == segment)
		if remove {
			gone[n.ID()] = true
		}
		return remove
	})
	work.Edges = slices.DeleteFunc(work.Edges, func(e Edge) bool { return gone[e.Source()] || gone[e.Target()] })
	return GroupCreatedDrama(g, work)
}

func (v SegmentVideo) apply(n Node, binding map[string]any) {
	d := n.Data()
	d["label"] = fmt.Sprintf("视频 · 第 %d 集 · %02d", v.Episode, v.Seq+1)
	binding["seq"] = float64(v.Seq)
	binding["segmentId"], binding["revision"] = v.SegmentID, float64(v.Revision)
	d["drama"] = map[string]any{"episodes": []any{float64(v.Episode)}, "video": binding}
	delete(d, "taskId")
	delete(d, "pendingTaskIds")
	if len(v.Pending) > 0 {
		d["taskId"] = v.Pending[0]
		d["pendingTaskIds"] = v.Pending
	}
	d["status"] = v.Status
	if len(v.Outputs) > 0 {
		d["outputs"] = v.Outputs
	} else {
		delete(d, "outputs")
	}
	delete(d, "error")
	if v.Error != "" {
		d["error"] = v.Error
	}
	for _, key := range []string{"src", "assetId", "mediaType", "mediaAspect", "activeOutputId"} {
		delete(d, key)
	}
	if v.ActiveOutput != nil {
		for _, key := range []string{"src", "assetId", "mediaType", "mediaAspect"} {
			if value, ok := v.ActiveOutput[key]; ok {
				d[key] = value
			}
		}
		d["activeOutputId"] = v.ActiveOutput["id"]
	}
}

func videoPosition(g *Graph, v SegmentVideo, n Node) Point {
	p := boardPosition(g, v.Episode, v.Seq)
	if board := FindBoard(g, v.SegmentID); board != nil {
		r := g.absRect(board)
		p = Point{r.x + r.w + boardColGap, r.y}
	}
	w, h := nodeSize(n)
	for {
		next := p.X
		for _, other := range g.Nodes {
			r := g.absRect(other)
			if p.X < r.x+r.w+boardColGap && p.X+w+boardColGap > r.x && p.Y < r.y+r.h && p.Y+h > r.y {
				next = math.Max(next, r.x+r.w+boardColGap)
			}
		}
		if next == p.X {
			return p
		}
		p.X = next
	}
}
