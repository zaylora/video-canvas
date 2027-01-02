import { expect, mock, test } from "bun:test";
import { useState } from "react";
import { ReactFlowProvider } from "@xyflow/react";
import { useCanvasTool } from "@/components/canvas/hooks/use-canvas-tool";
import { useOverviewGesture } from "@/components/canvas-editor/gpu/use-overview-gesture";
import type { OverviewScene } from "@/components/canvas-editor/gpu/overview-scene";
import { SelectionFanHandle } from "@/components/canvas-editor/selection-fan-handle";
import { installDom } from "@/tests/helpers/dom";
import type { CanvasNode, PendingGroup } from "@/types";

test("缩放进出远景时保留当前工具", async () => {
  const dom = await installDom();
  function Tools() {
    const [overview, setOverview] = useState(false);
    const { tool, activeTool, setTool } = useCanvasTool();
    return (
      <>
        <button aria-pressed={overview} onClick={() => setOverview(!overview)}>
          远景
        </button>
        <button aria-pressed={tool === "select"} onClick={() => setTool("select")}>
          选择
        </button>
        <button aria-pressed={tool === "pan"} onClick={() => setTool("pan")}>
          抓手
        </button>
        <div data-tool={activeTool} />
      </>
    );
  }
  const { container, unmount } = await dom.mount(<Tools />);
  const [zoom, select, pan] = container.querySelectorAll("button");
  try {
    expect(container.querySelector("[data-tool=smart]")).not.toBeNull();
    await dom.click(select);
    expect(select.getAttribute("aria-pressed")).toBe("true");
    await dom.click(zoom);
    expect(zoom.getAttribute("aria-pressed")).toBe("true");
    expect(select.getAttribute("aria-pressed")).toBe("true");
    expect(container.querySelector("[data-tool=select]")).not.toBeNull();
    await dom.click(pan);
    await dom.click(zoom);
    expect(zoom.getAttribute("aria-pressed")).toBe("false");
    expect(pan.getAttribute("aria-pressed")).toBe("true");
    expect(container.querySelector("[data-tool=pan]")).not.toBeNull();
  } finally {
    await unmount();
    dom.restore();
  }
});

test("远景多选把手接收点击和拖动，连线预览使用隐藏节点的尺寸", async () => {
  const dom = await installDom();
  const nodes: CanvasNode[] = ["a", "b"].map((id, i) => ({
    id,
    type: "canvas",
    hidden: true,
    position: { x: i * 100, y: 0 },
    ...(i === 0 ? { width: 80, height: 40 } : {}),
    data: { kind: "image", label: id },
  }));
  const onFanOut = mock((_screen: { x: number; y: number }, _group: PendingGroup) => {});
  function Surface() {
    const gesture = useOverviewGesture({
      enabled: true,
      marqueeOnBlank: true,
      scene: { cards: [], groups: [], lines: [] },
      toWorld: (point) => point,
      getDragIds: (id) => new Set([id]),
      onMove: () => {},
      onSelect: () => {},
    });
    return (
      <div
        onPointerDownCapture={gesture.start}
        onPointerMoveCapture={gesture.move}
        onPointerUpCapture={(event) => gesture.finish(event, true)}
      >
        <div className="react-flow__pane">
          <SelectionFanHandle ids={["a", "b"]} x={676} y={162} onFanOut={onFanOut} />
        </div>
      </div>
    );
  }
  const { container, unmount } = await dom.mount(
    <ReactFlowProvider initialNodes={nodes}>
      <Surface />
    </ReactFlowProvider>,
  );
  try {
    const button = container.querySelector("button")!;
    Object.assign(button, { setPointerCapture() {}, releasePointerCapture() {} });
    const pointer = (type: string, clientX: number) =>
      button.dispatchEvent(
        Object.assign(new dom.win.MouseEvent(type, { bubbles: true, clientX, clientY: 20 }), {
          pointerId: 1,
          pointerType: "mouse",
        }),
      );
    const group = {
      nodeIds: ["a", "b"],
      froms: [
        { x: 80, y: 20 },
        { x: 676, y: 162 },
      ],
    };
    await dom.act(() => {
      pointer("pointerdown", 210);
      pointer("pointerup", 210);
    });
    expect(onFanOut).toHaveBeenCalledTimes(1);
    expect(onFanOut.mock.calls[0]?.[1]).toEqual(group);
    await dom.act(() => {
      pointer("pointerdown", 210);
      pointer("pointermove", 300);
      pointer("pointerup", 300);
    });
    expect(onFanOut).toHaveBeenLastCalledWith({ x: 300, y: 20 }, group);
  } finally {
    await unmount();
    dom.restore();
  }
});

test("远景选择模式可直接从空白处拖出选区", async () => {
  const dom = await installDom();
  const scene: OverviewScene = {
    cards: [{ id: "node", x: 20, y: 20, width: 80, height: 50 }],
    groups: [],
    lines: [],
  };
  const onSelect = mock((_ids: ReadonlySet<string>) => {});
  function Surface() {
    const gesture = useOverviewGesture({
      enabled: true,
      marqueeOnBlank: true,
      scene,
      toWorld: (point) => point,
      getDragIds: (id) => new Set([id]),
      onMove: () => {},
      onSelect,
    });
    return (
      <div
        onPointerDownCapture={gesture.start}
        onPointerMoveCapture={gesture.move}
        onPointerUpCapture={(event) => gesture.finish(event, true)}
      >
        <div className="react-flow__pane" />
      </div>
    );
  }
  const { container, unmount } = await dom.mount(<Surface />);
  try {
    const pane = container.querySelector(".react-flow__pane")!;
    await dom.act(() => {
      for (const [type, position] of [
        ["pointerdown", 0],
        ["pointermove", 50],
        ["pointerup", 50],
      ] as const) {
        pane.dispatchEvent(
          Object.assign(
            new dom.win.MouseEvent(type, { bubbles: true, clientX: position, clientY: position }),
            { pointerId: 1, pointerType: "mouse" },
          ),
        );
      }
    });
    expect(onSelect).toHaveBeenCalledWith(new Set(["node"]));
  } finally {
    await unmount();
    dom.restore();
  }
});

test("智能工具只在手势之间切换，提前放开 Shift 和空格、取消或失焦后不粘键", async () => {
  const dom = await installDom();
  function Surface() {
    const { tool, activeTool, setTool } = useCanvasTool();
    return (
      <div data-canvas-root data-tool={activeTool} data-fixed={tool}>
        <div className="react-flow__pane" />
        <button onClick={() => setTool("pan")}>抓手</button>
        <input />
      </div>
    );
  }
  const { container, unmount } = await dom.mount(<Surface />);
  const root = container.querySelector("[data-tool]")!;
  const pane = container.querySelector(".react-flow__pane")!;
  const active = () => root.getAttribute("data-tool");
  const keyboard = (code: string, up = false, target: EventTarget = window) =>
    dom.act(() => {
      target.dispatchEvent(
        new dom.win.KeyboardEvent(up ? "keyup" : "keydown", {
          code,
          key: code === "Space" ? " " : "Shift",
          bubbles: true,
          cancelable: true,
        }),
      );
    });
  const pointer = (type: string, id = 1) =>
    dom.act(() => {
      pane.dispatchEvent(
        Object.assign(new dom.win.MouseEvent(type, { bubbles: true }), {
          pointerId: id,
          isPrimary: true,
        }),
      );
    });
  try {
    expect(active()).toBe("smart");
    await keyboard("ShiftLeft");
    expect(active()).toBe("select");
    expect(root.getAttribute("data-fixed")).toBe("smart");
    await pointer("pointerdown");
    await keyboard("ShiftLeft", true);
    await keyboard("Space");
    expect(active()).toBe("select");
    await keyboard("Space", true);
    await pointer("pointerup", 2);
    expect(active()).toBe("select");
    await pointer("pointerup");
    expect(active()).toBe("smart");
    await keyboard("Space");
    await pointer("pointerdown");
    await keyboard("Space", true);
    expect(active()).toBe("pan");
    await pointer("pointercancel");
    expect(active()).toBe("smart");
    await pointer("pointerdown");
    await keyboard("ShiftLeft");
    await dom.click(container.querySelector("button"));
    expect(active()).toBe("smart");
    await dom.act(() => {
      window.dispatchEvent(new dom.win.Event("blur"));
    });
    expect(active()).toBe("smart");
    await keyboard("Space", false, container.querySelector("input")!);
    await keyboard("ShiftRight", false, container.querySelector("input")!);
    expect(active()).toBe("smart");
    await dom.click(container.querySelector("button"));
    await keyboard("ShiftRight");
    expect(active()).toBe("pan");
  } finally {
    await unmount();
    dom.restore();
  }
});
