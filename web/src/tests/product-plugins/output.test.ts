import { expect, test } from "bun:test";

import { buildPluginImageOutput } from "@/product-plugins/output";
import { FULL_CROP } from "@/product-plugins/result";
import type { CanvasNode } from "@/types";

const source: CanvasNode = {
  id: "source",
  type: "canvas",
  position: { x: 20, y: 100 },
  width: 400,
  height: 200,
  data: { kind: "image", label: "原图", status: "done" },
};

test("新建图片在实际导出前就有上传状态，默认从源节点连线", () => {
  const ids = ["result", "edge"];
  const { node, edge } = buildPluginImageOutput({
    source,
    nodes: [source],
    intent: { type: "create-node", crop: FULL_CROP, rotation: 90 },
    image: { width: 1200, height: 600 },
    newId: () => ids.shift()!,
  });
  expect(node.data).toMatchObject({
    status: "running",
    uploadProgress: 0,
    uploaded: true,
    mediaAspect: 0.5,
  });
  expect(node.data.src).toBeUndefined();
  expect(node.position.x).toBeGreaterThan(source.position.x + 400);
  expect(edge).toMatchObject({ id: "edge", source: "source", target: "result" });
});

test("插件只能选择省略这条源图连线", () => {
  const plan = buildPluginImageOutput({
    source,
    nodes: [source],
    intent: { type: "create-node", crop: FULL_CROP, rotation: 0, linkFromSource: false },
    image: { width: 1, height: 1 },
  });
  expect(plan.edge).toBeUndefined();
});
