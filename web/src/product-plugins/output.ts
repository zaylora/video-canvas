import { ANIMATED_EDGE_OPTIONS } from "@/constants/canvas";
import type { CanvasEdge, CanvasNode, FlowNode } from "@/types";
import { nodeFrameSize } from "@/utils/canvas/node-frame";
import { newNodeLabel } from "@/utils/canvas/node-label";
import { placeBeside } from "@/utils/canvas/place-beside";

import { PLUGIN_IMAGE_FILE_NAME, pluginImageSize } from "./image";
import type { CreatePluginImage } from "./result";

/** 创建可显示上传进度的结果节点，并按插件意图规划源图连线。 */
export function buildPluginImageOutput({
  source,
  nodes,
  intent,
  image,
  newId = () => crypto.randomUUID(),
}: {
  source: CanvasNode;
  nodes: FlowNode[];
  intent: CreatePluginImage;
  image: { width: number; height: number };
  newId?: () => string;
}): { node: CanvasNode; edge?: CanvasEdge } {
  const { aspect } = pluginImageSize(image, intent);
  return buildPluginImageFileOutput({
    source,
    nodes,
    aspect,
    fileName: PLUGIN_IMAGE_FILE_NAME,
    intent,
    newId,
  });
}

/** 将插件产出的任意已校验图片放入画布，连线和进度仍由宿主生成。 */
export function buildPluginImageFileOutput({
  source,
  nodes,
  aspect,
  fileName,
  kind = "image",
  intent,
  newId = () => crypto.randomUUID(),
}: {
  source: CanvasNode;
  nodes: FlowNode[];
  aspect: number;
  fileName: string;
  kind?: "image" | "video";
  intent: { label?: string; linkFromSource?: boolean };
  newId?: () => string;
}): { node: CanvasNode; edge?: CanvasEdge } {
  const size = nodeFrameSize(aspect);
  const node: CanvasNode = {
    id: newId(),
    type: "canvas",
    position: placeBeside({ source, nodes, size }),
    ...size,
    data: {
      kind,
      mediaType: kind,
      status: "running",
      uploadProgress: 0,
      uploaded: true,
      mediaAspect: aspect,
      fileName,
      label: newNodeLabel(
        intent.label ?? source.data.label,
        nodes.map((item) => item.data.label),
      ),
    },
  };
  if (intent.linkFromSource === false) return { node };
  return {
    node,
    edge: {
      id: newId(),
      source: source.id,
      target: node.id,
      sourceHandle: null,
      targetHandle: null,
      ...ANIMATED_EDGE_OPTIONS,
    },
  };
}
