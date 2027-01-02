import { Position, type XYPosition } from "@xyflow/react";
import type { CanvasEdge, FlowNode, GroupHue, NodeKind } from "@/types";
import { GROUP_MIN, isGroupNode } from "@/utils/canvas/group";
import { canvasEdgePath } from "@/utils/canvas/edge-path";
import { isScopedMedia, variantUrl } from "@/utils/canvas/media-lod";
import { canvasNodeSize } from "@/utils/canvas/node-frame";
import { CANVAS_MIN_ZOOM, OVERVIEW_ENTER_ZOOM } from "../viewport";

/** 使用略高的退出阈值，避免在 20% 附近反复切换渲染层。 */
export function nextOverviewDetail(inOverview: boolean, zoom: number): boolean {
  return zoom < (inOverview ? 0.22 : OVERVIEW_ENTER_ZOOM);
}

/** 画布世界坐标中的矩形。 */
export type OverviewRect = XYPosition & {
  /** 宽度。 */
  width: number;
  /** 高度。 */
  height: number;
};

/** 远景中的节点或组框。 */
export type OverviewItem = OverviewRect & {
  /** 图谱 ID。 */
  id: string;
  /** 所属组，组框本身没有父节点。 */
  parentId?: string;
  /** 当前是否选中。 */
  selected?: boolean;
};

/** 远景显示的普通节点。 */
export type OverviewCard = OverviewItem & {
  /** 远景只需要媒体种类，不复制正文与错误详情。 */
  kind?: NodeKind;
  /** 任务状态角标，正常和空节点无需标注。 */
  status?: "running" | "error";
  /** 封面缩略图地址。 */
  preview?: string;
  /** 缩略图不可用时使用的原图。 */
  previewFallback?: string;
};

export type OverviewGroup = OverviewItem & {
  /** 组名称。 */
  label: string;
  /** 组框颜色。 */
  color?: GroupHue;
  /** 组名称颜色。 */
  labelColor?: GroupHue;
};

/** 沿用近景组框的颜色、透明度和线宽。 */
export function overviewGroupBorder({
  color,
  selected,
}: Pick<OverviewGroup, "color" | "selected">) {
  return {
    token: selected ? "--node-ring" : color ? `--group-${color}` : "--foreground",
    opacity: selected ? 1 : color ? 0.4 : 0.2,
    width: 1,
  };
}

/** 独立于 React Flow 的渲染输入。 */
export type OverviewScene = {
  /** 普通节点。 */
  cards: OverviewCard[];
  /** 组框。 */
  groups: OverviewGroup[];
  /** 连接的节点矩形。 */
  lines: OverviewEdge[];
};

/** 场景连线沿用画布的曲线选项和选中态。 */
export type OverviewEdge = {
  /** 起点节点。 */
  source: OverviewItem;
  /** 终点节点。 */
  target: OverviewItem;
  /** React Flow 路径类型。 */
  path: NonNullable<NonNullable<CanvasEdge["data"]>["path"]>;
  /** 连线自身是否选中。 */
  selected?: boolean;
};

export function overviewEdgePath(
  { source, target, path }: OverviewEdge,
  sourceOffset?: XYPosition,
  targetOffset?: XYPosition,
) {
  return canvasEdgePath({
    type: path,
    sourceX: source.x + source.width + (sourceOffset?.x ?? 0),
    sourceY: source.y + source.height / 2 + (sourceOffset?.y ?? 0),
    targetX: target.x + (targetOffset?.x ?? 0),
    targetY: target.y + target.height / 2 + (targetOffset?.y ?? 0),
    sourcePosition: Position.Right,
    targetPosition: Position.Left,
  })[0];
}

export function createOverviewScene(nodes: FlowNode[], edges: CanvasEdge[]): OverviewScene {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const rectangles = new Map<string, OverviewItem>();
  const cards: OverviewCard[] = [];
  const groups: OverviewGroup[] = [];

  for (const node of nodes) {
    if (node.hidden) continue;
    const parent = node.parentId ? byId.get(node.parentId) : undefined;
    const position = {
      x: node.position.x + (parent?.position.x ?? 0),
      y: node.position.y + (parent?.position.y ?? 0),
    };
    const size = isGroupNode(node)
      ? {
          width: node.measured?.width || node.width || GROUP_MIN.width,
          height: node.measured?.height || node.height || GROUP_MIN.height,
        }
      : canvasNodeSize(node);
    const rect = {
      id: node.id,
      parentId: node.parentId,
      selected: node.selected,
      ...position,
      ...size,
    };
    rectangles.set(node.id, rect);
    if (isGroupNode(node)) {
      groups.push({
        ...rect,
        label: node.data.label,
        color: node.data.color,
        labelColor: node.data.labelColor,
      });
      continue;
    }
    const { src, mediaType, kind, status } = node.data;
    const type = mediaType ?? (kind === "character" ? "image" : kind);
    const cover =
      src && (type === "image" || type === "video")
        ? variantUrl(src, type === "video" ? "poster" : "thumb", "overview")
        : undefined;
    cards.push({
      ...rect,
      kind: type,
      status: status === "error" || status === "running" ? status : undefined,
      preview: type === "image" || cover?.hasVariant ? cover?.url : undefined,
      previewFallback:
        type === "image" && src && cover?.hasVariant && !isScopedMedia(src) ? src : undefined,
    });
  }

  const lines = edges.flatMap((edge) => {
    const source = rectangles.get(edge.source);
    const target = rectangles.get(edge.target);
    return source && target && !edge.hidden
      ? [
          {
            source,
            target,
            path: edge.data?.path ?? "bezier",
            selected: edge.selected,
          } satisfies OverviewEdge,
        ]
      : [];
  });
  return { cards, groups, lines };
}

/** 只取与视口相交的卡片，供远景封面和标题使用。 */
export function visibleOverviewCards<T extends OverviewRect>(
  cards: readonly T[],
  viewport: OverviewRect,
): T[] {
  return cards.filter(
    ({ x, y, width, height }) =>
      x < viewport.x + viewport.width &&
      x + width > viewport.x &&
      y < viewport.y + viewport.height &&
      y + height > viewport.y,
  );
}

export function hitOverviewCard(scene: OverviewScene, point: XYPosition) {
  return scene.cards.findLast((item) => containsPoint(item, point));
}

/** 只为绘制范围内的卡片和组框生成图元，跨过视口的连线仍需完整绘制。 */
export function clipOverviewGeometry(scene: OverviewScene, bounds: OverviewRect): OverviewScene {
  return {
    cards: visibleOverviewCards(scene.cards, bounds),
    groups: visibleOverviewCards(scene.groups, bounds),
    lines: scene.lines,
  };
}

export function hitOverviewItem(scene: OverviewScene, point: XYPosition) {
  return (
    hitOverviewCard(scene, point) ?? scene.groups.findLast((item) => containsPoint(item, point))
  );
}

function containsPoint({ x, y, width, height }: OverviewRect, point: XYPosition) {
  return point.x >= x && point.x <= x + width && point.y >= y && point.y <= y + height;
}

/** 留出一圈平移空间，并允许分散的大画布一次看全。 */
export function overviewMinimumZoom(
  bounds: Pick<OverviewRect, "width" | "height">,
  pane: Pick<OverviewRect, "width" | "height">,
) {
  if (pane.width <= 0 || pane.height <= 0 || bounds.width <= 0 || bounds.height <= 0)
    return CANVAS_MIN_ZOOM;
  return Math.max(
    0.0001,
    Math.min(
      CANVAS_MIN_ZOOM,
      (pane.width / bounds.width) * 0.8,
      (pane.height / bounds.height) * 0.8,
    ),
  );
}

export function projectOverviewNodes(nodes: FlowNode[]): FlowNode[] {
  return nodes.map((node) => (node.hidden ? node : { ...node, hidden: true }));
}

export function restoreOverviewHidden<T extends { hidden?: boolean }>(node: T, previous?: T): T {
  if (previous?.hidden !== undefined) return { ...node, hidden: previous.hidden };
  const restored = { ...node };
  delete restored.hidden;
  return restored;
}
