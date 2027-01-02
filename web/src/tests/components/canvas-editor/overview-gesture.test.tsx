import { expect, mock, test } from "bun:test";
import { ReactFlow, ReactFlowProvider, useReactFlow, type XYPosition } from "@xyflow/react";
import { useOverviewGesture } from "@/components/canvas-editor/gpu/use-overview-gesture";
import type { OverviewScene } from "@/components/canvas-editor/gpu/overview-scene";
import { installDom } from "@/tests/helpers/dom";

/** 10% 远景中，卡片在屏幕 [30,60]，组框在 [20,80]。两者都绘在 pane 上。 */
const scene: OverviewScene = {
  cards: [{ id: "card", parentId: "group", x: 300, y: 300, width: 300, height: 300 }],
  groups: [{ id: "group", label: "组", x: 200, y: 200, width: 600, height: 600 }],
  lines: [],
};

async function mountOverview(marqueeOnBlank: boolean) {
  const dom = await installDom();
  const onMove = mock((_ids: ReadonlySet<string>, _delta: XYPosition) => {});
  const onSelect = mock((_ids: ReadonlySet<string>) => {});
  const onPan = mock((_point: XYPosition) => {});
  function Surface() {
    const flow = useReactFlow();
    const gesture = useOverviewGesture({
      enabled: true,
      marqueeOnBlank,
      scene,
      toWorld: (point) => flow.screenToFlowPosition(point, { snapToGrid: false }),
      getDragIds: (id) => new Set([id]),
      onMove,
      onSelect,
    });
    return (
      <div
        onPointerDownCapture={gesture.start}
        onPointerMoveCapture={gesture.move}
        onPointerUpCapture={(event) => gesture.finish(event, true)}
        onPointerCancelCapture={(event) => gesture.finish(event, false)}
        onMouseDownCapture={(event) => {
          if (gesture.pending()) event.stopPropagation();
        }}
      >
        <ReactFlow
          minZoom={0.05}
          defaultViewport={{ x: 0, y: 0, zoom: 0.1 }}
          selectionKeyCode={null}
          panOnDrag={marqueeOnBlank ? [1] : [0, 1]}
          onMove={(_, viewport) => onPan(viewport)}
        />
      </div>
    );
  }
  const { unmount, container } = await dom.mount(
    <ReactFlowProvider>
      <Surface />
    </ReactFlowProvider>,
  );
  const pane = container.querySelector(".react-flow__pane")!;
  const pointer = (type: string, position: number) => {
    const event = new dom.win.MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      clientX: position,
      clientY: position,
      view: dom.win,
    });
    pane.dispatchEvent(Object.assign(event, { pointerId: 1, pointerType: "mouse" }));
  };
  const drag = (from: number, to: number, cancel = false) =>
    dom.act(() => {
      pointer("pointerdown", from);
      pointer("mousedown", from);
      pointer("pointermove", to);
      pointer("mousemove", to);
      pointer(cancel ? "pointercancel" : "pointerup", to);
      pointer("mouseup", to);
    });
  return {
    drag,
    onMove,
    onSelect,
    onPan,
    async close() {
      await unmount();
      dom.restore();
    },
  };
}

test("智能远景从空白拖过卡片时只平移视口", async () => {
  const view = await mountOverview(false);
  try {
    await view.drag(5, 40);
    expect(view.onPan).toHaveBeenLastCalledWith({ x: 35, y: 35, zoom: 0.1 });
    expect(view.onMove).not.toHaveBeenCalled();
    expect(view.onSelect).not.toHaveBeenCalled();
  } finally {
    await view.close();
  }
});

test("智能远景按下时优先命中组内卡片，组框空白则整组移动，拖到画布空白仍不平移", async () => {
  const view = await mountOverview(false);
  try {
    await view.drag(40, 120);
    await view.drag(70, 120);
    expect(view.onMove.mock.calls.map(([ids, delta]) => [ids, delta])).toEqual([
      [new Set(["card"]), { x: 800, y: 800 }],
      [new Set(["group"]), { x: 500, y: 500 }],
    ]);
    expect(view.onPan).not.toHaveBeenCalled();
    expect(view.onSelect).not.toHaveBeenCalled();
  } finally {
    await view.close();
  }
});

test("远景框选只选相交卡片，取消和点击不提交，下一次可以继续框选", async () => {
  const view = await mountOverview(true);
  try {
    await view.drag(5, 40, true);
    await view.drag(40, 41);
    await view.drag(5, 40);
    expect(view.onSelect).toHaveBeenCalledTimes(1);
    expect(view.onSelect).toHaveBeenCalledWith(new Set(["card"]));
    expect(view.onPan).not.toHaveBeenCalled();
    expect(view.onMove).not.toHaveBeenCalled();
  } finally {
    await view.close();
  }
});
