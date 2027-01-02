import { VIEWPORT_DURATION_MS } from "@/lib/motion";
import type { FlowNode } from "@/types";
import { GROUP_MIN, isGroupNode } from "@/utils/canvas/group";
import { canvasNodeSize } from "@/utils/canvas/node-frame";

/** 键盘和视图菜单每次操作都读取当前的系统偏好，减少动态效果时直接定位。 */
export function viewportDuration(action: keyof typeof VIEWPORT_DURATION_MS) {
  return typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    ? 0
    : VIEWPORT_DURATION_MS[action];
}

/** 普通画布的最小缩放。 */
export const CANVAS_MIN_ZOOM = 0.14;

/** 低于该比例时，大画布进入 GPU 远景。 */
export const OVERVIEW_ENTER_ZOOM = 0.2;

const estimatedNodes = new WeakMap<FlowNode, FlowNode>();

/** 给视图提供未挂载节点的尺寸，测量过的节点沿用实际尺寸。 */
export function estimateCanvasNode(node: FlowNode): FlowNode {
  if (node.measured?.width && node.measured?.height) return node;
  const cached = estimatedNodes.get(node);
  if (cached) return cached;
  const { width, height } = isGroupNode(node) ? GROUP_MIN : canvasNodeSize(node);
  const estimated = { ...node, initialWidth: width, initialHeight: height };
  estimatedNodes.set(node, estimated);
  return estimated;
}
