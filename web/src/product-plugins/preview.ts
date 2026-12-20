import { SELECTED_NODE_OVERLAY_Z_INDEX } from "@/utils/canvas/overlay-layer";
import type { ImageTransform } from "./result";

/** 先按原图坐标裁切，再绕选区中心翻转、旋转，与导出顺序一致。 */
export function previewLayout(
  { crop, rotation, flipX, flipY }: ImageTransform,
  width: number,
  height: number,
  zoom: number,
) {
  const w = width * crop.width;
  const h = height * crop.height;
  const scale = rotation % 180 === 0 ? 1 : Math.min(w / h, h / w);
  return {
    zIndex: SELECTED_NODE_OVERLAY_Z_INDEX,
    handle: 14 / zoom,
    scale,
    transform: `rotate(${rotation}deg) scale(${flipX ? -1 : 1}, ${flipY ? -1 : 1}) scale(${scale})`,
  };
}
