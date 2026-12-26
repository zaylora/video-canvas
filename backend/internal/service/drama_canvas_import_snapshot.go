package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"

	"video-canvas/internal/agent/canvasgraph"
	"video-canvas/internal/drama"
	"video-canvas/internal/model"
	"video-canvas/internal/pkg/idcodec"
	"video-canvas/internal/repository"
)

type dramaImportSource struct {
	project *model.DramaProject
	graph   *canvasgraph.Graph
	spec    canvasgraph.DramaImportSpec
	pending []string
	gaps    []string
}

// readDramaImport gathers the saved project and its authoritative clip data inside the preview transaction.
func readDramaImport(ctx context.Context, repo repository.DramaCanvasImportSnapshot, tx repository.DramaTx, user, dramaID uint64, scope model.DramaCanvasImportScope) (*dramaImportSource, error) {
	project, err := tx.Project(ctx, user, dramaID, false)
	if err != nil {
		return nil, err
	}
	canvas, err := tx.Canvas(ctx, user, project.CanvasID)
	if err != nil {
		return nil, err
	}
	graph, err := canvasgraph.Parse(canvas.PayloadJSON)
	if err != nil {
		return nil, err
	}
	rows, err := tx.Episodes(ctx, user, dramaID)
	if err != nil {
		return nil, err
	}
	selected, spec, err := dramaImportSelection(rows, scope)
	if err != nil {
		return nil, err
	}
	imported := &dramaImportSource{project: project, graph: graph, spec: spec}
	if spec.Script {
		if spec.All {
			project.SourceText, err = repo.SourceText(ctx, user, dramaID)
			if err != nil {
				return nil, err
			}
		}
		if err := imported.refreshScripts(ctx, tx, rows); err != nil {
			return nil, err
		}
	}
	for _, episode := range selected {
		if err := imported.addEpisode(ctx, tx, episode); err != nil {
			return nil, err
		}
	}
	if spec.Media {
		if err := imported.addFinals(ctx, tx, selected); err != nil {
			return nil, err
		}
	}
	return imported, nil
}

// refreshScripts rebuilds the text projections from the current saved script instead of using a stale graph copy.
func (source *dramaImportSource) refreshScripts(ctx context.Context, tx repository.DramaTx, episodes []model.DramaEpisode) error {
	project := source.project
	people, err := tx.ScriptCharacters(ctx, project.UserID, project.ID)
	if err != nil {
		return err
	}
	places, err := tx.ScriptLocations(ctx, project.UserID, project.ID)
	if err != nil {
		return err
	}
	scenes, err := tx.ScriptSceneHeadings(ctx, project.UserID, project.ID)
	if err != nil {
		return err
	}
	docs := scriptDocuments(project, episodes, people, places, scenes)
	if source.spec.All && project.SourceText != "" {
		docs = append(docs, canvasgraph.ScriptDocument{Key: "import_original", Doc: "source", Label: "短剧原始文稿", Text: project.SourceText})
	}
	for index := range docs {
		docs[index].Optional = false
	}
	source.graph = canvasgraph.SyncScriptDocuments(source.graph, docs).Graph
	return nil
}

type dramaImportSegment struct {
	row      model.DramaSegment
	assetFor map[uint64]uint64
	tasks    []model.GenerationTask
}

// addEpisode materializes missing clip nodes, a storyboard, and the saved editing timeline.
func (source *dramaImportSource) addEpisode(ctx context.Context, tx repository.DramaTx, episode model.DramaEpisode) error {
	if !source.spec.Script && !source.spec.Media && !source.spec.Timeline {
		return nil
	}
	rows, err := tx.Segments(ctx, source.project.UserID, episode.ID)
	if err != nil {
		return err
	}
	segments := make([]dramaImportSegment, 0, len(rows))
	for _, row := range rows {
		segment := dramaImportSegment{row: row, assetFor: map[uint64]uint64{}}
		if source.spec.Media || source.spec.Timeline {
			if err := source.readTakes(ctx, tx, episode.No, &segment); err != nil {
				return err
			}
			source.addVideo(episode.No, segment)
		}
		segments = append(segments, segment)
	}
	if source.spec.Script && len(segments) > 0 {
		source.addStoryboard(episode, segments)
	}
	if source.spec.Timeline {
		return source.addTimeline(ctx, tx, episode, segments)
	}
	return nil
}

// readTakes reads every stored candidate, independent of the currently selected source output.
func (source *dramaImportSource) readTakes(ctx context.Context, tx repository.DramaTx, episode int, segment *dramaImportSegment) error {
	project := source.project
	tasks, err := tx.SegmentTasks(ctx, project.UserID, project.CanvasID, segmentNode(segment.row.ID))
	if err != nil {
		return err
	}
	segment.tasks = tasks
	for index := range tasks {
		task := &tasks[index]
		if task.Kind != model.KindVideo {
			continue
		}
		if !model.IsTerminalStatus(task.Status) {
			source.pending = append(source.pending, fmt.Sprintf("第 %d 集 · 片段 %02d 有视频正在生成", episode, segment.row.Seq+1))
		}
		if task.Status != model.TaskSucceeded {
			continue
		}
		assetID, err := segmentOutputAsset(task, model.KindVideo)
		if err != nil || assetID == 0 {
			source.gaps = append(source.gaps, fmt.Sprintf("第 %d 集 · 片段 %02d 有一个视频版本缺少可读产物", episode, segment.row.Seq+1))
			continue
		}
		segment.assetFor[task.ID] = assetID
	}
	return nil
}

// addVideo updates a saved video projection with authoritative candidates and splits source task linkage from editing state.
func (source *dramaImportSource) addVideo(episode int, segment dramaImportSegment) {
	id := "video_" + idcodec.Encode(segment.row.ID)
	node := source.graph.Node(id)
	if node == nil {
		node = newImportNode(id, canvasgraph.KindVideo, fmt.Sprintf("片段 %02d · 视频", segment.row.Seq+1), episode, "video")
		source.graph.Nodes = append(source.graph.Nodes, node)
		params := map[string]any{"prompt": segment.row.Prompt}
		node.Data()["params"], node.Data()["model"] = params, source.project.VideoModel
		if source.project.Ratio != "" {
			params["aspect_ratio"] = source.project.Ratio
		}
		if len(segment.tasks) > 0 {
			populateImportVideoParams(node, segment)
		}
	}
	data := node.Data()
	data["sourcePrompt"] = segment.row.Prompt
	if len(segment.row.Adaptations) > 2 {
		var drafts map[string]model.DramaSegmentAdaptation
		if json.Unmarshal(segment.row.Adaptations, &drafts) == nil {
			adapted := map[string]any{}
			for key, draft := range drafts {
				adapted[key] = draft.Prompt
			}
			data["promptVariants"] = adapted
		}
	}
	outputs, active := importedTakeOutputs(segment)
	setImportedMedia(data, outputs, active, "video")
	source.addPromptEdges(node.ID(), segment.row.Prompt)
}

// populateImportVideoParams restores the generator inputs when the source never opened the dedicated asset canvas.
func populateImportVideoParams(node canvasgraph.Node, segment dramaImportSegment) {
	task := segment.tasks[len(segment.tasks)-1]
	for _, candidate := range segment.tasks {
		if segment.row.ChosenTaskID != nil && candidate.ID == *segment.row.ChosenTaskID {
			task = candidate
			break
		}
	}
	video := canvasgraph.SegmentVideo{}
	if setVideoEditor(&video, segment.row.Prompt, task) == nil && video.Params != nil {
		video.Params["prompt"] = video.EditorPrompt
		node.Data()["params"], node.Data()["model"] = video.Params, video.Model
	}
}

// importedTakeOutputs uses graph-local version IDs so pins can refer to the exact imported version.
func importedTakeOutputs(segment dramaImportSegment) ([]any, string) {
	outputs := []any{}
	active := ""
	for _, task := range segment.tasks {
		assetID := segment.assetFor[task.ID]
		if assetID == 0 {
			continue
		}
		id := takeImportID(task.ID)
		outputs = append(outputs, map[string]any{"id": id, "assetId": strconv.FormatUint(assetID, 10), "mediaType": "video", "createdAt": task.CreatedAt.UnixMilli(), "model": task.ModelKey})
		if segment.row.ChosenTaskID != nil && *segment.row.ChosenTaskID == task.ID {
			active = id
		}
	}
	return outputs, active
}

func takeImportID(taskID uint64) string { return "take_" + idcodec.Encode(taskID) }

func newImportNode(id, kind, label string, episode int, binding string) canvasgraph.Node {
	return canvasgraph.Node{"id": id, "type": "canvas", "data": map[string]any{
		"kind": kind, "label": label, "status": "idle",
		"drama": map[string]any{"episodes": []any{float64(episode)}, binding: true},
	}}
}

func setImportedMedia(data map[string]any, outputs []any, active, mediaType string) {
	for _, key := range []string{"outputs", "assetId", "src", "activeOutputId", "mediaAspect"} {
		delete(data, key)
	}
	data["importedOutputs"], data["status"], data["mediaType"] = outputs, "idle", mediaType
	data["outputSelection"] = "none"
	for _, value := range outputs {
		output, _ := value.(map[string]any)
		if output["id"] == active {
			data["assetId"], data["activeOutputId"], data["status"] = output["assetId"], active, "done"
			delete(data, "outputSelection")
			break
		}
	}
}

// addStoryboard preserves the complete authored prompt as the scene description when no structured shot fields exist.
func (source *dramaImportSource) addStoryboard(episode model.DramaEpisode, segments []dramaImportSegment) {
	id := "import_storyboard_" + idcodec.Encode(episode.ID)
	node := newImportNode(id, canvasgraph.KindStoryboard, "分镜表", episode.No, "storyboard")
	shots := make([]any, 0, len(segments))
	for index, segment := range segments {
		video := "video_" + idcodec.Encode(segment.row.ID)
		shot := map[string]any{"id": fmt.Sprintf("shot_%d", index+1), "scene": segment.row.Prompt,
			"shot": "", "camera": "", "action": "", "dialogue": "", "duration": segment.row.Seconds}
		if source.spec.Media || source.spec.Timeline {
			shot["videoNodeId"] = video
			source.addEdge(id, video)
		}
		shots = append(shots, shot)
	}
	node.Data()["storyboard"] = map[string]any{"shots": shots}
	source.graph.Nodes = append(source.graph.Nodes, node)
	if scriptID := "script_" + idcodec.Encode(episode.ID); source.graph.Node(scriptID) != nil {
		source.addEdge(scriptID, id)
	}
}

func (source *dramaImportSource) addPromptEdges(target, prompt string) {
	for _, ref := range drama.PromptAssets(prompt) {
		if source.graph.Node(ref.NodeID) != nil {
			source.addEdge(ref.NodeID, target)
		}
	}
}

func (source *dramaImportSource) addEdge(from, to string) {
	for _, edge := range source.graph.Edges {
		if edge.Source() == from && edge.Target() == to {
			return
		}
	}
	source.graph.Edges = append(source.graph.Edges, canvasgraph.Edge{"source": from, "target": to, "type": "animatedSvgEdge", "importRelation": true})
}

// addFinals collects earlier output files as well as each episode's active final export.
func (source *dramaImportSource) addFinals(ctx context.Context, tx repository.DramaTx, episodes []model.DramaEpisode) error {
	jobs, err := tx.Jobs(ctx, source.project.UserID, source.project.ID, false)
	if err != nil {
		return err
	}
	byEpisode := map[uint64][]any{}
	for index := len(jobs) - 1; index >= 0; index-- {
		job := jobs[index]
		if job.Step != "compose" || job.Status != "succeeded" {
			continue
		}
		input, output := dramaComposeInput{}, model.DramaComposeResult{}
		if json.Unmarshal(job.InputJSON, &input) != nil || json.Unmarshal(job.Output, &output) != nil || output.Asset.ID == 0 {
			continue
		}
		byEpisode[input.EpisodeID] = append(byEpisode[input.EpisodeID], importFinalOutput(uint64(output.Asset.ID), job.CreatedAt.UnixMilli()))
	}
	for _, episode := range episodes {
		outputs := byEpisode[episode.ID]
		active := ""
		if episode.FinalAssetID != nil {
			active = strconv.FormatUint(*episode.FinalAssetID, 10)
			found := false
			for _, output := range outputs {
				found = found || output.(map[string]any)["id"] == active
			}
			if !found {
				outputs = append(outputs, importFinalOutput(*episode.FinalAssetID, episode.UpdatedAt.UnixMilli()))
			}
		}
		if len(outputs) == 0 {
			continue
		}
		node := newImportNode("import_final_"+idcodec.Encode(episode.ID), canvasgraph.KindVideo, "整集成片", episode.No, "final")
		setImportedMedia(node.Data(), outputs, active, "video")
		source.graph.Nodes = append(source.graph.Nodes, node)
	}
	return nil
}

func importFinalOutput(assetID uint64, millis int64) map[string]any {
	id := strconv.FormatUint(assetID, 10)
	return map[string]any{"assetId": id, "id": id, "mediaType": "video", "createdAt": millis}
}

// readSavedImportTimeline treats an episode without saved edits as an ordinary storyboard import.
func readSavedImportTimeline(ctx context.Context, tx repository.DramaTx, user, episode uint64) (*episodeTimeline, error) {
	row, err := tx.Timeline(ctx, user, episode)
	if errors.Is(err, repository.ErrNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	timeline := &episodeTimeline{row: row}
	return timeline, decodeTimelineRow(row, timeline)
}
