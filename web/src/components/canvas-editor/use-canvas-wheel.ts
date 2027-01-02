import { useEffect, useRef } from "react";
import { useStoreApi, type OnMove, type Viewport } from "@xyflow/react";

import { useSettingsStore } from "@/store";

/** 与 React Flow 的平移速度和滚动结束间隔一致，合帧不改变已有手感。 */
const PAN_SPEED = 0.5;
const WHEEL_IDLE_MS = 150;
/** 触屏捏合开启时 React Flow 仍处理 Ctrl+wheel，给整个渲染区禁用它的滚轮入口。 */
const RENDERER = "react-flow__renderer";
const NATIVE_TARGET =
  '.nowheel, input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role=dialog], [role=menu], [role=listbox]';

/** 普通画布区域不读布局。仅在光标落到节点上时检查可滚动的正文。 */
function handlesOwnScroll(target: Element, event: WheelEvent) {
  if (target.closest(NATIVE_TARGET)) return true;
  const node = target.closest(".react-flow__node");
  if (!node) return false;
  const horizontal = event.deltaX || (event.shiftKey && event.deltaY);
  for (let el: Element | null = target; el; el = el.parentElement) {
    if (
      (horizontal &&
        el.scrollWidth > el.clientWidth &&
        /auto|scroll/.test(getComputedStyle(el).overflowX)) ||
      (event.deltaY &&
        el.scrollHeight > el.clientHeight &&
        /auto|scroll/.test(getComputedStyle(el).overflowY))
    )
      return true;
    if (el === node) break;
  }
  return false;
}

/** 按事件顺序合成一个变换，混合平移和捏合时也保留各自的锚点、边界与增量单位。 */
function wheelViewport(
  previous: Viewport,
  events: WheelEvent[],
  renderer: HTMLElement,
  minZoom: number,
  maxZoom: number,
) {
  const mac = navigator.userAgent.includes("Mac");
  const wheelZoom = useSettingsStore.getState().wheelMode === "zoom";
  let { x, y, zoom } = previous;
  let rect: DOMRect | undefined;
  for (const event of events) {
    const { deltaX, deltaY, deltaMode, ctrlKey, metaKey, shiftKey } = event;
    if (!wheelZoom && !ctrlKey && !metaKey) {
      const speed = PAN_SPEED * (deltaMode === 1 ? 20 : 1);
      const horizontal = !mac && shiftKey && !deltaX;
      x -= (horizontal ? deltaY : deltaX) * speed;
      y -= (horizontal ? 0 : deltaY) * speed;
      continue;
    }
    /** 与 React Flow 的 wheelDelta 相同。Mac 触控板捏合以小幅 Ctrl+wheel 上报。 */
    const step = deltaMode === 1 ? 0.05 : deltaMode === 2 ? 1 : 0.002;
    const factor = 2 ** (-deltaY * step * (ctrlKey && mac ? 10 : 1));
    const next = Math.min(maxZoom, Math.max(minZoom, zoom * factor));
    if (next === zoom) continue;
    rect ??= renderer.getBoundingClientRect();
    const anchorX = event.clientX - rect.left;
    const anchorY = event.clientY - rect.top;
    x = anchorX - (anchorX - x) * (next / zoom);
    y = anchorY - (anchorY - y) * (next / zoom);
    zoom = next;
  }
  return { x, y, zoom };
}

/** 只接管渲染区滚轮。小地图、触屏和节点拖动继续由 React Flow 各自处理。 */
export function useCanvasWheel(onMoveStart?: OnMove, onMoveEnd?: OnMove) {
  const ref = useRef<HTMLDivElement>(null);
  const store = useStoreApi();
  const active = useRef(false);

  useEffect(() => {
    const renderer = ref.current?.querySelector<HTMLElement>(`.${RENDERER}`);
    if (!renderer) return;
    let pending: WheelEvent[] = [];
    let frame: number | undefined;
    let timer: number | undefined;

    const flush = () => {
      frame = undefined;
      const events = pending;
      pending = [];
      const { panZoom, userSelectionActive, minZoom, maxZoom, width, height, translateExtent } =
        store.getState();
      if (!panZoom || userSelectionActive) return;
      const previous = panZoom.getViewport();
      const next = wheelViewport(previous, events, renderer, minZoom, maxZoom);
      if (previous.x === next.x && previous.y === next.y && previous.zoom === next.zoom) return;

      if (!active.current) {
        active.current = true;
        store.getState().onMoveStart?.(events[0]!, previous);
      }
      /** 零时长变换打断定位动画，也让 React Flow 的拖拽和触屏沿用最新位置。 */
      void panZoom.setViewportConstrained(
        next,
        [
          [0, 0],
          [width, height],
        ],
        translateExtent,
      );
      window.clearTimeout(timer);
      const last = events[events.length - 1]!;
      timer = window.setTimeout(() => {
        if (!active.current) return;
        active.current = false;
        store.getState().onMoveEnd?.(last, panZoom.getViewport());
      }, WHEEL_IDLE_MS);
    };

    const onWheel = (event: WheelEvent) => {
      if (!(event.target instanceof Element)) return;
      if (event.defaultPrevented || handlesOwnScroll(event.target, event)) return;
      event.preventDefault();
      event.stopPropagation();
      if (store.getState().userSelectionActive) return;
      pending.push(event);
      frame ??= window.requestAnimationFrame(flush);
    };
    renderer.addEventListener("wheel", onWheel, { capture: true, passive: false });
    return () => {
      renderer.removeEventListener("wheel", onWheel, true);
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      window.clearTimeout(timer);
      active.current = false;
    };
  }, [store]);

  /** 单帧的程序化视口写入也会触发开始和结束，只有完整滚动才应停止跟随和落盘。 */
  return {
    ref,
    noWheelClassName: RENDERER,
    onMoveStart: ((event, viewport) => {
      if (event && event.type !== "wheel") active.current = false;
      if (event || !active.current) onMoveStart?.(event, viewport);
    }) satisfies OnMove,
    onMoveEnd: ((event, viewport) => {
      if (event || !active.current) onMoveEnd?.(event, viewport);
    }) satisfies OnMove,
  };
}
