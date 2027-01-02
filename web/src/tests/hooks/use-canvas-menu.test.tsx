import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { Position, ReactFlowProvider, useReactFlow, type HandleType } from "@xyflow/react";
import { useLayoutEffect, useState } from "react";
import { toast } from "sonner";

import { useCanvasMenu } from "@/hooks/use-canvas-menu";
import { type DomEnv, installDom } from "@/tests/helpers/dom";
import type { CanvasEdge, CanvasNode, NodeKind } from "@/types";

const node = (id: string, kind: NodeKind, x: number, assetId?: string): CanvasNode => ({
  id,
  position: { x, y: 0 },
  measured: { width: 100, height: 100 },
  data: { kind, label: id, assetId },
});
const nodes = [
  node("large", "image", 0, "9007199254740993"),
  node("video", "video", 200),
  node("safe", "image", 400, "7"),
];

let dom: DomEnv;
beforeAll(async () => {
  dom = await installDom();
});
afterAll(() => dom.restore());

async function setup() {
  let api: ReturnType<typeof useCanvasMenu>;
  let edges: CanvasEdge[];
  let release: (id: string, type: HandleType, x: number, handle?: string) => void;
  function Probe() {
    const { getInternalNode } = useReactFlow<CanvasNode>();
    const [, setNodes] = useState(nodes);
    const [current, setEdges] = useState<CanvasEdge[]>([]);
    const menu = useCanvasMenu({ setNodes, setEdges });
    useLayoutEffect(() => {
      api = menu;
      edges = current;
      release = (id, type, x, handle) => {
        const from = { x: 0, y: 0 };
        const to = { x, y: 50 };
        const fromPosition = type === "source" ? Position.Right : Position.Left;
        const size = { width: 1, height: 1 };
        const toPosition = type === "source" ? Position.Left : Position.Right;
        menu.onConnectEnd(new MouseEvent("mouseup", { clientX: x, clientY: 50 }), {
          from,
          fromPosition,
          fromNode: getInternalNode(id)!,
          fromHandle: { ...from, ...size, nodeId: id, type, position: fromPosition },
          to,
          toNode: handle ? getInternalNode(handle)! : null,
          toHandle: handle
            ? {
                ...to,
                ...size,
                nodeId: handle,
                type: type === "source" ? "target" : "source",
                position: toPosition,
              }
            : null,
          toPosition: handle ? toPosition : null,
          isValid: handle ? false : null,
          pointer: to,
        });
      };
    });
    return null;
  }
  const view = await dom.mount(
    <ReactFlowProvider initialNodes={nodes}>
      <Probe />
    </ReactFlowProvider>,
  );
  const info = spyOn(toast, "info").mockImplementation(() => "");
  return {
    info,
    menu: () => api,
    edges: () => edges,
    act: dom.act,
    drop: (...args: Parameters<typeof release>) => dom.act(() => release(...args)),
    async close() {
      info.mockRestore();
      await view.unmount();
    },
  };
}

test("超限图片正反拖到连接点或节点上，松手只提示一次，不连线也不弹空白菜单", async () => {
  const t = await setup();
  try {
    for (const handle of [true, false]) {
      await t.drop("large", "source", 250, handle ? "video" : undefined);
      await t.drop("video", "target", 50, handle ? "large" : undefined);
      expect(t.menu().menu).toBeNull();
      expect(t.edges()).toEqual([]);
    }
    expect(t.info).toHaveBeenCalledTimes(4);
    for (const [hint] of t.info.mock.calls) expect(hint).toContain("参考图片编号");
  } finally {
    await t.close();
  }
});

test("连接点校验后素材发生变化时，松手重新检查，仍能反拖连接正常图片", async () => {
  const t = await setup();
  try {
    await t.act(() =>
      t
        .menu()
        .onConnect({ source: "large", target: "video", sourceHandle: null, targetHandle: null }),
    );
    await t.drop("large", "source", 250, "video");
    expect(t.edges()).toEqual([]);
    expect(t.info).toHaveBeenCalledTimes(1);
    await t.drop("video", "target", 450);
    expect(t.edges()).toMatchObject([{ source: "safe", target: "video" }]);
    expect(t.info).toHaveBeenCalledTimes(1);
  } finally {
    await t.close();
  }
});

test("超限图片落在空白处仍可选剪辑，多选新建视频只连可用图片并说明跳过原因", async () => {
  const t = await setup();
  try {
    await t.drop("large", "source", 900);
    expect(t.menu().pending?.nodeId).toBe("large");
    await t.act(() => t.menu().addNode("cut"));
    expect(t.edges().map((edge) => edge.source)).toEqual(["large"]);
    expect(t.info).not.toHaveBeenCalled();
    await t.act(() =>
      t.menu().openGroupMenu({ x: 900, y: 300 }, { nodeIds: ["large", "safe"], froms: [] }),
    );
    await t.act(() => t.menu().addNode("video"));
    expect(t.edges().map((edge) => edge.source)).toEqual(["large", "safe"]);
    expect(t.info).toHaveBeenCalledTimes(1);
    expect(t.info.mock.calls[0]?.[0]).toContain("参考图片编号");
  } finally {
    await t.close();
  }
});
