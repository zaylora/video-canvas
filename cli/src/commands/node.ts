// 节点级编辑：只提交差异，且必须由人在终端确认。

import { cliText } from "../locale.ts";
import { randomUUID } from "node:crypto";

import { APIError, request } from "../client.ts";
import { stringFlag } from "./args.ts";
import { fetchCanvas } from "./canvas.ts";
import { newCollaborationPlan, runCollaborationPlan } from "./collaboration-plan.ts";
import { canvasWriteChannel, type CollaborationChange } from "./collaboration.ts";
import { nextFreePosition } from "./node-placement.ts";
import { askYes, baseOf, emit, requireInteractive, requireToken } from "./shared.ts";
import type { Args, CanvasNode, Ctx, FlagValue, Graph, OpsResult } from "../types.ts";

/** 命令行支持新建的节点种类。其余种类要填内嵌结构，适合在画面上建。 */
const CLI_NODE_KINDS = ["script", "image", "video", "audio"];

const KIND_NAMES: Record<string, string> = {
  script: "文本",
  image: "图片",
  video: "视频",
  audio: "音频",
  storyboard: "分镜表",
  compose: "成片",
  character: "角色",
  director: "导演台",
};

export const kindName = (kind?: string): string => (kind ? KIND_NAMES[kind] || kind : "节点");

/** 解析 `--at 100,200`。 */
function parsePoint(raw: FlagValue): { x: number; y: number } {
  const parts = String(raw).split(",");
  const x = Number(parts[0]);
  const y = Number(parts[1]);
  if (parts.length !== 2 || !Number.isFinite(x) || !Number.isFinite(y))
    throw new APIError(-1, "--at 需要 x,y 两个数字，例如 --at 100,200", 2);
  return { x, y };
}

const NODE_SHORT_SIDE = 324;
const GROUP_MIN_W = 200;
const GROUP_MIN_H = 140;
const DEFAULT_ASPECT = 16 / 9;

function parseAspectRatio(value: unknown): number {
  if (typeof value !== "string") return 0;
  const match = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(value);
  if (!match) return 0;
  const width = Number(match[1]);
  const height = Number(match[2]);
  return Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0
    ? width / height
    : 0;
}

/** 普通节点的画幅比例，规则与 canvasgraph/layout.go 的 nodeAspect 一致。 */
function nodeAspectOf(node: CanvasNode): number {
  const data = node.data ?? {};
  if (data.kind === "audio") return 1;
  const media = data.mediaAspect;
  if (typeof media === "number" && Number.isFinite(media) && media > 0) return media;
  const params = data.params;
  if (params && typeof params === "object") {
    for (const key of ["aspect_ratio", "ratio"]) {
      const ratio = parseAspectRatio((params as Record<string, unknown>)[key]);
      if (ratio > 0) return ratio;
    }
  }
  return DEFAULT_ASPECT;
}

/** 节点预测尺寸：组取实际宽高（不小于最小尺寸），普通节点按短边 324 + 画幅计算，与 Go 布局一致。 */
export function nodeSizeOf(node: CanvasNode): { width: number; height: number } {
  if (node.type === "group") {
    const width = typeof node.width === "number" && Number.isFinite(node.width) ? node.width : 0;
    const height =
      typeof node.height === "number" && Number.isFinite(node.height) ? node.height : 0;
    return { width: Math.max(GROUP_MIN_W, width), height: Math.max(GROUP_MIN_H, height) };
  }
  const ratio = nodeAspectOf(node);
  return ratio >= 1
    ? { width: Math.round(NODE_SHORT_SIDE * ratio), height: NODE_SHORT_SIDE }
    : { width: NODE_SHORT_SIDE, height: Math.round(NODE_SHORT_SIDE / ratio) };
}

/** 按 id 找节点；找不到直接报错，别把无效 id 提交给服务端。 */
function nodeById(graph: Graph, id: string): CanvasNode {
  const node = (graph.nodes || []).find((n) => n && n.id === id);
  if (!node) throw new APIError(-1, `画布上没有节点 ${id}`, 2);
  return node;
}

/** 把服务端返回的差异排成人能读的几行。 */
function formatChanges(res: OpsResult): string {
  const lines = [cliText(`已保存，版本 ${res.revision}`, `Saved at revision ${res.revision}`)];
  for (const c of res.changes || []) {
    const mark = c.op === "create" ? "+" : c.op === "update" ? "~" : "-";
    const what = c.kind === "edge" ? cliText("连线", "Edge") : cliText("节点", "Node");
    const fields = c.op === "update" && c.after ? `（${Object.keys(c.after).join("、")}）` : "";
    lines.push(`${mark} ${what} ${c.id}${fields}`);
  }
  if (lines.length === 1) lines.push(cliText("（没有实际改动）", "(No changes)"));
  const mappings = Object.entries(res.id_map || {});
  if (mappings.length) {
    lines.push(cliText("节点 key → 节点 id：", "Node key → node ID:"));
    for (const [key, id] of mappings) lines.push(`  ${key} → ${id}`);
  }
  for (const w of res.warnings || []) lines.push(cliText(`提醒：${w}`, `Warning: ${w}`));
  return lines.join("\n");
}

/** 节点级改动要提交的内容：ops 与 deleteNodeIds 至少有一个，外加给人看的说明。 */
interface NodeOps {
  ops?: Array<Record<string, unknown>>;
  deleteNodeIds?: string[];
  changes: CollaborationChange[];
  lines: string[];
  /** 基于旧图几何或重新挂组时要求基线版本一致，避免并发移动父组后被旧坐标覆盖。 */
  requireBaseRevision?: boolean;
  /** 协作通道本地分配的 key → 新建记录 id 映射，提交成功后回显并随计划保存。 */
  idMap?: Record<string, string>;
}

export async function commitNodeOps(
  ctx: Ctx,
  code: string,
  build: (graph: Graph, channel: ReturnType<typeof canvasWriteChannel>) => NodeOps,
): Promise<void> {
  requireInteractive(
    ctx,
    cliText("节点级修改", "Editing nodes"),
    cliText(
      "协作批量编辑请用 canvas plan + canvas apply。个人画布请用 canvas graph + canvas save --revision。",
      "For collaborative edits, use canvas plan and canvas apply. For personal canvases, use canvas graph and canvas save --revision.",
    ),
  );

  const canvas = await fetchCanvas(ctx, code);
  const channel = canvasWriteChannel(canvas);
  const graph: Graph = canvas.payload_json || { nodes: [], edges: [] };
  const { ops, deleteNodeIds, changes, lines, requireBaseRevision, idMap } = build(graph, channel);
  const plan =
    channel === "collaboration"
      ? await newCollaborationPlan(
          ctx,
          {
            role: canvas.collaboration_role!,
            epoch: canvas.collaboration_epoch!,
            canvas,
            ...(canvas.collaboration_capabilities
              ? { capabilities: canvas.collaboration_capabilities }
              : {}),
          },
          changes,
          Boolean(deleteNodeIds?.length) || Boolean(requireBaseRevision),
        )
      : null;
  if (plan && idMap) plan.idMap = idMap;

  ctx.stderr(
    cliText(
      `画布：${canvas.title}（${code}）当前版本 ${canvas.revision}`,
      `Canvas: ${canvas.title} (${code}), revision ${canvas.revision}`,
    ),
  );
  ctx.stderr(cliText("将提交以下改动：", "Review these changes:"));
  for (const line of lines) ctx.stderr(`  ${line}`);
  await askYes(
    ctx,
    cliText(
      "确认执行？输入 yes 回车，其它任意输入取消：",
      "Type yes to confirm, or anything else to cancel: ",
    ),
    cliText("已取消，画布未修改", "Cancelled. No changes were made to the canvas."),
  );
  if (plan) {
    const commit = await runCollaborationPlan(ctx, plan);
    const result = idMap ? { ...commit, id_map: idMap } : commit;
    const human = [
      cliText(
        `已确认操作 ${plan.opId}，版本 ${commit.revision}`,
        `Confirmed operation ${plan.opId} at revision ${commit.revision}`,
      ),
    ];
    if (idMap) {
      human.push(cliText("节点 key → 节点 id：", "Node key → node ID:"));
      for (const [key, id] of Object.entries(idMap)) human.push(`  ${key} → ${id}`);
    }
    emit(ctx, result, human.join("\n"));
    return;
  }

  const body: Record<string, unknown> = { revision: canvas.revision };
  if (ops?.length) body.ops = ops;
  if (deleteNodeIds?.length) body.deleteNodeIds = deleteNodeIds;
  const res = await request<OpsResult>({
    base: baseOf(ctx),
    token: requireToken(ctx),
    method: "POST",
    path: `/canvas/${encodeURIComponent(code)}/ops`,
    body,
    fetchImpl: ctx.fetchImpl,
  });
  emit(ctx, res, formatChanges(res));
}

/** canvas node add：新建一个普通节点。 */
export async function canvasNodeAdd(ctx: Ctx, args: Args): Promise<void> {
  const code = args.positional[0];
  const usage =
    "canvas node add <画布编号> --kind <种类> [--label 标题] [--text 正文] [--prompt 提示词] [--model 模型] [--at x,y]";
  if (!code) throw new APIError(-1, `用法：${usage}`, 2);
  const kind = stringFlag(args.flags, "kind", usage);
  if (!CLI_NODE_KINDS.includes(kind))
    throw new APIError(
      -1,
      `--kind 只能是 ${CLI_NODE_KINDS.map((k) => `${k}（${kindName(k)}）`).join(" / ")}；` +
        "角色卡、分镜表、成片、导演台要在画面上创建",
      2,
    );

  const label = args.flags.label === undefined ? "" : stringFlag(args.flags, "label", usage);
  const model = args.flags.model === undefined ? undefined : stringFlag(args.flags, "model", usage);
  const at = args.flags.at === undefined ? undefined : parsePoint(args.flags.at);
  if (kind === "script" && args.flags.prompt !== undefined)
    throw new APIError(-1, "文本节点的正文用 --text 传（服务端写进节点正文），不要用 --prompt", 2);
  if (kind !== "script" && args.flags.text !== undefined)
    throw new APIError(-1, `--text 只用于文本节点；${kindName(kind)}节点请用 --prompt`, 2);
  const content =
    kind === "script"
      ? args.flags.text === undefined
        ? undefined
        : stringFlag(args.flags, "text", usage)
      : args.flags.prompt === undefined
        ? undefined
        : stringFlag(args.flags, "prompt", usage);

  await commitNodeOps(ctx, code, (graph) => {
    const op: Record<string, unknown> = { op: "create_node", tempId: "n1", kind };
    if (label) op.label = label;
    if (content !== undefined) op.prompt = content;
    if (model !== undefined) op.model = model;
    if (at) op.position = at;
    const lines = [`+ 新建${kindName(kind)}节点${label ? `「${label}」` : ""}`];
    if (content !== undefined)
      lines.push(`  ${kind === "script" ? "正文" : "提示词"} ${content.length} 字`);
    if (model !== undefined) lines.push(`  模型 ${model}`);
    if (at) lines.push(`  位置 ${at.x},${at.y}`);
    const data: Record<string, unknown> = { kind, label: label || kindName(kind) };
    if (content !== undefined) data[kind === "script" ? "text" : "prompt"] = content;
    if (model !== undefined) data.model = model;
    const changes: CollaborationChange[] = [
      {
        kind: "node",
        id: randomUUID(),
        action: "create",
        value: { position: at ?? nextFreePosition(graph), data },
      },
    ];
    return { ops: [op], changes, lines };
  });
}

/** canvas node set：改标题、正文、提示词或模型。 */
export async function canvasNodeSet(ctx: Ctx, args: Args): Promise<void> {
  const code = args.positional[0];
  const id = args.positional[1];
  const usage =
    "canvas node set <画布编号> <节点id> [--label 标题] [--text 正文] [--prompt 提示词] [--model 模型]";
  if (!code || !id) throw new APIError(-1, `用法：${usage}`, 2);
  if (!["label", "text", "prompt", "model"].some((k) => args.flags[k] !== undefined))
    throw new APIError(-1, "至少给一个要改的字段：--label / --text / --prompt / --model", 2);

  await commitNodeOps(ctx, code, (graph) => {
    const node = nodeById(graph, id);
    const kind = node.data?.kind;
    const op: Record<string, unknown> = { op: "update_node", id };
    const fields: Record<string, unknown> = {};
    const lines = [
      `~ 修改${kindName(kind)}节点 ${id}${node.data?.label ? `「${node.data.label}」` : ""}`,
    ];

    if (args.flags.label !== undefined) {
      const value = stringFlag(args.flags, "label", usage);
      op.label = value;
      fields["data.label"] = value;
      lines.push(`  标题 → ${value}`);
    }
    if (args.flags.text !== undefined) {
      if (kind !== "script")
        throw new APIError(-1, `--text 只用于文本节点；${kindName(kind)}节点请用 --prompt`, 2);
      const value = stringFlag(args.flags, "text", usage);
      op.prompt = value;
      fields["data.text"] = value;
      lines.push(`  正文 → ${value.length} 字`);
    }
    if (args.flags.prompt !== undefined) {
      if (kind === "script") throw new APIError(-1, "文本节点的正文请用 --text", 2);
      const value = stringFlag(args.flags, "prompt", usage);
      op.prompt = value;
      fields["data.prompt"] = value;
      lines.push(`  提示词 → ${value.length} 字`);
    }
    if (args.flags.model !== undefined) {
      const value = stringFlag(args.flags, "model", usage);
      op.model = value;
      fields["data.model"] = value;
      lines.push(`  模型 → ${value}`);
    }
    return { ops: [op], changes: [{ kind: "node", id, fields }], lines };
  });
}

/** canvas node rm：删节点，连带清理连线、分镜挂接与成片顺序（由服务端统一处理）。 */
export async function canvasNodeRm(ctx: Ctx, args: Args): Promise<void> {
  const code = args.positional[0];
  const ids = [...new Set(args.positional.slice(1))];
  if (!code || !ids.length)
    throw new APIError(-1, "用法：canvas node rm <画布编号> <节点id> [更多节点id...]", 2);

  await commitNodeOps(ctx, code, (graph) => {
    const drop = new Set(ids);
    const lines: string[] = [];
    for (const id of ids) {
      const node = nodeById(graph, id);
      if (node.type === "group")
        throw new APIError(-1, `不能删组 ${id}：先把成员移出组，或在画面上删除`, 2);
      lines.push(
        `- 删除${kindName(node.data?.kind)}节点 ${id}${node.data?.label ? `「${node.data.label}」` : ""}`,
      );
    }
    const edges = (graph.edges || []).filter((e) => drop.has(e.source) || drop.has(e.target));
    if (edges.length) lines.push(`  同时删除 ${edges.length} 条连线`);
    let refs = 0;
    for (const n of graph.nodes || []) {
      const shots = n?.data?.storyboard?.shots;
      if (Array.isArray(shots))
        for (const shot of shots) {
          const video = shot?.videoNodeId;
          const image = shot?.imageNodeId;
          if (video && drop.has(video)) refs++;
          if (image && drop.has(image)) refs++;
        }
      const order = n?.data?.composeOrder;
      if (Array.isArray(order)) for (const v of order) if (drop.has(String(v))) refs++;
    }
    if (refs) lines.push(`  同时清掉 ${refs} 处分镜 / 成片引用`);
    return {
      deleteNodeIds: ids,
      changes: ids.map((id) => ({ kind: "node", id, action: "delete" })),
      lines,
    };
  });
}
