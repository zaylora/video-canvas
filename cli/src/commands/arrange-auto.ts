import type { CanvasNode, Graph } from "../types.ts";
import type { CollaborationChange } from "./collaboration.ts";

const NODE_SHORT_SIDE = 324;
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

/** 普通节点的预估尺寸，和服务端共用短边 324 的画幅规则。 */
export function nodeFrameSize(node: CanvasNode) {
  const ratio = nodeAspectOf(node);
  return ratio >= 1
    ? { width: Math.round(NODE_SHORT_SIDE * ratio), height: NODE_SHORT_SIDE }
    : { width: NODE_SHORT_SIDE, height: Math.round(NODE_SHORT_SIDE / ratio) };
}

interface Entry {
  id: string;
  x: number;
  y: number;
  parent: { x: number; y: number };
  width: number;
  height: number;
}

/** 仅处理选中节点间的连线。逆后序中只跳过回边，环的下游仍能排在后面。 */
function dependencyDepths(items: Entry[], graph: Graph) {
  const index = new Map(items.map(({ id }, i) => [id, i]));
  const next: number[][] = items.map(() => []);
  for (const edge of graph.edges ?? []) {
    const from = index.get(edge.source),
      to = index.get(edge.target);
    if (from !== undefined && to !== undefined && from !== to) next[from]!.push(to);
  }
  const order: number[] = [];
  const seen = new Set<number>();
  function visit(i: number) {
    if (seen.has(i)) return;
    seen.add(i);
    for (const to of next[i]!.sort((a, b) => a - b)) visit(to);
    order.push(i);
  }
  items.forEach((_, i) => visit(i));
  const depth = items.map(() => 0);
  const done = new Set<number>();
  for (const i of order.reverse()) {
    done.add(i);
    for (const to of next[i]!) if (!done.has(to)) depth[to] = Math.max(depth[to]!, depth[i]! + 1);
  }
  return depth;
}

/** 先按绝对位置排每一列，提交时换回父组坐标。只改选中的普通节点位置。 */
export function autoArrange(entries: Entry[], graph: Graph): CollaborationChange[] {
  const items = [...entries].sort((a, b) => a.y - b.y || a.x - b.x);
  const depth = dependencyDepths(items, graph);
  const columns: Entry[][] = items.map(() => []);
  items.forEach((entry, i) => columns[depth[i]!]!.push(entry));
  const positions = new Map<string, { x: number; y: number }>();
  let x = Math.min(...items.map((it) => it.x));
  const top = Math.min(...items.map((it) => it.y));
  for (const column of columns) {
    if (!column.length) continue;
    let y = top,
      width = 0;
    for (const node of column) {
      positions.set(node.id, { x: x - node.parent.x, y: y - node.parent.y });
      y += node.height + 80;
      width = Math.max(width, node.width);
    }
    x += width + 120;
  }
  return entries.map(({ id }) => ({ kind: "node", id, fields: { position: positions.get(id)! } }));
}
