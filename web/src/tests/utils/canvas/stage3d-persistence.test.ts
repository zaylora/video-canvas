import { describe, expect, test } from "bun:test";

import { deserializeGraph, serializeGraph } from "@/utils/canvas/canvas-persistence";
import { restoreNodes } from "@/utils/canvas/history";
import { createDefaultScene } from "@/utils/director/scene";

const stage = {
  version: 2,
  duration: 5,
  actors: [],
  props: [],
  activeCameraId: "c1",
  cameras: [
    {
      id: "c1",
      label: "机位",
      position: [0, 2, 5],
      target: [0, 1, 0],
      fov: 50,
      aspectRatio: "16:9",
    },
  ],
};

function load(stage3d: unknown, scene?: unknown) {
  return deserializeGraph(
    JSON.parse(
      JSON.stringify({
        nodes: [
          {
            id: "d",
            type: "canvas",
            position: { x: 0, y: 0 },
            data: { kind: "director", label: "导演台", stage3d, scene },
          },
          {
            id: "s",
            type: "canvas",
            position: { x: 100, y: 0 },
            data: { kind: "script", label: "文本", text: "原文" },
          },
        ],
        edges: [],
      }),
    ),
  );
}

function moveScript(stage3d: unknown, scene?: unknown) {
  const { nodes, edges, viewport } = load(stage3d, scene);
  nodes[1].position = { x: 270, y: 50 };
  const saved = serializeGraph(nodes, edges, viewport);
  expect(saved.nodes[1].position).toEqual({ x: 270, y: 50 });
  return saved.nodes[0].data;
}

describe("普通画布编辑不迁移导演台存档", () => {
  test("仅有新版舞台时，不添加旧场景或补写静态机位关键帧", () => {
    const saved = moveScript(stage);
    expect(saved).not.toHaveProperty("scene");
    expect(saved).toHaveProperty("stage3d", stage);
  });
  test("旧版、未来版本和损坏的原始值经过整图保存仍然存在", () => {
    for (const value of [
      { ...stage, version: 1 },
      { version: 99, custom: { keep: true } },
      null,
      "broken",
      false,
      0,
    ]) {
      const saved = moveScript(value);
      expect(saved).toHaveProperty("stage3d", value);
      expect(saved).not.toHaveProperty("scene");
    }
  });
  test("旧场景作为恢复副本时，其原始字段不能被读档规整丢弃", () => {
    const backup = { ...createDefaultScene(), legacyField: "keep" };
    const saved = moveScript(stage, backup);
    expect(saved).toHaveProperty("scene", backup);
    expect(saved).toHaveProperty("stage3d", stage);
  });
  test("旧场景副本不直接交给旧预览，修改预览也不能覆盖副本", () => {
    for (const backup of [null, { version: 99 }, createDefaultScene()]) {
      const { nodes, edges, viewport } = load(stage, backup);
      expect(nodes[0].data).not.toHaveProperty("scene");
      Object.assign(nodes[0].data, { scene: createDefaultScene() });
      const saved = serializeGraph(nodes, edges, viewport);
      expect(saved.nodes[0].data).toHaveProperty("scene", backup);
      expect(saved.nodes[0].data).not.toHaveProperty("stage3dBackup");
    }
  });
  test("其他节点的同名字段不能作为舞台持久化", () => {
    const { nodes, edges, viewport } = load(stage);
    Object.assign(nodes[1].data, { stage3d: stage });
    expect(serializeGraph(nodes, edges, viewport).nodes[1].data).not.toHaveProperty("stage3d");
  });
  test("撤销或重做画布移动不回滚当前舞台或恢复已移除的旧场景", () => {
    const previous = load({ ...stage, version: 1 }, createDefaultScene());
    const current = load(stage);
    const restored = restoreNodes(previous.nodes, current.nodes);
    const data = serializeGraph(restored, [], current.viewport).nodes[0].data;
    expect(data).toHaveProperty("stage3d", stage);
    expect(data).not.toHaveProperty("scene");
  });
});
