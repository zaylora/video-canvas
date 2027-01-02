import { expect, test } from "bun:test";
import { getBezierPath, Position } from "@xyflow/react";
import type { CanvasEdge, FlowNode } from "@/types";
import {
  overviewDragIds,
  overviewDropTargets,
  overviewMoveChanges,
  splitOverviewScene,
  overviewMarqueeIds,
} from "@/components/canvas-editor/gpu/overview-gesture";
import {
  clipOverviewGeometry,
  createOverviewScene,
  overviewEdgePath,
  overviewGroupBorder,
  hitOverviewCard,
  nextOverviewDetail,
  overviewMinimumZoom,
  projectOverviewNodes,
  restoreOverviewHidden,
  visibleOverviewCards,
} from "@/components/canvas-editor/gpu/overview-scene";

test("远景只准备缓冲区内的卡片与组框，保留两端都在屏外的跨屏连线", () => {
  const inside = { id: "visible", x: 10, y: 10, width: 20, height: 20 };
  const left = { ...inside, id: "left", x: -100 };
  const right = { ...inside, id: "right", x: 200 };
  const edge = { source: left, target: right, path: "bezier" as const };
  const visibleGroup = { ...inside, id: "group", label: "在视口内" };
  const scene = {
    cards: [inside, left, right],
    groups: [visibleGroup, { ...right, label: "在视口外" }],
    lines: [edge],
  };
  const rendered = clipOverviewGeometry(scene, { x: 0, y: 0, width: 100, height: 100 });
  expect(rendered.cards).toEqual([inside]);
  expect(rendered.groups).toEqual([visibleGroup]);
  expect(rendered.lines).toEqual([edge]);
});

test("远景拖动时给节点中心落入的最上层组加描边，整组移动不触发入组", () => {
  const card = { id: "moving", x: 0, y: 0, width: 100, height: 80 };
  const groups = [
    { id: "back", x: 100, y: 0, width: 400, height: 200, label: "后" },
    { id: "front", x: 130, y: 0, width: 300, height: 200, label: "前" },
  ];
  const delta = { x: 100, y: 0 };
  expect(overviewDropTargets([card], groups, new Set(["moving"]), delta)).toEqual([groups[1]]);
  expect(overviewDropTargets([card], groups, new Set(["moving"]), { x: 0, y: 0 })).toEqual([]);
  expect(overviewDropTargets([card], groups, new Set(["front"]), delta)).toEqual([]);
});

const group: FlowNode = {
  id: "g",
  type: "group",
  position: { x: 1000, y: 500 },
  width: 800,
  height: 600,
  data: { label: "组" },
};
const card: FlowNode = {
  id: "n",
  type: "canvas",
  parentId: group.id,
  position: { x: 60, y: 70 },
  width: 400,
  height: 200,
  selected: true,
  data: { kind: "image", label: "镜头", src: "/files/frame.png", mediaType: "image" },
};

test("远景使用组内节点的世界坐标，双击命中卡片并请求远景小图", () => {
  const scene = createOverviewScene([group, card], []);
  expect(scene.cards[0]).toMatchObject({
    id: "n",
    x: 1060,
    y: 570,
    selected: true,
    preview: "/files/frame.png?v=thumb&size=overview",
  });
  expect(hitOverviewCard(scene, { x: 1120, y: 620 })?.id).toBe("n");
  expect(hitOverviewCard(scene, { x: 1040, y: 520 })).toBeUndefined();
  expect(
    overviewMinimumZoom({ width: 160000, height: 80000 }, { width: 1440, height: 900 }),
  ).toBeLessThan(0.01);
});

test("远景连线使用近景的曲线路径，并保留端点和连线选中态", () => {
  const target: FlowNode = {
    ...card,
    id: "target",
    position: { x: 200, y: 300 },
    parentId: undefined,
    selected: false,
  };
  const scene = createOverviewScene(
    [group, card, target],
    [{ id: "a", source: card.id, target: target.id, selected: true }],
  );
  const [line] = scene.lines;
  expect(line.selected).toBe(true);
  expect(line.source.selected).toBe(true);
  expect(overviewEdgePath(line)).toBe(
    getBezierPath({
      sourceX: 1460,
      sourceY: 670,
      targetX: 200,
      targetY: 400,
      sourcePosition: Position.Right,
      targetPosition: Position.Left,
    })[0],
  );
});

test("远景保留图片原地址、组框色和标签色，视频只使用封面", () => {
  const picture = { ...card, data: { ...card.data, src: "https://example.test/still.png" } };
  const hostedImage = { ...card, id: "hosted" };
  const video: FlowNode = {
    ...card,
    id: "video",
    data: { kind: "video", label: "成片", src: "/files/clip.mp4", mediaType: "video" },
  };
  const scene = createOverviewScene(
    [
      { ...group, data: { label: "组", color: "blue", labelColor: "orange" } },
      picture,
      video,
      hostedImage,
    ],
    [],
  );
  expect(scene.cards[0]).toMatchObject({ preview: "https://example.test/still.png" });
  expect(scene.cards[0]).not.toHaveProperty("label");
  expect(scene.cards[1]).toMatchObject({ preview: "/files/clip.mp4?v=poster&size=overview" });
  expect(scene.cards[1].previewFallback).toBeUndefined();
  expect(scene.cards[2].previewFallback).toBe("/files/frame.png");
  expect(scene.groups[0]).toMatchObject({ color: "blue", labelColor: "orange", label: "组" });
});

test("受限缩略图失败不从原件绕行，旧投影仍沿用原先的受限图片", () => {
  const src = "/api/v1/canvas-media/c1/a2";
  const scene = createOverviewScene(
    [src, src + "?variants=1"].map((url, i) => ({
      ...card,
      id: String(i),
      data: { ...card.data, src: url },
    })),
    [],
  );
  expect(scene.cards[0].preview).toBe(src);
  expect(scene.cards[1].preview).toBe(src + "?variants=1&v=thumb&size=overview");
  expect(scene.cards[1].previewFallback).toBeUndefined();
});

test("远景组框使用近景的细虚线描边，选中后取主题选中色", () => {
  expect(overviewGroupBorder({ selected: false, color: "blue" })).toEqual({
    token: "--group-blue",
    opacity: 0.4,
    width: 1,
  });
  expect(overviewGroupBorder({ selected: true, color: "blue" })).toEqual({
    token: "--node-ring",
    opacity: 1,
    width: 1,
  });
});

test("远景移到图谱另一端时会选取当前视口里的封面", () => {
  const offscreen: FlowNode[] = Array.from({ length: 75 }, (_, index) => ({
    ...card,
    id: `off-${index}`,
    parentId: undefined,
    position: { x: index * 500, y: 0 },
  }));
  const visible = createOverviewScene(
    [...offscreen, { ...card, parentId: undefined, position: { x: 40000, y: 300 } }],
    [],
  );
  expect(
    visibleOverviewCards(visible.cards, { x: 39900, y: 200, width: 700, height: 600 }).map(
      ({ id }) => id,
    ),
  ).toEqual([card.id]);
});

test("低于 20% 进入 GPU 远景，放大到 22% 回近景", () => {
  expect(nextOverviewDetail(false, 0.2)).toBe(false);
  expect(nextOverviewDetail(false, 0.199)).toBe(true);
  expect(nextOverviewDetail(false, 0.21)).toBe(false);
  expect(nextOverviewDetail(true, 0.21)).toBe(true);
  expect(nextOverviewDetail(true, 0.22)).toBe(false);
});

test("远景仅隐藏渲染投影，节点替换会恢复自身的 hidden 属性", () => {
  const original = [group, { ...card, hidden: false }];
  const projected = projectOverviewNodes(original);
  expect(projected.every((node) => node.hidden)).toBe(true);
  expect(original[0].hidden).toBeUndefined();
  expect(restoreOverviewHidden({ ...projected[0], selected: true }, original[0])).toEqual({
    ...group,
    selected: true,
  });
  expect(restoreOverviewHidden(projected[1], original[1]).hidden).toBe(false);
});

test("远景拖组选中的组和成员时，只提交组的相对位置，画面同时移动成员", () => {
  const selected = { ...group, selected: true };
  const target = {
    ...card,
    id: "target",
    parentId: undefined,
    position: { x: 0, y: 0 },
    selected: false,
  };
  const nodes = [selected, card, target];
  const edges: CanvasEdge[] = [{ id: "edge", source: card.id, target: target.id }];
  const ids = overviewDragIds(nodes, group.id);
  expect([...ids]).toEqual([group.id]);
  expect(overviewMoveChanges(nodes, ids, { x: 40, y: -10 })).toEqual([
    { id: group.id, type: "position", position: { x: 1040, y: 490 }, dragging: false },
  ]);
  const split = splitOverviewScene(createOverviewScene(nodes, edges), ids);
  expect(split.moving.cards.map(({ id }) => id)).toEqual([card.id]);
  expect(split.still.cards.map(({ id }) => id)).toEqual([target.id]);
  expect(split.crossing).toHaveLength(1);
});

test("远景框选和多选拖动使用世界坐标，拖回起点时无需提交", () => {
  const target = {
    ...card,
    id: "target",
    parentId: undefined,
    position: { x: 0, y: 0 },
    selected: true,
  };
  const nodes = [group, card, target];
  expect(
    overviewMarqueeIds(createOverviewScene(nodes, []), { x: 1, y: 1, width: 1500, height: 650 }),
  ).toEqual(new Set([card.id, target.id]));
  const ids = overviewDragIds(nodes, card.id);
  expect([...ids]).toEqual([card.id, target.id]);
  expect(overviewMoveChanges(nodes, ids, { x: 0, y: 0 })).toEqual([]);
  expect(overviewMoveChanges(nodes, ids, { x: 120, y: 0 })).toHaveLength(2);
});

test("远端先移动节点后，远景松手仍从本次手势的起点计算落点", () => {
  const before = new Map([[card.id, { position: card.position, parentId: group.id }]]);
  const ids = new Set([card.id]);
  const remote = { ...card, position: { x: 700, y: 800 } };
  expect(overviewMoveChanges([remote], ids, { x: 20, y: 30 }, before)[0]?.position).toEqual({
    x: 80,
    y: 100,
  });
  expect(overviewMoveChanges([], ids, { x: 20, y: 30 }, before)).toEqual([]);
  expect(
    overviewMoveChanges([{ ...remote, parentId: undefined }], ids, { x: 20, y: 30 }, before),
  ).toEqual([]);
  const scene = createOverviewScene([group, remote], []);
  const anchored = splitOverviewScene(scene, ids, new Map([[card.id, { x: 1060, y: 570 }]]));
  expect(anchored.moving.cards[0]).toMatchObject({ x: 1060, y: 570 });
});

test("远景卡片区分剧本、音频、图像和视频，任务状态保留，剧本正文不进入绘制数据", () => {
  const nodes: FlowNode[] = (["script", "audio", "image", "video"] as const).map((kind, i) => ({
    ...card,
    id: kind,
    data: {
      kind,
      label: "节点",
      prompt: "不可显示的长正文",
      status: i === 2 ? "running" : i === 3 ? "error" : "idle",
    },
  }));
  const scene = createOverviewScene(nodes, []);
  expect(scene.cards.map((c) => c.kind)).toEqual(["script", "audio", "image", "video"]);
  expect(scene.cards.map((c) => c.status)).toEqual([undefined, undefined, "running", "error"]);
  expect(JSON.stringify(scene.cards)).not.toContain("不可显示的长正文");
  expect(scene.cards.every((item) => !item.preview)).toBe(true);
});
