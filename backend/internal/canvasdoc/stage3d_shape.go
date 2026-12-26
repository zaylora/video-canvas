package canvasdoc

import (
	"encoding/json"
	"math"
	"strconv"
	"strings"
	"unicode/utf8"
)

// Stage3D 舞台数据的校验上限，仅用于验证存档，不改写原始舞台。
const (
	Stage3DMaxBytes     = 512 * 1024
	stage3DMaxActors    = 8
	stage3DMaxCameras   = 6
	stage3DMaxProps     = 30
	stage3DMaxSnapshots = 24
	stage3DMaxKeys      = 2000
	stage3DMaxText      = 64000
	stage3DMaxField     = 128
	stage3DMinAspect    = 0.05
	stage3DMaxAspect    = 20
)

var stage3DPosePresets = map[string]bool{
	"idle": true, "walk": true, "run": true, "sit": true, "dialogue": true, "action": true,
	"crouch": true, "point": true, "stand": true, "talk": true, "armsCrossed": true,
	"wave": true, "raiseHand": true, "lookBack": true, "lying": true,
}

var stage3DLegacyPoses = map[string]bool{
	"stand": true, "walk": true, "run": true, "sit": true, "crouch": true, "point": true,
	"armsCrossed": true, "wave": true, "talk": true, "raiseHand": true, "lookBack": true,
	"lying": true,
}

var stage3DFigureModels = map[string]bool{"male": true, "female": true}

var stage3DPropKinds = map[string]bool{
	"box": true, "cylinder": true, "sphere": true, "plane": true,
	"table": true, "chair": true, "sofa": true, "bed": true, "cabinet": true, "door": true,
	"wall": true, "stairs": true, "car": true, "tree": true,
	"floor": true, "desk": true, "pillar": true, "arch": true, "glb": true,
}

var stage3DCameraAspects = map[string]bool{
	"16:9": true, "9:16": true, "1:1": true, "4:3": true, "21:9": true,
}

var stage3DLightingPresets = map[string]bool{"studio": true, "cyber": true, "golden": true}

var stage3DCameraEasings = map[string]bool{"easeInOut": true, "linear": true}

var stage3DKeyEases = map[string]bool{"smooth": true, "linear": true}

var stage3DPoseJointFields = []string{
	"headYaw", "headPitch", "torsoLean", "leftArmRaise", "rightArmRaise",
	"leftElbow", "rightElbow", "leftLegSwing", "rightLegSwing",
}

// ValidStage3D 校验升级后的完整 v2 舞台对象：版本、字段白名单、范围、数量、引用与唯一性。
// 未知版本、损坏结构、URL/相对路径素材字段与越界数据都在这里拒绝；外发只允许可完整校验的 v2，
// 旧版本的原文仍留在原画布中。
func ValidStage3D(value any) bool {
	object, ok := value.(map[string]any)
	if !ok || object == nil || !stage3DNumberIn(object["version"], 2, 2) {
		return false
	}
	if !stage3DObjectFields(object,
		"activeCameraId presetId lightingPreset startCameraId endCameraId cameraMoveEasing scenePrompt glbAssetId backdropAssetId",
		"version duration keyLightAngle ambientIntensity", "showGrid",
		"actors cameras props snapshots thumb") {
		return false
	}
	if !stage3DRequired(object, "duration", "activeCameraId", "actors", "cameras", "props") ||
		!stage3DNumberIn(object["duration"], 1, 15) || !stage3DSceneOptions(object) {
		return false
	}
	return stage3DCollections(object)
}

func stage3DCollections(object map[string]any) bool {
	actorIDs, ok := stage3DRowIDs(object["actors"], stage3DMaxActors, validStage3DActor)
	if !ok {
		return false
	}
	cameraIDs, ok := stage3DRowIDs(object["cameras"], stage3DMaxCameras, validStage3DCamera)
	if !ok {
		return false
	}
	if _, ok := stage3DRowIDs(object["props"], stage3DMaxProps, validStage3DProp); !ok {
		return false
	}
	if snapshots := object["snapshots"]; snapshots != nil &&
		!stage3DList(snapshots, stage3DMaxSnapshots, stage3DSnapshotValidator(cameraIDs)) {
		return false
	}
	if thumb := object["thumb"]; thumb != nil {
		ref, ok := thumb.(map[string]any)
		if !ok || !stage3DObjectFields(ref, "assetId url", "", "", "") || !stage3DAssetID(ref["assetId"]) {
			return false
		}
		if url, exists := ref["url"]; exists {
			text, ok := url.(string)
			if !ok || text == "" || strings.ContainsRune(text, 0) || len(text) > stage3DMaxText ||
				strings.Contains(text, "://") || strings.HasPrefix(text, "//") ||
				strings.HasPrefix(text, "data:") || strings.HasPrefix(text, "blob:") {
				return false
			}
		}
	}
	return validStage3DReferences(object, actorIDs, cameraIDs)
}

func stage3DSceneOptions(object map[string]any) bool {
	if active, ok := object["activeCameraId"].(string); !ok || (active != "" && !validStage3DRecordID(active)) {
		return false
	}
	if !stage3DOptionalText(object["presetId"], stage3DMaxField) ||
		!stage3DOptionalText(object["scenePrompt"], stage3DMaxText) ||
		!stage3DOptionalEnum(object["cameraMoveEasing"], stage3DCameraEasings) ||
		!stage3DOptionalEnum(object["lightingPreset"], stage3DLightingPresets) ||
		!stage3DOptionalAssetID(object["glbAssetId"]) || !stage3DOptionalAssetID(object["backdropAssetId"]) {
		return false
	}
	if object["showGrid"] != nil {
		if _, ok := object["showGrid"].(bool); !ok {
			return false
		}
	}
	return true
}

func validStage3DReferences(object map[string]any, actorIDs, cameraIDs map[string]bool) bool {
	active, _ := object["activeCameraId"].(string)
	if active != "" && !cameraIDs[active] {
		return false
	}
	for _, key := range []string{"startCameraId", "endCameraId"} {
		if raw := object[key]; raw != nil {
			id, ok := raw.(string)
			if !ok || !cameraIDs[id] {
				return false
			}
		}
	}
	cameras, _ := object["cameras"].([]any)
	for _, item := range cameras {
		camera, _ := item.(map[string]any)
		lookAt, _ := camera["lookAt"].(string)
		if lookAt != "" && !actorIDs[lookAt] {
			return false
		}
	}
	return true
}

func validStage3DActor(row map[string]any) bool {
	if row == nil || !validStage3DRecordID(stage3DString(row["id"])) ||
		!stage3DRequired(row, "label", "color", "position", "rotationY", "height", "posePreset", "figureModel") ||
		!stage3DObjectFields(row, "id label color posePreset legacyPose figureModel",
			"rotationY height uniformScale", "visible locked", "position rotation scale poseJoints keys") {
		return false
	}
	if !stage3DVec3(row["position"], false) {
		return false
	}
	if raw := row["rotation"]; raw != nil && !stage3DVec3(raw, false) {
		return false
	}
	if raw := row["scale"]; raw != nil && !stage3DVec3(raw, true) {
		return false
	}
	if !stage3DText(row["label"], 128) || !stage3DText(row["color"], 64) ||
		!stage3DOptionalEnum(row["posePreset"], stage3DPosePresets) ||
		!stage3DOptionalEnum(row["legacyPose"], stage3DLegacyPoses) ||
		!stage3DOptionalEnum(row["figureModel"], stage3DFigureModels) {
		return false
	}
	if raw := row["uniformScale"]; raw != nil && !stage3DNumberIn(raw, 0.01, 100) {
		return false
	}
	if raw := row["poseJoints"]; raw != nil && !validStage3DPoseJoints(raw) {
		return false
	}
	if raw := row["keys"]; raw != nil && !stage3DList(raw, stage3DMaxKeys, validStage3DCharacterKey) {
		return false
	}
	return true
}

func validStage3DPoseJoints(value any) bool {
	joints, ok := value.(map[string]any)
	return ok && stage3DObjectFields(joints, "", strings.Join(stage3DPoseJointFields, " "), "", "")
}

func validStage3DCharacterKey(key map[string]any) bool {
	if key == nil || !stage3DObjectFields(key, "ease", "x z yaw t", "", "") ||
		!stage3DRequired(key, "x", "z", "yaw", "t", "ease") {
		return false
	}
	return stage3DOptionalEnum(key["ease"], stage3DKeyEases) && stage3DNumberIn(key["t"], 0, 1e6)
}

func validStage3DCamera(row map[string]any) bool {
	if row == nil || !validStage3DRecordID(stage3DString(row["id"])) ||
		!stage3DRequired(row, "label", "position", "target", "fov", "aspectRatio") ||
		!stage3DObjectFields(row, "id label lookAt aspectRatio shotPreset linkedNodeId lastCaptureAssetId",
			"fov aspectRatio focalLengthMm", "", "position target keys") {
		return false
	}
	if !stage3DVec3(row["position"], false) || !stage3DVec3(row["target"], false) ||
		!stage3DNumberIn(row["fov"], 10, 120) || !validStage3DAspect(row["aspectRatio"]) {
		return false
	}
	if !stage3DText(row["label"], 128) {
		return false
	}
	if lookAt := row["lookAt"]; lookAt != nil && !validStage3DRecordID(stage3DString(lookAt)) {
		return false
	}
	if focal := row["focalLengthMm"]; focal != nil && !stage3DNumberIn(focal, 0.01, 1e6) {
		return false
	}
	if !stage3DOptionalText(row["shotPreset"], stage3DMaxField) ||
		!stage3DOptionalText(row["linkedNodeId"], stage3DMaxField) ||
		!stage3DOptionalAssetID(row["lastCaptureAssetId"]) {
		return false
	}
	// 早期编辑器省略了静态机位的空轨道。只兼容字段缺失，显式 null 和坏帧仍然拒绝。
	keys, exists := row["keys"]
	return !exists || stage3DList(keys, stage3DMaxKeys, validStage3DCameraKey)
}

func validStage3DCameraKey(key map[string]any) bool {
	if key == nil || !stage3DObjectFields(key, "ease", "x y z yaw pitch fov t", "", "") ||
		!stage3DRequired(key, "x", "y", "z", "yaw", "pitch", "fov", "t", "ease") {
		return false
	}
	return stage3DOptionalEnum(key["ease"], stage3DKeyEases) &&
		stage3DNumberIn(key["fov"], 1, 180) && stage3DNumberIn(key["t"], 0, 1e6)
}

func validStage3DProp(row map[string]any) bool {
	if row == nil || !validStage3DRecordID(stage3DString(row["id"])) ||
		!stage3DRequired(row, "label", "kind", "position", "rotation", "size", "color") ||
		!stage3DObjectFields(row, "id label kind color glbAssetId", "", "visible locked",
			"position rotation size scale") {
		return false
	}
	kind, _ := row["kind"].(string)
	if !stage3DPropKinds[kind] || !stage3DText(row["label"], 128) || !stage3DText(row["color"], 64) {
		return false
	}
	if !stage3DVec3(row["position"], false) || !stage3DVec3(row["rotation"], false) ||
		!stage3DVec3(row["size"], true) {
		return false
	}
	if raw := row["scale"]; raw != nil && !stage3DVec3(raw, true) {
		return false
	}
	return stage3DOptionalAssetID(row["glbAssetId"])
}

func stage3DSnapshotValidator(cameraIDs map[string]bool) func(map[string]any) bool {
	return func(row map[string]any) bool {
		if row == nil || !validStage3DRecordID(stage3DString(row["id"])) ||
			!stage3DRequired(row, "cameraId", "label", "assetId", "createdAt") ||
			!stage3DObjectFields(row, "id cameraId label assetId createdAt", "", "", "") {
			return false
		}
		cameraID := stage3DString(row["cameraId"])
		if !validStage3DRecordID(cameraID) || !cameraIDs[cameraID] {
			return false
		}
		createdAt, ok := row["createdAt"].(string)
		return ok && createdAt != "" && utf8.RuneCountInString(createdAt) <= 64 &&
			!strings.ContainsRune(createdAt, 0) && stage3DText(row["label"], 128) &&
			stage3DAssetID(row["assetId"])
	}
}

func stage3DRowIDs(raw any, limit int, valid func(map[string]any) bool) (map[string]bool, bool) {
	items, ok := raw.([]any)
	if !ok || len(items) > limit {
		return nil, false
	}
	ids := make(map[string]bool, len(items))
	for _, item := range items {
		row, _ := item.(map[string]any)
		if !valid(row) {
			return nil, false
		}
		id := stage3DString(row["id"])
		if ids[id] {
			return nil, false
		}
		ids[id] = true
	}
	return ids, true
}

func stage3DList(raw any, limit int, valid func(map[string]any) bool) bool {
	items, ok := raw.([]any)
	if !ok || len(items) > limit {
		return false
	}
	for _, item := range items {
		row, _ := item.(map[string]any)
		if !valid(row) {
			return false
		}
	}
	return true
}

// stage3DObjectFields 逐字段检查类型白名单与允许的嵌套字段。
func stage3DObjectFields(object map[string]any, text, numbers, toggles, nested string) bool {
	if object == nil {
		return false
	}
	for key, value := range object {
		if !stage3DFieldAllowed(key, value, text, numbers, toggles) && !stage3DHasKey(nested, key) {
			return false
		}
	}
	return true
}

func stage3DFieldAllowed(key string, value any, text, numbers, toggles string) bool {
	switch typed := value.(type) {
	case string:
		return stage3DHasKey(text, key) && !strings.ContainsRune(typed, 0) &&
			utf8.RuneCountInString(typed) <= stage3DMaxText
	case json.Number:
		number, err := typed.Float64()
		return err == nil && number >= -1e6 && number <= 1e6 && stage3DHasKey(numbers, key)
	case float64:
		return !math.IsNaN(typed) && !math.IsInf(typed, 0) && typed >= -1e6 && typed <= 1e6 &&
			stage3DHasKey(numbers, key)
	case bool:
		return stage3DHasKey(toggles, key)
	default:
		return false
	}
}

func stage3DHasKey(names, key string) bool {
	return key != "" && !strings.ContainsRune(key, ' ') && strings.Contains(" "+names+" ", " "+key+" ")
}

func stage3DRequired(object map[string]any, names ...string) bool {
	for _, name := range names {
		if value, exists := object[name]; !exists || value == nil {
			return false
		}
	}
	return true
}

func stage3DNumber(value any) (float64, bool) {
	switch typed := value.(type) {
	case json.Number:
		number, err := typed.Float64()
		return number, err == nil && !math.IsNaN(number) && !math.IsInf(number, 0)
	case float64:
		return typed, !math.IsNaN(typed) && !math.IsInf(typed, 0)
	default:
		return 0, false
	}
}

func stage3DNumberIn(value any, lower, upper float64) bool {
	number, ok := stage3DNumber(value)
	return ok && number >= lower && number <= upper
}

func stage3DVec3(value any, positive bool) bool {
	vec, ok := value.([]any)
	if !ok || len(vec) != 3 {
		return false
	}
	for _, item := range vec {
		number, ok := stage3DNumber(item)
		if !ok || number > 1e6 || number < -1e6 || (positive && number <= 0) {
			return false
		}
	}
	return true
}

func stage3DText(value any, limit int) bool {
	text, ok := value.(string)
	return ok && !strings.ContainsRune(text, 0) && utf8.RuneCountInString(text) <= limit
}

func stage3DOptionalText(value any, limit int) bool {
	return value == nil || stage3DText(value, limit)
}

func stage3DOptionalEnum(value any, allowed map[string]bool) bool {
	if value == nil {
		return true
	}
	text, ok := value.(string)
	return ok && allowed[text]
}

func validStage3DRecordID(value string) bool {
	return value != "" && utf8.RuneCountInString(value) <= 128 && !strings.ContainsRune(value, 0)
}

func stage3DString(value any) string {
	text, _ := value.(string)
	return text
}

func stage3DAssetID(value any) bool {
	text, ok := value.(string)
	if !ok || text == "" || len(text) > 20 {
		return false
	}
	id, err := strconv.ParseUint(text, 10, 64)
	return err == nil && id > 0 && strconv.FormatUint(id, 10) == text
}

func stage3DOptionalAssetID(value any) bool {
	return value == nil || stage3DAssetID(value)
}

func validStage3DAspect(value any) bool {
	switch aspect := value.(type) {
	case string:
		if stage3DCameraAspects[aspect] {
			return true
		}
		if len(aspect) > 32 {
			return false
		}
		widthText, heightText, ok := strings.Cut(aspect, ":")
		if !ok {
			return false
		}
		width, widthErr := strconv.ParseFloat(widthText, 64)
		height, heightErr := strconv.ParseFloat(heightText, 64)
		if widthErr != nil || heightErr != nil || width <= 0 || height <= 0 || math.IsInf(width, 0) || math.IsInf(height, 0) {
			return false
		}
		ratio := width / height
		return !math.IsNaN(ratio) && ratio >= stage3DMinAspect && ratio <= stage3DMaxAspect
	case json.Number, float64:
		ratio, ok := stage3DNumber(aspect)
		return ok && ratio >= stage3DMinAspect && ratio <= stage3DMaxAspect
	default:
		return false
	}
}
