import { expect, test } from "bun:test";
import { ReactFlowProvider, useStoreApi, type Viewport } from "@xyflow/react";
import { useLayoutEffect } from "react";

/** 在临时挂载 window 之前初始化 Motion，避免它把一次性的测试窗口当作常驻浏览器。 */
import "motion/react";
import { installDom } from "@/tests/helpers/dom";

/** 挂真实的 React Flow，确保一次输入不会同时走自定义调度和默认滚轮处理。 */
async function mountSurface(mode: "pan" | "zoom") {
  const dom = await installDom();
  const { useSettingsStore } = await import("@/store");
  const { CanvasFlowSurface } = await import("@/components/canvas-editor/canvas-workspace");
  /** React Flow 初始化时缓存渲染区尺寸，零尺寸无法计算定位动画的插值。 */
  const rect = dom.win.HTMLElement.prototype.getBoundingClientRect;
  dom.win.HTMLElement.prototype.getBoundingClientRect = function () {
    return this.classList.contains("react-flow__renderer")
      ? new dom.win.DOMRect(40, 20, 520, 320)
      : rect.call(this);
  };
  const original = useSettingsStore.getState().wheelMode;
  useSettingsStore.setState({ wheelMode: mode });
  const moves: Viewport[] = [];
  const starts: (string | undefined)[] = [];
  const ends: Viewport[] = [];
  let store!: ReturnType<typeof useStoreApi>;
  function Probe() {
    const flow = useStoreApi();
    useLayoutEffect(() => {
      store = flow;
    }, [flow]);
    return null;
  }
  const { container, unmount } = await dom.mount(
    <ReactFlowProvider initialWidth={520} initialHeight={320}>
      <CanvasFlowSurface
        minimap={false}
        minZoom={0.08}
        onMoveStart={(event) => starts.push(event?.type)}
        onMove={(_, viewport) => moves.push(viewport)}
        onMoveEnd={(_, viewport) => ends.push(viewport)}
      >
        <Probe />
      </CanvasFlowSurface>
    </ReactFlowProvider>,
  );
  const pane = container.querySelector<HTMLElement>(".react-flow__pane")!;
  const wheel = (init: WheelEventInit, target: Element = pane) => {
    const event = new dom.win.WheelEvent("wheel", {
      bubbles: true,
      cancelable: true,
      clientX: 240,
      clientY: 120,
      ...init,
    });
    target.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const nextFrame = () =>
    dom.act(async () => {
      await new Promise<void>((resolve) => dom.win.requestAnimationFrame(() => resolve()));
    });
  const settled = async () => {
    const limit = Date.now() + 1500;
    while (!ends.length && Date.now() < limit) await dom.flush(10);
    expect(ends).toHaveLength(1);
  };
  const cleanup = async () => {
    await unmount();
    useSettingsStore.setState({ wheelMode: original });
    dom.restore();
  };
  return { dom, wheel, nextFrame, settled, moves, starts, ends, cleanup, pane, store };
}

test("同一帧的触控板位移只更新一次，整次滚动只停止一次跟随并保存最终视口", async () => {
  const ctx = await mountSurface("pan");
  try {
    /** 主动推进连续两帧，避免机器繁忙时测试进程被暂停超过真实的手势空闲窗口。 */
    const frames: FrameRequestCallback[] = [];
    ctx.dom.win.requestAnimationFrame = (callback) => frames.push(callback);
    const draw = () => frames.splice(0).forEach((callback) => callback(performance.now()));
    await ctx.dom.act(() => {
      for (let i = 0; i < 16; i++) expect(ctx.wheel({ deltaX: 3, deltaY: -4 })).toBe(true);
      expect(ctx.moves).toHaveLength(0);
      draw();
      expect(ctx.moves).toEqual([{ x: -24, y: 32, zoom: 1 }]);
      ctx.wheel({ deltaY: 2, deltaMode: 1 });
      draw();
      expect(ctx.moves[1]).toEqual({ x: -24, y: 12, zoom: 1 });
      expect(ctx.ends).toHaveLength(0);
    });
    await ctx.settled();
    expect(ctx.starts).toEqual(["wheel"]);
    expect(ctx.ends).toEqual([ctx.moves[1]!]);
  } finally {
    await ctx.cleanup();
  }
}, 30000);

test("滚轮缩放按帧累乘倍率，锚点相对所在画布且遵守动态缩放边界", async () => {
  const ctx = await mountSurface("zoom");
  try {
    await ctx.dom.act(() => {
      for (let i = 0; i < 16; i++) ctx.wheel({ deltaY: -10 });
    });
    await ctx.nextFrame();
    expect(ctx.moves).toHaveLength(1);
    const { x, y, zoom } = ctx.moves[0]!;
    expect(zoom).toBeCloseTo(2 ** 0.32, 9);
    expect(x + 200 * zoom).toBeCloseTo(200, 8);
    expect(y + 100 * zoom).toBeCloseTo(100, 8);
    ctx.wheel({ deltaY: 100000 });
    await ctx.nextFrame();
    expect(ctx.moves.at(-1)?.zoom).toBe(0.08);
    ctx.wheel({ deltaY: -100000 });
    await ctx.nextFrame();
    expect(ctx.moves.at(-1)?.zoom).toBe(2);
  } finally {
    await ctx.cleanup();
  }
});

test("平移模式下混合位移与修饰键缩放，保留每一步的光标锚点", async () => {
  const ctx = await mountSurface("pan");
  try {
    await ctx.dom.act(() => {
      ctx.wheel({ deltaX: 10, deltaY: 20 });
      ctx.wheel({ deltaY: -250, metaKey: true });
      ctx.wheel({ deltaY: -250, ctrlKey: true, clientX: 140 });
    });
    await ctx.nextFrame();
    expect(ctx.moves).toHaveLength(1);
    const { x, y, zoom } = ctx.moves[0]!;
    expect(zoom).toBeCloseTo(2);
    expect(x).toBeCloseTo(100 - (100 - (200 - 205 * Math.SQRT2)) * Math.SQRT2);
    expect(y).toBeCloseTo(-120);
  } finally {
    await ctx.cleanup();
  }
});

test("输入框、弹出层、nowheel 和可滚动正文优先消费滚轮，框选不移动画布", async () => {
  const ctx = await mountSurface("zoom");
  try {
    const node = document.createElement("div");
    node.className = "react-flow__node";
    node.innerHTML =
      '<textarea></textarea><div role="dialog"><span></span></div><div class="nowheel"></div><section style="overflow-y: auto"><p></p></section>';
    ctx.pane.append(node);
    Object.defineProperty(node.querySelector("section")!, "scrollHeight", { value: 1500 });
    for (const child of node.querySelectorAll("textarea,span,.nowheel,p")) {
      expect(ctx.wheel({ deltaY: 10 }, child)).toBe(false);
    }
    const handled: string[] = [];
    ctx.pane.closest(".react-flow")!.addEventListener("wheel", () => handled.push("delegated"));
    const editor = node.querySelector(".nowheel")!;
    editor.addEventListener("wheel", () => handled.push("editor"));
    ctx.wheel({ deltaY: -2, ctrlKey: true }, editor);
    expect(handled).toEqual(["editor", "delegated"]);
    ctx.wheel({ deltaY: 2, ctrlKey: true }, node.querySelector("textarea")!);
    await ctx.nextFrame();
    expect(ctx.moves).toEqual([]);
    await ctx.dom.act(() => ctx.store.setState({ userSelectionActive: true }));
    ctx.wheel({ deltaY: 10 });
    await ctx.nextFrame();
    expect(ctx.starts).toEqual([]);
    expect(ctx.moves).toEqual([]);
  } finally {
    await ctx.cleanup();
  }
});

test("单步、还原与全图定位各有时长，系统减少动态效果时即时定位", async () => {
  const dom = await installDom();
  try {
    const { viewportDuration } = await import("@/components/canvas-editor/viewport");
    expect(viewportDuration("step")).toBe(160);
    expect(viewportDuration("reset")).toBe(200);
    expect(viewportDuration("fit")).toBe(220);
    const query = dom.win.matchMedia("(prefers-reduced-motion: reduce)");
    dom.win.matchMedia = (media) => ({
      ...query,
      matches: media === "(prefers-reduced-motion: reduce)",
    });
    for (const action of ["step", "reset", "fit"] as const)
      expect(viewportDuration(action)).toBe(0);
  } finally {
    dom.restore();
  }
});

test("平移模式保留 Shift 横移，Mac 触控板捏合按原有灵敏度合帧", async () => {
  const ctx = await mountSurface("pan");
  try {
    Object.defineProperty(ctx.dom.win.navigator, "userAgent", {
      configurable: true,
      value: "Windows",
    });
    ctx.wheel({ deltaY: 6, shiftKey: true });
    await ctx.nextFrame();
    expect(ctx.moves).toEqual([{ x: -3, y: 0, zoom: 1 }]);
    Object.defineProperty(ctx.dom.win.navigator, "userAgent", {
      configurable: true,
      value: "Mac OS X",
    });
    ctx.wheel({ deltaY: -1, ctrlKey: true });
    ctx.wheel({ deltaY: -1, ctrlKey: true });
    await ctx.nextFrame();
    expect(ctx.moves).toHaveLength(2);
    const { x, y, zoom } = ctx.moves[1]!;
    expect(zoom).toBeCloseTo(2 ** 0.04, 8);
    expect(x + 203 * zoom).toBeCloseTo(200, 8);
    expect(y + 100 * zoom).toBeCloseTo(100, 8);
  } finally {
    await ctx.cleanup();
  }
});

test("滚轮打断正在进行的定位动画，结束时不会回跳到定位目标", async () => {
  const ctx = await mountSurface("pan");
  try {
    await ctx.dom.act(async () => {
      void ctx.store
        .getState()
        .panZoom!.setViewport({ x: 300, y: 100, zoom: 1 }, { duration: 240 });
      ctx.wheel({ deltaX: 80 });
      await new Promise<void>((resolve) => ctx.dom.win.requestAnimationFrame(() => resolve()));
    });
    const afterWheel = ctx.moves.at(-1);
    expect(ctx.starts.filter((event) => event === "wheel")).toHaveLength(1);
    expect(afterWheel!.x).toBeCloseTo((ctx.moves.at(-2)?.x ?? 0) - 40);
    await ctx.settled();
    expect(ctx.ends[0]).toEqual(afterWheel);
    expect(ctx.moves.at(-1)).toEqual(afterWheel);
  } finally {
    await ctx.cleanup();
  }
});

test("从抽屉和节点列表定位也使用全图定位时长和系统动效偏好", async () => {
  const dom = await installDom();
  const { useLocateNode, useFocusNode, useFitNodes } =
    await import("@/components/canvas-editor/use-focus-node");
  const durations: (number | undefined)[] = [];
  function Probe() {
    const store = useStoreApi();
    const locate = useLocateNode();
    const focus = useFocusNode();
    const fit = useFitNodes();
    useLayoutEffect(() => {
      const unsubscribe = store.subscribe((state, previous) => {
        if (state.fitViewOptions && state.fitViewOptions !== previous.fitViewOptions)
          durations.push(state.fitViewOptions.duration);
      });
      locate("entry");
      focus("entry");
      const query = dom.win.matchMedia("(prefers-reduced-motion: reduce)");
      dom.win.matchMedia = () => ({ ...query, matches: true });
      fit(["entry"]);
      return unsubscribe;
    }, [store, locate, focus, fit]);
    return null;
  }
  const { unmount } = await dom.mount(
    <ReactFlowProvider initialNodes={[{ id: "entry", position: { x: 0, y: 0 }, data: {} }]}>
      <Probe />
    </ReactFlowProvider>,
  );
  try {
    expect(durations).toEqual([220, 220, 0]);
  } finally {
    await unmount();
    dom.restore();
  }
});
