package repository

import (
	"encoding/json"
	"strconv"

	"video-canvas/internal/pkg/idcodec"
)

func scopedGenerationURL(canvasID uint64, assetID json.RawMessage) json.RawMessage {
	asset, err := strconv.ParseUint(collaborationString(assetID), 10, 64)
	if err != nil || asset == 0 {
		return json.RawMessage("null")
	}
	url, _ := json.Marshal("/api/v1/canvas-media/" + idcodec.Encode(canvasID) + "/" + idcodec.Encode(asset))
	return url
}

func projectGenerationEvent(canvasID uint64, changes []CanvasCollaborationChange) error {
	for index := range changes {
		change := &changes[index]
		if change.Kind == "node" && change.Action == "create" {
			if err := projectCollaborationCreation(canvasID, change); err != nil {
				return err
			}
		}
		fields := change.Fields
		if err := projectStructuredFields(canvasID, fields); err != nil {
			return err
		}
		delete(fields, collaborationGenerationInputField)
		delete(fields, "data.taskId")
		delete(fields, "data.error")
		if fields["data.src"] != nil {
			fields["data.src"] = scopedGenerationURL(canvasID, fields["data.assetId"])
		}
		if raw := fields["data.outputs"]; raw != nil {
			outputs, err := scopedGenerationHistory(canvasID, raw)
			if err != nil {
				return err
			}
			fields["data.outputs"] = outputs
		}
	}
	return nil
}

func projectCollaborationCreation(canvasID uint64, change *CanvasCollaborationChange) error {
	body, err := decodeCollaborationFields(change.Value, []byte(`{}`))
	if err != nil {
		return err
	}
	if body.data["src"] != nil {
		body.data["src"] = scopedGenerationURL(canvasID, body.data["assetId"])
	}
	if raw := body.data["outputs"]; raw != nil {
		outputs, err := scopedGenerationHistory(canvasID, raw)
		if err != nil {
			return err
		}
		body.data["outputs"] = outputs
	}
	for field := range collaborationStructuredKinds {
		if raw := body.get(field); raw != nil {
			projected, err := scopedStructuredValue(canvasID, field, raw)
			if err != nil {
				return err
			}
			body.set(field, projected)
		}
	}
	body.body["data"], err = json.Marshal(body.data)
	if err != nil {
		return err
	}
	change.Value, err = json.Marshal(body.body)
	return err
}

func scopedGenerationHistory(canvasID uint64, raw json.RawMessage) (json.RawMessage, error) {
	var items []map[string]json.RawMessage
	if err := json.Unmarshal(raw, &items); err != nil {
		return nil, err
	}
	projected := make([]map[string]json.RawMessage, 0, len(items))
	for _, item := range items {
		asset := item["assetId"]
		if asset == nil {
			asset = item["id"]
		}
		url := scopedGenerationURL(canvasID, asset)
		if string(url) == "null" {
			continue
		}
		safe := map[string]json.RawMessage{"src": url}
		for _, key := range []string{"id", "assetId", "mediaType", "model", "createdAt", "mediaAspect", "width", "height", "durationMs"} {
			if item[key] != nil {
				safe[key] = item[key]
			}
		}
		projected = append(projected, safe)
	}
	return json.Marshal(projected)
}
