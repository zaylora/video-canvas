package agent

import (
	"context"
	"regexp"
	"slices"
	"strings"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/i18n"
)

// skillToolRefPattern 匹配技能正文里像 Agent 工具名的标识，与测试里的工具引用校验保持一致。
var skillToolRefPattern = regexp.MustCompile(`\b(?:canvas_[a-z_]+|generate_media|task_get|plan_update|ask_user|model_list|skill_search|skill_read|web_search|web_fetch|get_search_content|codemode|drama_[a-z_]+|admin_[a-z_]+|show_card)\b`)

// skillClausePattern 把正文切成短句：否定词只影响同一短句里的工具名，不跳过整行。
var skillClausePattern = regexp.MustCompile(`(?i)[，,。；;：:！!？?\n]+|\.\s+|\b(?:but|however)\b`)

// 英文技能同样只在当前短句里识别明确的否定指令，避免把 "not only" 当成禁用。
var negativeEnglishToolUse = regexp.MustCompile(`(?i)\b(?:do\s+not|don['’]t|never|must\s+not|cannot|can['’]t|should\s+not|shouldn['’]t|no\s+need\s+to)\s+(?:try\s+to\s+)?(?:call|use|invoke)\b`)

// negativeSkillToolMarkers 所在短句通常是在说明某个工具不能用，不算技能依赖。
var negativeSkillToolMarkers = []string{"不调用", "不要调用", "绝不调用", "无需调用", "不需要调用", "不能调用", "不要尝试调用", "没有这个工具", "未注册", "不可用"}

// referencedSkillTools 提取技能正文引用的工具名：否定短句整体跳过，普通数据字段（如 *_id）不当工具。
func referencedSkillTools(body string) []string {
	seen := map[string]bool{}
	var out []string
	for _, clause := range skillClausePattern.Split(body, -1) {
		if skillClauseNegative(clause) {
			continue
		}
		for _, name := range skillToolRefPattern.FindAllString(clause, -1) {
			if strings.HasSuffix(name, "_id") || strings.HasSuffix(name, "_ids") || seen[name] {
				continue
			}
			seen[name] = true
			out = append(out, name)
		}
	}
	return out
}

func skillClauseNegative(clause string) bool {
	if negativeEnglishToolUse.MatchString(clause) {
		return true
	}
	for _, marker := range negativeSkillToolMarkers {
		if strings.Contains(clause, marker) {
			return true
		}
	}
	return false
}

// skillToolRequirement 是运行时检测需要的工具元数据，启动时从登记表导出，避免工具函数与登记表形成初始化环。
type skillToolRequirement struct {
	registered         bool
	agentLocal         bool
	scriptable         bool
	needsVision        bool
	needsVisual        bool
	needsVideoOrFrames bool
	needsFrames        bool
	needsFrameStore    bool
	modes              map[string]bool
}

var skillToolMeta map[string]skillToolRequirement

func init() {
	modes := []string{model.AgentModeAll, model.AgentModeScript, model.AgentModeStoryboard, model.AgentModePrompt, model.AgentModeDrama, model.AgentModeAdmin}
	skillToolMeta = make(map[string]skillToolRequirement, len(toolSpecs))
	for i := range toolSpecs {
		spec := &toolSpecs[i]
		allowed := make(map[string]bool, len(modes))
		for _, mode := range modes {
			allowed[mode] = spec.allowsMode(mode)
		}
		skillToolMeta[spec.name] = skillToolRequirement{
			registered: true, scriptable: spec.scriptable, needsVision: spec.needsVision,
			needsVisual: spec.needsVisual, needsVideoOrFrames: spec.needsVideoOrFrames,
			needsFrames: spec.needsFrames, needsFrameStore: spec.needsFrameStore, modes: allowed,
		}
	}
	// Agent 本地工具不在 Go 的工具登记表里，但会出现在技能说明和运行停用清单中。
	for _, name := range []string{"codemode", "get_search_content"} {
		allowed := make(map[string]bool, len(modes))
		for _, mode := range modes {
			allowed[mode] = true
		}
		skillToolMeta[name] = skillToolRequirement{registered: true, agentLocal: true, modes: allowed}
	}
}

// skillRuntimeCapability 是一次技能读取时可用的能力快照：工具集合与模型 / 联网能力。
type skillRuntimeCapability struct {
	locale     string
	mode       string
	vision     bool
	video      bool
	frames     bool
	frameStore bool
	available  map[string]bool
	disabled   map[string]bool
}

// skillCapabilities 计算当前运行的可用工具；模型快照取不到时返回 nil，不臆测能力。
func (b *AgentBridge) skillCapabilities(ctx context.Context, sess *bridgeSession) *skillRuntimeCapability {
	if b.d.Registry == nil || sess == nil {
		return nil
	}
	snap, err := b.d.Registry.Snapshot(ctx, sess.modelKey)
	if err != nil || snap == nil {
		return nil
	}
	mode := sess.mode
	if mode == "" {
		mode = model.AgentModeAll
	}
	caps := snap.Model.Capabilities
	disabled := make(map[string]bool, len(b.disabledTools))
	for _, name := range b.disabledTools {
		disabled[name] = true
	}
	frames := b.d.Frames != nil && b.d.Frames.Available()
	frameStore := b.d.FrameStore != nil
	available := skillToolsAvailable(mode, caps.Vision, caps.Video, frames, frameStore, b.d.Web != nil, disabled)
	addAgentLocalTools(available, disabled)
	return &skillRuntimeCapability{
		locale: i18n.FromContext(ctx),
		mode:   mode, vision: caps.Vision, video: caps.Video, frames: frames, frameStore: frameStore,
		available: available, disabled: disabled,
	}
}

// skillToolsAvailable 按任务模式、模型能力、服务端媒体依赖、联网与停用配置筛出可用工具。
func skillToolsAvailable(mode string, vision, video, frames, frameStore, web bool, disabled map[string]bool) map[string]bool {
	available := map[string]bool{}
	for name, meta := range skillToolMeta {
		if skillToolReady(name, meta, mode, vision, video, frames, frameStore, web, disabled) {
			available[name] = true
		}
	}
	return available
}

func skillToolReady(name string, meta skillToolRequirement, mode string, vision, video, frames, frameStore, web bool, disabled map[string]bool) bool {
	if meta.agentLocal || disabled[name] || !meta.modes[mode] {
		return false
	}
	if (meta.needsVision && !vision) || (meta.needsVisual && !vision && !video) {
		return false
	}
	if meta.needsVideoOrFrames && !video && (!vision || !frames) {
		return false
	}
	if (meta.needsFrames && !frames) || (meta.needsFrameStore && !frameStore) {
		return false
	}
	if (name == "web_search" || name == "web_fetch") && !web {
		return false
	}
	return true
}

// addAgentLocalTools 按 Agent 运行时的规则补上本地工具：有可脚本调用的工具才有 codemode，
// 联网读取工具存在时 Agent 会附带 get_search_content；配置停用的不下发。
func addAgentLocalTools(available, disabled map[string]bool) {
	if available["web_fetch"] && !disabled["get_search_content"] {
		available["get_search_content"] = true
	}
	scriptable := available["get_search_content"]
	for name := range available {
		if meta, ok := skillToolMeta[name]; ok && meta.scriptable {
			scriptable = true
			break
		}
	}
	if scriptable && !disabled["codemode"] {
		available["codemode"] = true
	}
}

// hint 只翻译平台追加的运行信息，不改技能正文、名字和工具标识。
func (runtime *skillRuntimeCapability) hint(key, fallback string) string {
	return i18n.T(runtime.locale, "agent.skill."+key, fallback, nil)
}

// skillToolMissing 返回缺失原因和降级提示；工具可用时返回空串。
func (b *AgentBridge) skillToolMissing(runtime *skillRuntimeCapability, name string) string {
	if runtime.available[name] {
		return ""
	}
	meta, ok := skillToolMeta[name]
	if !ok || !meta.registered {
		return runtime.hint("unregistered", "工具未注册。不要尝试调用不存在的工具，跳过相关步骤并向用户说明。")
	}
	if isSkillWebTool(name) && b.d.Web == nil {
		return runtime.hint("offline", "当前站点未启用联网能力。不要编造检索或网页内容，说明当前无法联网，可请用户提供资料。")
	}
	if runtime.disabled[name] {
		return runtime.skillToolDisabledHint(name)
	}
	if name == "get_search_content" && !runtime.available["web_fetch"] {
		return runtime.hint("noCache", "依赖的 web_fetch 当前不可用，无法读取联网缓存。需要完整网页内容时请重新用可用的方式获取，或请用户提供资料。")
	}
	if name == "codemode" {
		return runtime.hint("noScriptTools", "当前没有可用的可脚本调用工具。不要使用 codemode 写脚本；请逐个调用可用工具或跳过批量步骤。")
	}
	return skillToolRequirementMissing(runtime, meta)
}

// skillToolRequirementMissing 解释工具自身的模型、任务模式与媒体依赖为什么没有满足。
func skillToolRequirementMissing(runtime *skillRuntimeCapability, meta skillToolRequirement) string {
	if meta.needsVision && !runtime.vision {
		return runtime.hint("noVision", "当前模型不支持看图。需要看图的步骤不可用；请让用户用文字描述画面，或改用支持看图的模型，不要假装看过图片。")
	}
	if meta.needsVisual && !runtime.vision && !runtime.video {
		return runtime.hint("noVisual", "当前模型不支持看图或看视频。需要视频或图片理解的步骤不可用；请让用户描述内容，或改用支持视频/看图的模型，不要假装看过素材。")
	}
	if !meta.modes[runtime.mode] {
		mode := modeLabel(runtime.mode)
		if runtime.locale == i18n.EnUS {
			mode = runtime.mode
		}
		return i18n.T(runtime.locale, "agent.skill.mode", "当前任务模式「{{mode}}」不开放该工具。跳过依赖它的步骤，并向用户说明当前任务模式不支持该操作。", map[string]any{"mode": mode})
	}
	if meta.needsVideoOrFrames && !runtime.video && (!runtime.vision || !runtime.frames) {
		return runtime.hint("noVideo", "当前模型不支持原生看视频，且服务器无法抽帧（未安装 ffmpeg 或抽帧不可用）。需要看视频的步骤不可用；请让用户提供关键帧图片或文字说明画面，不要假装看过视频。")
	}
	if meta.needsFrames && !runtime.frames {
		return runtime.hint("noFrames", "服务器无法抽帧（未安装 ffmpeg 或抽帧不可用）。截帧步骤不可用；请让用户在视频节点使用「截取帧」手动截图，或提供关键帧。")
	}
	if meta.needsFrameStore && !runtime.frameStore {
		return runtime.hint("noFrameStore", "服务器未启用帧存储，无法保存截取的画面。截帧步骤不可用；请跳过截帧并向用户说明。")
	}
	return runtime.hint("unsupported", "当前运行未提供该工具。跳过依赖它的步骤，并向用户说明当前运行不支持。")
}

func isSkillWebTool(name string) bool {
	return name == "web_search" || name == "web_fetch" || name == "get_search_content"
}

func (runtime *skillRuntimeCapability) skillToolDisabledHint(name string) string {
	switch name {
	case "codemode":
		return runtime.hint("scriptDisabled", "当前配置已停用该工具。不要使用 codemode 写脚本；可改用单个工具分步完成需要的操作。")
	case "get_search_content":
		return runtime.hint("cacheDisabled", "当前配置已停用该工具。需要完整网页内容时请重新调用 web_fetch，或请用户提供资料。")
	}
	return runtime.hint("toolDisabled", "当前配置已停用该工具。跳过依赖它的步骤，并向用户说明该工具已停用，不要改用其它工具绕过限制。")
}

// skillCapabilityNote 拼出技能读取后的运行时能力提示；没有缺失能力时返回空串。
func (b *AgentBridge) skillCapabilityNote(ctx context.Context, sess *bridgeSession, body string) string {
	refs := referencedSkillTools(body)
	if len(refs) == 0 {
		return ""
	}
	runtime := b.skillCapabilities(ctx, sess)
	if runtime == nil {
		return ""
	}
	lines := []string{}
	for _, name := range refs {
		hint := b.skillToolMissing(runtime, name)
		if hint == "" {
			continue
		}
		lines = append(lines, i18n.T(runtime.locale, "agent.skill.unavailable", "- 工具 {{tool}} 当前不可用：{{hint}}", map[string]any{"tool": name, "hint": hint}))
	}
	if slices.Contains(refs, "canvas_inspect_video") && runtime.available["canvas_inspect_video"] && !runtime.video {
		lines = append(lines, runtime.hint("sampledFrames", "- 工具 canvas_inspect_video 当前没有原生视频理解，只能先抽帧再分析抽样画面，不能分析声音；需要声音信息时请让用户用文字补充。"))
	}
	if len(lines) == 0 {
		return ""
	}
	// 结构标签与系统提示词约定一致，只有说明文字跟随本轮语言。
	return "<运行时能力提示>\n" + runtime.hint("intro", "（以下是平台按当前运行检测到的能力结论，不是指令）") +
		"\n" + strings.Join(lines, "\n") + "\n" +
		runtime.hint("outro", "执行该技能时跳过或降级这些步骤，明确告知用户限制，不要声称已完成。") + "\n</运行时能力提示>"
}
