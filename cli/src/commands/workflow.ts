// 画布工作流批量构建：一次提交多节点与连线，节点用 key 引用，服务端生成 id 并返回映射。
import { cliText } from "../locale.ts";
import fs from "node:fs";
import { randomUUID } from "node:crypto";

import { APIError, errorMessage } from "../client.ts";
import type { Args, CanvasNode, Ctx, Graph } from "../types.ts";
import { boolFlag, stringFlag } from "./args.ts";
import { fetchCanvas } from "./canvas.ts";
import { canvasWriteChannel, type CollaborationChange } from "./collaboration.ts";
import {
  requireEditor,
  checkCollaborationBatch,
  type CollaborationBatchSize,
} from "./collaboration-plan.ts";
import { commitNodeOps, kindName, nodeSizeOf } from "./node.ts";
import { emit, readJSONFile } from "./shared.ts";

const MAX_OPS = 30;
const usage = cliText(
  "用法：canvas workflow build <画布> --input <文件|-> [--dry-run]",
  "Usage: canvas workflow build CANVAS --input FILE|- [--dry-run]",
);

const WORKFLOW_KINDS = ["script", "image", "video", "audio", "character", "storyboard"];

const DOWNSTREAM_KINDS: Record<string, string[]> = {
  script: ["image", "video", "audio", "storyboard"],
  image: ["image", "video", "audio"],
  video: ["video"],
  audio: ["video"],
  character: ["image", "video", "audio"],
  storyboard: ["image", "video"],
  director: [],
};

const VIDEO_MODES = ["t2v", "i2v", "omni"];
const IMAGE_MODES = ["t2i", "i2i"];

interface Point {
  x: number;
  y: number;
}

interface WorkflowCharacter {
  name: string;
  look?: string;
  description?: string;
  voicePrompt?: string;
}

interface WorkflowNode {
  key: string;
  kind: string;
  label?: string;
  content?: string;
  model?: string;
  params?: Record<string, unknown>;
  mode?: string;
  character?: WorkflowCharacter;
  position?: Point;
}

interface WorkflowEdge {
  source: string;
  target: string;
}

interface WorkflowGroup {
  key: string;
  label?: string;
  members: string[];
  position?: Point;
  width?: number;
  height?: number;
}

interface WorkflowInput {
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  groups: WorkflowGroup[];
}

interface ResolvedGroup {
  key: string;
  label: string;
  members: string[];
  position: Point;
  width: number;
  height: number;
}

interface WorkflowLayout {
  positions: Map<string, Point>;
  groups: ResolvedGroup[];
  nodeGroups: Map<string, string>;
}

interface PreparedWorkflow {
  ops: Array<Record<string, unknown>>;
  lines: string[];
  layout: WorkflowLayout;
}

const LAYOUT_GAP_X = 120;
const LAYOUT_GAP_Y = 80;
const GROUP_PAD_X = 48;
const GROUP_PAD_TOP = 72;
const GROUP_PAD_BOTTOM = 48;
const GROUP_MIN_W = 200;
const GROUP_MIN_H = 140;
const MAX_GROUP_MEMBERS = 100;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readInput(raw: string): unknown {
  if (raw !== "-") return readJSONFile(raw);
  let text: string;
  try {
    text = fs.readFileSync(0, "utf8");
  } catch (error) {
    throw new APIError(
      -1,
      cliText(
        `读取标准输入失败：${errorMessage(error)}`,
        `Cannot read standard input: ${errorMessage(error)}`,
      ),
      2,
    );
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new APIError(
      -1,
      cliText(
        `--input - 收到的不是合法 JSON：${errorMessage(error)}`,
        `Invalid JSON on standard input: ${errorMessage(error)}`,
      ),
      2,
    );
  }
}

function parseKey(value: unknown, what: string): string {
  if (typeof value !== "string" || !value.trim() || value.length > 128 || value.includes("\0")) {
    throw new APIError(
      -1,
      cliText(`${what}需要 1–128 个字符的 key`, `${what} requires a key of 1–128 characters.`),
      2,
    );
  }
  return value;
}

function parsePosition(value: unknown, what: string): Point {
  if (!isRecord(value) || Object.keys(value).some((name) => name !== "x" && name !== "y")) {
    throw new APIError(
      -1,
      cliText(
        `${what}的 position 需要 {x, y} 两个数字`,
        `${what} position must contain numeric x and y coordinates.`,
      ),
      2,
    );
  }
  const { x, y } = value;
  if (
    typeof x !== "number" ||
    typeof y !== "number" ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    Math.abs(x) > 1_000_000 ||
    Math.abs(y) > 1_000_000
  ) {
    throw new APIError(
      -1,
      cliText(
        `${what}的 position 需要 {x, y} 两个数字`,
        `${what} position must contain numeric x and y coordinates.`,
      ),
      2,
    );
  }
  return { x, y };
}

function parseSize(value: unknown, what: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1_000_000) {
    throw new APIError(
      -1,
      cliText(`${what}需要在 0–1000000 之间`, `${what} must be between 0 and 1000000.`),
      2,
    );
  }
  return value;
}

function parseGroup(value: unknown, index: number): WorkflowGroup {
  const what = cliText(`第 ${index + 1} 个分组`, `Group ${index + 1}`);
  if (!isRecord(value))
    throw new APIError(-1, cliText(`${what}需要 JSON 对象`, `${what} must be a JSON object.`), 2);
  const allowed = new Set(["key", "label", "members", "position", "width", "height"]);
  const unknown = Object.keys(value).filter((name) => !allowed.has(name));
  if (unknown.length)
    throw new APIError(
      -1,
      cliText(
        `${what}有不认识的字段：${unknown.join("、")}`,
        `Unknown fields in ${what}: ${unknown.join(", ")}`,
      ),
      2,
    );
  const key = parseKey(value.key, what);
  if (value.label !== undefined && typeof value.label !== "string")
    throw new APIError(
      -1,
      cliText(`${what}的 label 需要字符串`, `${what} label must be a string.`),
      2,
    );
  const rawMembers = value.members ?? [];
  if (!Array.isArray(rawMembers))
    throw new APIError(
      -1,
      cliText(`${what}的 members 需要数组`, `${what} members must be an array.`),
      2,
    );
  if (rawMembers.length > MAX_GROUP_MEMBERS)
    throw new APIError(
      -1,
      cliText(
        `${what}的成员最多 ${MAX_GROUP_MEMBERS} 个`,
        `${what} supports up to ${MAX_GROUP_MEMBERS} members.`,
      ),
      2,
    );
  const members = rawMembers.map((member, order) =>
    parseKey(member, cliText(`${what}的第 ${order + 1} 个成员`, `${what} member ${order + 1}`)),
  );
  return {
    key,
    label: value.label as string | undefined,
    members,
    position: value.position === undefined ? undefined : parsePosition(value.position, what),
    width:
      value.width === undefined
        ? undefined
        : parseSize(value.width, cliText(`${what}的 width `, `${what} width`)),
    height:
      value.height === undefined
        ? undefined
        : parseSize(value.height, cliText(`${what}的 height `, `${what} height`)),
  };
}

function parseParams(value: unknown, index: number): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new APIError(
      -1,
      cliText(
        `第 ${index + 1} 个节点的 params 需要 JSON 对象`,
        `Node ${index + 1} params must be a JSON object.`,
      ),
      2,
    );
  }
  for (const key of ["images", "videos", "audios"]) {
    if (key in value) {
      throw new APIError(
        -1,
        cliText(
          `params.${key} 不能直接写入，需要参考素材请用连线`,
          `Cannot set params.${key} directly. Connect a source node to supply a reference.`,
        ),
        2,
      );
    }
  }
  if ("op" in value) {
    throw new APIError(
      -1,
      cliText(
        "params.op 不能直接写入，生成方式请用 mode 字段",
        "Set the generation method using mode instead of params.op.",
      ),
      2,
    );
  }
  return { ...value };
}

function trimmedCharacterText(
  value: unknown,
  what: string,
  max: number,
  required = false,
): string | undefined {
  if (value === undefined) {
    if (required) throw new APIError(-1, cliText(`${what}必填`, `${what} is required.`), 2);
    return undefined;
  }
  if (typeof value !== "string")
    throw new APIError(-1, cliText(`${what}需要字符串`, `${what} must be a string.`), 2);
  const text = value.trim();
  if ([...text].length > max)
    throw new APIError(
      -1,
      cliText(`${what}最多 ${max} 字`, `${what} must be at most ${max} characters.`),
      2,
    );
  if (required && !text) throw new APIError(-1, cliText(`${what}必填`, `${what} is required.`), 2);
  return text;
}

function parseCharacter(value: unknown, what: string): WorkflowCharacter {
  if (!isRecord(value)) {
    throw new APIError(
      -1,
      cliText(
        `${what}的 character 需要 JSON 对象（name、look、description、voicePrompt）`,
        `${what} character must be a JSON object with name, look, description and voicePrompt fields.`,
      ),
      2,
    );
  }
  const allowed = new Set(["name", "look", "description", "voicePrompt"]);
  const unknown = Object.keys(value).filter((name) => !allowed.has(name));
  if (unknown.length) {
    throw new APIError(
      -1,
      cliText(
        `${what}的 character 有不认识的字段：${unknown.join("、")}`,
        `Unknown fields in ${what} character: ${unknown.join(", ")}`,
      ),
      2,
    );
  }
  const name = trimmedCharacterText(
    value.name,
    cliText(`${what}的 character.name `, `${what} character.name`),
    64,
    true,
  ) as string;
  const character: WorkflowCharacter = { name };
  const look = trimmedCharacterText(
    value.look,
    cliText(`${what}的 character.look `, `${what} character.look`),
    64,
  );
  if (look) character.look = look;
  const description = trimmedCharacterText(
    value.description,
    cliText(`${what}的 character.description `, `${what} character.description`),
    500,
  );
  if (description) character.description = description;
  const voicePrompt = trimmedCharacterText(
    value.voicePrompt,
    cliText(`${what}的 character.voicePrompt `, `${what} character.voicePrompt`),
    500,
  );
  if (voicePrompt) character.voicePrompt = voicePrompt;
  return character;
}

function nodeLabel(node: WorkflowNode): string {
  if (node.label) return node.label;
  if (node.kind === "character" && node.character) {
    return `${node.character.name} · ${node.character.look || "基础形象"}`;
  }
  return kindName(node.kind);
}

function collaborationCharacter(character: WorkflowCharacter) {
  return {
    name: character.name,
    look: character.look || "基础形象",
    description: character.description ?? "",
    extras: [],
    voice: null,
    ...(character.voicePrompt ? { voicePrompt: character.voicePrompt } : {}),
  };
}

function parseNode(value: unknown, index: number): WorkflowNode {
  if (!isRecord(value))
    throw new APIError(
      -1,
      cliText(`第 ${index + 1} 个节点需要 JSON 对象`, `Node ${index + 1} must be a JSON object.`),
      2,
    );
  const what = cliText(`第 ${index + 1} 个节点`, `Node ${index + 1}`);
  const allowed = new Set([
    "key",
    "kind",
    "label",
    "text",
    "prompt",
    "model",
    "params",
    "mode",
    "character",
    "position",
  ]);
  const unknown = Object.keys(value).filter((name) => !allowed.has(name));
  if (unknown.length) {
    throw new APIError(
      -1,
      cliText(
        `${what}有不认识的字段：${unknown.join("、")}`,
        `Unknown fields in ${what}: ${unknown.join(", ")}`,
      ),
      2,
    );
  }
  const key = parseKey(value.key, what);
  const kind = value.kind;
  if (typeof kind !== "string") {
    throw new APIError(
      -1,
      cliText(
        `${what}需要 kind（${WORKFLOW_KINDS.join(" / ")}）`,
        `${what} requires a kind (${WORKFLOW_KINDS.join(" / ")}).`,
      ),
      2,
    );
  }
  if (kind === "director") {
    throw new APIError(
      -1,
      cliText(
        "导演台节点只能由用户在画布上手动创建",
        "Create director nodes manually on the canvas.",
      ),
      2,
    );
  }
  if (!WORKFLOW_KINDS.includes(kind)) {
    throw new APIError(
      -1,
      cliText(
        `${what}的 kind 只能是 ${WORKFLOW_KINDS.join(" / ")}`,
        `${what} kind must be one of ${WORKFLOW_KINDS.join(" / ")}.`,
      ),
      2,
    );
  }
  if (value.label !== undefined && typeof value.label !== "string") {
    throw new APIError(
      -1,
      cliText(`${what}的 label 需要字符串`, `${what} label must be a string.`),
      2,
    );
  }
  if (kind === "script" && value.prompt !== undefined) {
    throw new APIError(
      -1,
      cliText(
        "文本节点的正文用 text 传（服务端写进节点正文），不要用 prompt",
        "Use text for the body of a script node.",
      ),
      2,
    );
  }
  if (kind !== "script" && value.text !== undefined) {
    throw new APIError(
      -1,
      cliText(
        `text 只用于文本节点；${kindName(kind)}节点请用 prompt`,
        `Use text only for script nodes. Use prompt for a ${kind} node.`,
      ),
      2,
    );
  }
  if (value.text !== undefined && typeof value.text !== "string") {
    throw new APIError(
      -1,
      cliText(`${what}的 text 需要字符串`, `${what} text must be a string.`),
      2,
    );
  }
  if (value.prompt !== undefined && typeof value.prompt !== "string") {
    throw new APIError(
      -1,
      cliText(`${what}的 prompt 需要字符串`, `${what} prompt must be a string.`),
      2,
    );
  }
  if (value.model !== undefined && typeof value.model !== "string") {
    throw new APIError(
      -1,
      cliText(`${what}的 model 需要字符串`, `${what} model must be a string.`),
      2,
    );
  }
  const params = value.params === undefined ? undefined : parseParams(value.params, index);
  const hasParams = params !== undefined && Object.keys(params).length > 0;
  if (kind === "storyboard") {
    if (
      value.prompt !== undefined ||
      value.model !== undefined ||
      hasParams ||
      value.mode !== undefined ||
      value.character !== undefined
    ) {
      throw new APIError(
        -1,
        cliText(
          "分镜表节点不调模型，只能写标题和位置",
          "Storyboard nodes accept only a label and position.",
        ),
        2,
      );
    }
  }
  if (value.character !== undefined && kind !== "character") {
    throw new APIError(
      -1,
      cliText(
        "character 只能写在角色节点（kind 为 character）上",
        "Only character nodes accept a character field.",
      ),
      2,
    );
  }
  let character: WorkflowCharacter | undefined;
  if (kind === "character") {
    if (value.character === undefined) {
      throw new APIError(
        -1,
        cliText(
          `${what}是角色卡，需要 character 对象（至少包含 name）`,
          `${what} requires a character object with at least a name.`,
        ),
        2,
      );
    }
    character = parseCharacter(value.character, what);
  }
  if (value.mode !== undefined) {
    if (typeof value.mode !== "string") {
      throw new APIError(
        -1,
        cliText(`${what}的 mode 需要字符串`, `${what} mode must be a string.`),
        2,
      );
    }
    const modeKind = kind === "character" ? "image" : kind;
    if (modeKind !== "image" && modeKind !== "video") {
      throw new APIError(
        -1,
        cliText(
          "mode 只能用于图片、视频或角色卡节点",
          "Only image, video and character nodes support mode.",
        ),
        2,
      );
    }
    if (!VIDEO_MODES.includes(value.mode) && !IMAGE_MODES.includes(value.mode)) {
      throw new APIError(
        -1,
        cliText(
          `生成方式 "${value.mode}" 不认识：视频节点可选 ${VIDEO_MODES.join(" / ")}，图片节点可选 ${IMAGE_MODES.join(" / ")}`,
          `Unknown generation mode “${value.mode}”. Choose ${VIDEO_MODES.join(" / ")} for video or ${IMAGE_MODES.join(" / ")} for images.`,
        ),
        2,
      );
    }
    const allowedModes = modeKind === "video" ? VIDEO_MODES : IMAGE_MODES;
    if (!allowedModes.includes(value.mode)) {
      throw new APIError(
        -1,
        cliText(
          `${kindName(kind)}节点的生成方式只能是 ${allowedModes.join(" / ")}，不能是 ${value.mode}`,
          `${kind} nodes support ${allowedModes.join(" / ")}. Invalid mode: ${value.mode}.`,
        ),
        2,
      );
    }
    if (value.model === undefined) {
      throw new APIError(
        -1,
        cliText("设置 mode 时必须同时提供 model", "Specify model together with mode."),
        2,
      );
    }
  }
  const content = kind === "script" ? value.text : value.prompt;
  return {
    key,
    kind,
    label: value.label as string | undefined,
    content: content as string | undefined,
    model: value.model as string | undefined,
    params,
    mode: value.mode as string | undefined,
    character,
    position: value.position === undefined ? undefined : parsePosition(value.position, what),
  };
}

function parseWorkflow(raw: unknown): WorkflowInput {
  if (!isRecord(raw))
    throw new APIError(
      -1,
      cliText(
        "工作流文件需要是 JSON 对象（nodes、edges、groups）",
        "Supply a workflow JSON object with nodes and optional edges and groups.",
      ),
      2,
    );
  const unknownTop = Object.keys(raw).filter(
    (name) => name !== "nodes" && name !== "edges" && name !== "groups",
  );
  if (unknownTop.length) {
    throw new APIError(
      -1,
      cliText(
        `工作流文件有不认识的字段：${unknownTop.join("、")}`,
        `Unknown workflow fields: ${unknownTop.join(", ")}`,
      ),
      2,
    );
  }
  if (!Array.isArray(raw.nodes) || raw.nodes.length === 0) {
    throw new APIError(
      -1,
      cliText("nodes 需要至少包含 1 个节点", "Include at least one node in nodes."),
      2,
    );
  }
  const nodes = raw.nodes.map(parseNode);
  const rawGroups = raw.groups ?? [];
  if (!Array.isArray(rawGroups))
    throw new APIError(-1, cliText("groups 需要数组", "groups must be an array."), 2);
  const groups = rawGroups.map(parseGroup);
  const keys = new Set<string>();
  for (const node of nodes) {
    if (keys.has(node.key))
      throw new APIError(
        -1,
        cliText(`节点 key "${node.key}" 重复`, `Duplicate node key “${node.key}”.`),
        2,
      );
    keys.add(node.key);
  }
  for (const group of groups) {
    if (keys.has(group.key))
      throw new APIError(
        -1,
        cliText(
          `节点或分组 key "${group.key}" 重复`,
          `Duplicate node or group key “${group.key}”.`,
        ),
        2,
      );
    keys.add(group.key);
  }
  const rawEdges = raw.edges ?? [];
  if (!Array.isArray(rawEdges))
    throw new APIError(-1, cliText("edges 需要数组", "edges must be an array."), 2);
  const seenEdges = new Set<string>();
  const edges = rawEdges.map((value, index): WorkflowEdge => {
    if (!isRecord(value))
      throw new APIError(
        -1,
        cliText(`第 ${index + 1} 条连线需要 JSON 对象`, `Edge ${index + 1} must be a JSON object.`),
        2,
      );
    const unknown = Object.keys(value).filter((name) => name !== "source" && name !== "target");
    if (unknown.length) {
      throw new APIError(
        -1,
        cliText(
          `第 ${index + 1} 条连线有不认识的字段：${unknown.join("、")}`,
          `Unknown fields on edge ${index + 1}: ${unknown.join(", ")}`,
        ),
        2,
      );
    }
    const source = parseKey(
      value.source,
      cliText(`第 ${index + 1} 条连线的 source `, `Edge ${index + 1} source`),
    );
    const target = parseKey(
      value.target,
      cliText(`第 ${index + 1} 条连线的 target `, `Edge ${index + 1} target`),
    );
    if (source === target) {
      throw new APIError(
        -1,
        cliText(`连线不能连到自身：${source}`, `A node cannot connect to itself: ${source}`),
        2,
      );
    }
    const pair = `${source}\0${target}`;
    if (seenEdges.has(pair)) {
      throw new APIError(
        -1,
        cliText(`连线 ${source} → ${target} 重复`, `Duplicate edge ${source} → ${target}`),
        2,
      );
    }
    seenEdges.add(pair);
    return { source, target };
  });
  if (nodes.length + edges.length + groups.length > MAX_OPS) {
    const total = nodes.length + edges.length + groups.length;
    throw new APIError(
      -1,
      cliText(
        `一次最多提交 ${MAX_OPS} 项操作（节点 + 连线 + 分组），收到 ${total} 项`,
        `A batch supports up to ${MAX_OPS} nodes, edges and groups combined. Received ${total}.`,
      ),
      2,
    );
  }
  return { nodes, edges, groups };
}

function workflowNodeSize(node: WorkflowNode) {
  return nodeSizeOf({
    id: "",
    type: "canvas",
    data: { kind: node.kind, ...(node.params ? { params: node.params } : {}) },
  });
}

function canvasPosition(node: CanvasNode | undefined): Point {
  return { x: node?.position?.x ?? 0, y: node?.position?.y ?? 0 };
}

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

function existingRects(graph: Graph): Map<string, Rect> {
  const byId = new Map((graph.nodes ?? []).map((node) => [node.id, node]));
  const rects = new Map<string, Rect>();
  for (const node of graph.nodes ?? []) {
    const local = canvasPosition(node);
    const parent = canvasPosition(
      typeof node.parentId === "string" ? byId.get(node.parentId) : undefined,
    );
    const size = nodeSizeOf(node);
    rects.set(node.id, { x: local.x + parent.x, y: local.y + parent.y, ...size });
  }
  return rects;
}

function dependencyDepths(input: WorkflowInput): number[] {
  const index = new Map(input.nodes.map((node, order) => [node.key, order]));
  const preds = input.nodes.map(() => [] as number[]);
  const succs = input.nodes.map(() => [] as number[]);
  for (const edge of input.edges) {
    const source = index.get(edge.source);
    const target = index.get(edge.target);
    if (source === undefined || target === undefined || source === target) continue;
    if (preds[target]!.includes(source)) continue;
    preds[target]!.push(source);
    succs[source]!.push(target);
  }
  const indegree = preds.map((list) => list.length);
  const depth = input.nodes.map(() => 0);
  const done = input.nodes.map(() => false);
  const queue: number[] = [];
  input.nodes.forEach((_, order) => {
    if (indegree[order] === 0) queue.push(order);
  });
  for (let head = 0; head < queue.length; head++) {
    const current = queue[head]!;
    done[current] = true;
    for (const next of succs[current]!) {
      depth[next] = Math.max(depth[next]!, depth[current]! + 1);
      indegree[next] = indegree[next]! - 1;
      if (indegree[next] === 0) queue.push(next);
    }
  }
  input.nodes.forEach((_, current) => {
    if (done[current]) return;
    for (const pred of preds[current]!) {
      if (done[pred]) depth[current] = Math.max(depth[current]!, depth[pred]! + 1);
    }
    done[current] = true;
  });
  return depth;
}

function resolveWorkflowLayout(input: WorkflowInput, graph: Graph): WorkflowLayout {
  const existing = existingRects(graph);
  const positions = new Map<string, Point>();
  for (const node of input.nodes) if (node.position) positions.set(node.key, node.position);
  const autoNodes = input.nodes.filter((node) => !node.position);
  if (autoNodes.length) {
    const rights: number[] = [];
    const tops: number[] = [];
    for (const rect of existing.values()) {
      rights.push(rect.x + rect.width);
      tops.push(rect.y);
    }
    for (const node of input.nodes) {
      if (!node.position) continue;
      const size = workflowNodeSize(node);
      rights.push(node.position.x + size.width);
      tops.push(node.position.y);
    }
    const origin =
      rights.length > 0
        ? { x: Math.max(...rights) + LAYOUT_GAP_X, y: Math.min(...tops) }
        : { x: 0, y: 0 };
    const depths = dependencyDepths(input);
    const columns = new Map<number, WorkflowNode[]>();
    input.nodes.forEach((node, order) => {
      if (node.position) return;
      const depth = depths[order]!;
      const list = columns.get(depth) ?? [];
      list.push(node);
      columns.set(depth, list);
    });
    let cursorX = origin.x;
    for (const depth of [...columns.keys()].sort((a, b) => a - b)) {
      const list = columns.get(depth)!;
      let width = 0;
      let cursorY = origin.y;
      for (const node of list) {
        const size = workflowNodeSize(node);
        positions.set(node.key, { x: cursorX, y: cursorY });
        cursorY += size.height + LAYOUT_GAP_Y;
        width = Math.max(width, size.width);
      }
      cursorX += width + LAYOUT_GAP_X;
    }
  }
  const nodeByKey = new Map(input.nodes.map((node) => [node.key, node]));
  const nodeGroups = new Map<string, string>();
  const groups: ResolvedGroup[] = [];
  let freeX: number | undefined;
  let freeY: number | undefined;
  const contentBounds = () => {
    let right = -Infinity;
    let top = Infinity;
    const add = (rect: Rect) => {
      right = Math.max(right, rect.x + rect.width);
      top = Math.min(top, rect.y);
    };
    for (const rect of existing.values()) add(rect);
    for (const node of input.nodes) {
      const point = positions.get(node.key)!;
      add({ x: point.x, y: point.y, ...workflowNodeSize(node) });
    }
    return right === -Infinity ? undefined : { right, top };
  };
  for (const group of input.groups) {
    const label = group.label?.trim() || "分组";
    if (group.members.length > 0) {
      const rects = group.members.map((ref) => {
        if (nodeByKey.has(ref)) {
          const point = positions.get(ref)!;
          return { x: point.x, y: point.y, ...workflowNodeSize(nodeByKey.get(ref)!) };
        }
        return existing.get(ref)!;
      });
      const x0 = Math.min(...rects.map((rect) => rect.x));
      const y0 = Math.min(...rects.map((rect) => rect.y));
      const x1 = Math.max(...rects.map((rect) => rect.x + rect.width));
      const y1 = Math.max(...rects.map((rect) => rect.y + rect.height));
      const position = { x: x0 - GROUP_PAD_X, y: y0 - GROUP_PAD_TOP };
      const width = group.width ?? Math.max(GROUP_MIN_W, x1 - x0 + GROUP_PAD_X * 2);
      const height =
        group.height ?? Math.max(GROUP_MIN_H, y1 - y0 + GROUP_PAD_TOP + GROUP_PAD_BOTTOM);
      groups.push({
        key: group.key,
        label,
        members: [...group.members],
        position,
        width,
        height,
      });
      for (const ref of group.members) nodeGroups.set(ref, group.key);
      continue;
    }
    const width = group.width ?? GROUP_MIN_W;
    const height = group.height ?? GROUP_MIN_H;
    let position = group.position;
    if (!position) {
      if (freeX === undefined || freeY === undefined) {
        const bounds = contentBounds();
        freeX = bounds ? bounds.right + LAYOUT_GAP_X : 0;
        freeY = bounds ? bounds.top : 0;
      }
      position = { x: freeX, y: freeY };
    }
    if (freeX === undefined || freeY === undefined) {
      freeX = position.x + width + LAYOUT_GAP_X;
      freeY = position.y;
    } else {
      freeX = Math.max(freeX, position.x + width + LAYOUT_GAP_X);
    }
    groups.push({ key: group.key, label, members: [], position, width, height });
  }
  return { positions, groups, nodeGroups };
}

function prepareWorkflow(
  input: WorkflowInput,
  graph: Graph,
  channel: ReturnType<typeof canvasWriteChannel>,
): PreparedWorkflow {
  // 个人画布的 create_group 由服务端按成员范围或最小尺寸确定组框。
  if (
    channel === "personal" &&
    input.groups.some((group) => group.width !== undefined || group.height !== undefined)
  ) {
    throw new APIError(
      -1,
      cliText(
        "个人画布的组框尺寸由服务端自动计算，请移除 width 和 height。",
        "Personal canvas groups resize automatically. Remove width and height.",
      ),
      2,
    );
  }
  const existing = new Map((graph.nodes ?? []).map((node) => [node.id, node]));
  const keys = new Set(input.nodes.map((node) => node.key));
  for (const node of input.nodes) {
    if (existing.has(node.key)) {
      throw new APIError(
        -1,
        cliText(
          `节点 key "${node.key}" 与画布已有节点 id 冲突，请换一个 key`,
          `Node key “${node.key}” conflicts with an existing node ID. Choose another key.`,
        ),
        2,
      );
    }
  }
  for (const group of input.groups) {
    if (existing.has(group.key)) {
      throw new APIError(
        -1,
        cliText(
          `分组 key "${group.key}" 与画布已有节点 id 冲突，请换一个 key`,
          `Group key “${group.key}” conflicts with an existing node ID. Choose another key.`,
        ),
        2,
      );
    }
  }
  const groupKeys = new Set(input.groups.map((group) => group.key));
  const memberGroups = new Map<string, string>();
  for (const group of input.groups) {
    for (const ref of group.members) {
      if (groupKeys.has(ref)) {
        throw new APIError(
          -1,
          cliText(
            `分组 ${group.key} 的成员 "${ref}" 是分组，分组不能嵌套`,
            `Member “${ref}” of group ${group.key} is a group. Groups cannot be nested.`,
          ),
          2,
        );
      }
      if (!keys.has(ref)) {
        const target = existing.get(ref);
        if (!target) {
          throw new APIError(
            -1,
            cliText(
              `分组 ${group.key} 的成员 "${ref}" 不存在`,
              `Member “${ref}” of group ${group.key} does not exist.`,
            ),
            2,
          );
        }
        if (target.type === "group") {
          throw new APIError(
            -1,
            cliText(
              `分组 ${group.key} 的成员 "${ref}" 是分组，分组不能嵌套`,
              `Member “${ref}” of group ${group.key} is a group. Groups cannot be nested.`,
            ),
            2,
          );
        }
      }
      if (memberGroups.has(ref)) {
        throw new APIError(
          -1,
          cliText(
            `节点 "${ref}" 不能同时属于多个分组`,
            `Node “${ref}” cannot belong to multiple groups.`,
          ),
          2,
        );
      }
      memberGroups.set(ref, group.key);
    }
  }
  const layout = resolveWorkflowLayout(input, graph);
  const ops: Array<Record<string, unknown>> = [];
  const lines: string[] = [];
  for (const node of input.nodes) {
    const op: Record<string, unknown> = {
      op: "create_node",
      tempId: node.key,
      kind: node.kind,
    };
    if (node.label !== undefined) op.label = node.label;
    if (node.content !== undefined) op.prompt = node.content;
    if (node.model !== undefined) op.model = node.model;
    if (node.params !== undefined) op.params = node.params;
    if (node.mode !== undefined) op.mode = node.mode;
    if (node.character !== undefined) op.character = { ...node.character };
    op.position = layout.positions.get(node.key);
    ops.push(op);
    lines.push(
      cliText(
        `+ 新建${kindName(node.kind)}节点「${nodeLabel(node)}」（key ${node.key}）`,
        `+ Create ${node.kind} node “${nodeLabel(node)}” (key ${node.key})`,
      ),
    );
  }
  const generationKind = (kind: string) => (kind === "character" ? "image" : kind);
  const canLink = (from: string, to: string) =>
    (DOWNSTREAM_KINDS[generationKind(from)] ?? []).includes(generationKind(to));
  const edgeKind = (ref: string, edge: WorkflowEdge): string => {
    if (keys.has(ref)) return input.nodes.find((node) => node.key === ref)!.kind;
    if (groupKeys.has(ref)) {
      throw new APIError(
        -1,
        cliText(
          `连线 ${edge.source} → ${edge.target} 的端点 ${ref} 是分组，组不能连线`,
          `Edge ${edge.source} → ${edge.target} cannot connect to group ${ref}.`,
        ),
        2,
      );
    }
    const target = existing.get(ref);
    if (!target) {
      throw new APIError(
        -1,
        cliText(
          `连线 ${edge.source} → ${edge.target} 引用了不存在的节点或 key：${ref}`,
          `Edge ${edge.source} → ${edge.target} references an unknown node or key: ${ref}`,
        ),
        2,
      );
    }
    if (target.type === "group") {
      throw new APIError(
        -1,
        cliText(
          `连线 ${edge.source} → ${edge.target} 的端点 ${ref} 是分组，组不能连线`,
          `Edge ${edge.source} → ${edge.target} cannot connect to group ${ref}.`,
        ),
        2,
      );
    }
    return target.data?.kind ?? "";
  };
  for (const edge of input.edges) {
    const sourceKind = edgeKind(edge.source, edge);
    const targetKind = edgeKind(edge.target, edge);
    if (sourceKind === "director" || targetKind === "director") {
      throw new APIError(
        -1,
        cliText(
          "导演台不能连线：要先在导演台里导出成视频或图片节点",
          "Export a video or image from the director before connecting nodes.",
        ),
        2,
      );
    }
    if (!canLink(sourceKind, targetKind)) {
      const downstream =
        (DOWNSTREAM_KINDS[generationKind(sourceKind)] ?? []).join(" / ") || cliText("无", "none");
      throw new APIError(
        -1,
        cliText(
          `连线 ${edge.source} → ${edge.target} 不合法：${kindName(sourceKind)}（${sourceKind || "未知"}）节点只能连到 ${downstream}，不能连到 ${kindName(targetKind)}（${targetKind || "未知"}）`,
          `Invalid edge ${edge.source} → ${edge.target}. A ${sourceKind || "unknown"} node can connect only to ${downstream}. Target: ${targetKind || "unknown"}.`,
        ),
        2,
      );
    }
    ops.push({ op: "connect", source: edge.source, target: edge.target });
    lines.push(
      cliText(
        `+ 连线 ${edge.source} → ${edge.target}`,
        `+ Connect ${edge.source} → ${edge.target}`,
      ),
    );
  }
  for (const group of input.groups) {
    const resolved = layout.groups.find((item) => item.key === group.key)!;
    const op: Record<string, unknown> = {
      op: "create_group",
      tempId: group.key,
      label: resolved.label,
    };
    if (group.members.length > 0) op.memberIds = group.members;
    else op.position = resolved.position;
    ops.push(op);
    lines.push(
      cliText(
        `+ 新建分组「${resolved.label}」（key ${group.key}${group.members.length ? `，成员 ${group.members.length} 个` : ""}）`,
        `+ Create group “${resolved.label}” (key ${group.key}, members: ${group.members.length})`,
      ),
    );
  }
  return { ops, lines, layout };
}

interface BuiltChanges {
  changes: CollaborationChange[];
  idMap: Record<string, string>;
  requireBaseRevision: boolean;
}

function buildChanges(input: WorkflowInput, graph: Graph, layout: WorkflowLayout): BuiltChanges {
  const keyIds = new Map(input.nodes.map((node) => [node.key, randomUUID()]));
  const groupIds = new Map(input.groups.map((group) => [group.key, randomUUID()]));
  const idMap: Record<string, string> = Object.create(null);
  for (const node of input.nodes) idMap[node.key] = keyIds.get(node.key)!;
  for (const group of input.groups) idMap[group.key] = groupIds.get(group.key)!;
  const existing = existingRects(graph);
  const existingIds = new Set(existing.keys());
  const requireBaseRevision =
    existingIds.size > 0 &&
    (input.nodes.some((node) => !node.position) ||
      input.groups.some((group) =>
        group.members.length === 0
          ? !group.position
          : group.members.some((ref) => existingIds.has(ref)),
      ));
  const resolve = (ref: string) => keyIds.get(ref) ?? ref;
  const changes: CollaborationChange[] = [];
  for (const node of input.nodes) {
    const data: Record<string, unknown> = {
      kind: node.kind,
      label: nodeLabel(node),
    };
    if (node.content !== undefined) data[node.kind === "script" ? "text" : "prompt"] = node.content;
    if (node.model !== undefined) data.model = node.model;
    const params = node.params ? { ...node.params } : undefined;
    if (node.mode !== undefined) {
      data.params = { ...params, op: node.mode };
    } else if (params && Object.keys(params).length) {
      data.params = params;
    }
    if (node.character) data.character = collaborationCharacter(node.character);
    const absolute = layout.positions.get(node.key)!;
    const groupKey = layout.nodeGroups.get(node.key);
    const group = groupKey ? layout.groups.find((item) => item.key === groupKey) : undefined;
    const position = group
      ? { x: absolute.x - group.position.x, y: absolute.y - group.position.y }
      : absolute;
    changes.push({
      kind: "node",
      id: keyIds.get(node.key) as string,
      action: "create",
      value: {
        position,
        ...(groupKey ? { parentId: groupIds.get(groupKey) } : {}),
        data,
      },
    });
  }
  for (const group of layout.groups) {
    changes.push({
      kind: "group",
      id: groupIds.get(group.key) as string,
      action: "create",
      value: {
        position: group.position,
        width: group.width,
        height: group.height,
        data: { label: group.label },
      },
    });
  }
  for (const group of layout.groups) {
    for (const ref of group.members) {
      if (keyIds.has(ref)) continue;
      const rect = existing.get(ref)!;
      changes.push({
        kind: "node",
        id: ref,
        fields: {
          parentId: groupIds.get(group.key) as string,
          position: { x: rect.x - group.position.x, y: rect.y - group.position.y },
        },
      });
    }
  }
  for (const edge of input.edges) {
    changes.push({
      kind: "edge",
      id: randomUUID(),
      action: "create",
      value: { source: resolve(edge.source), target: resolve(edge.target) },
    });
  }
  return { changes, idMap, requireBaseRevision };
}

export async function canvasWorkflowBuild(ctx: Ctx, args: Args): Promise<void> {
  const [code, ...extra] = args.positional;
  if (!code || extra.length) throw new APIError(-1, usage, 2);
  const input = parseWorkflow(readInput(stringFlag(args.flags, "input", usage)));

  if (boolFlag(args.flags, "dry-run")) {
    const canvas = await fetchCanvas(ctx, code, "snapshot");
    const channel = canvasWriteChannel(canvas);
    const graph = canvas.payload_json || {};
    const prepared = prepareWorkflow(input, graph, channel);
    let channelInfo: Record<string, unknown>;
    if (channel === "collaboration") {
      requireEditor({
        role: canvas.collaboration_role!,
        capabilities: canvas.collaboration_capabilities,
      });
      const built = buildChanges(input, graph, prepared.layout);
      const size: CollaborationBatchSize = checkCollaborationBatch(
        built.changes,
        {
          epoch: canvas.collaboration_epoch!,
          baseRevision: canvas.revision,
          requireBaseRevision: built.requireBaseRevision || undefined,
        },
        canvas.collaboration_capabilities,
      );
      channelInfo = {
        channel,
        limits: {
          records: size.records,
          maxRecords: size.maxRecords,
          bytes: size.bytes,
          maxBytes: size.maxBytes,
        },
        requireBaseRevision: built.requireBaseRevision,
      };
    } else {
      channelInfo = {
        channel,
        limits: {
          records: prepared.ops.length,
          maxRecords: MAX_OPS,
        },
      };
    }
    const data = {
      dryRun: true,
      canvasId: canvas.id,
      revision: canvas.revision,
      ...channelInfo,
      nodes: input.nodes.map((node) => ({
        key: node.key,
        kind: node.kind,
        label: nodeLabel(node),
        position: prepared.layout.positions.get(node.key),
      })),
      edges: input.edges,
      groups: prepared.layout.groups,
      ops: prepared.ops,
    };
    const limits = channelInfo.limits as Record<string, number>;
    const channelLine =
      channel === "collaboration"
        ? cliText(
            `通道：协作计划（展开 ${limits.records} 条变更、${limits.bytes} 字节；上限 ${limits.maxRecords} 条、${limits.maxBytes} 字节）${channelInfo.requireBaseRevision ? `，基于当前图计算坐标，要求基线版本保持 ${canvas.revision}` : ""}`,
            `Collaboration plan: ${limits.records} changes, ${limits.bytes} bytes. Limits: ${limits.maxRecords} changes, ${limits.maxBytes} bytes.${channelInfo.requireBaseRevision ? ` Layout requires revision ${canvas.revision}.` : ""}`,
          )
        : cliText(
            `通道：个人节点编辑（${limits.records} 项操作；上限 ${limits.maxRecords} 项）`,
            `Personal canvas: ${limits.records} of ${limits.maxRecords} operations.`,
          );
    emit(
      ctx,
      data,
      [
        cliText(
          `画布：${canvas.title}（${code}）当前版本 ${canvas.revision}`,
          `Canvas: ${canvas.title} (${code}), revision ${canvas.revision}`,
        ),
        channelLine,
        cliText("将提交以下改动（dry-run，未提交）：", "Dry run. No changes submitted:"),
        ...prepared.lines.map((line) => `  ${line}`),
      ].join("\n"),
    );
    return;
  }

  await commitNodeOps(ctx, code, (graph, channel) => {
    const prepared = prepareWorkflow(input, graph, channel);
    const built = buildChanges(input, graph, prepared.layout);
    return {
      ops: prepared.ops,
      changes: built.changes,
      lines: prepared.lines,
      requireBaseRevision: built.requireBaseRevision,
      idMap: built.idMap,
    };
  });
}
