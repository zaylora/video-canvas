import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { createStore } from "zustand/vanilla";
import type { XYPosition } from "@xyflow/react";
import { overviewMarqueeIds, type OverviewGesture } from "./overview-gesture";
import { hitOverviewItem, type OverviewScene } from "./overview-scene";

/** 指针移动每帧只更新 GPU 所读的外部状态。 */
export type OverviewGestureStore = ReturnType<typeof createOverviewGestureStore>;

function createOverviewGestureStore() {
  return createStore<OverviewGesture | null>(() => null);
}

type Press = {
  target: HTMLDivElement;
  pointerId: number;
  screen: XYPosition;
  origin: XYPosition;
  ids: ReadonlySet<string> | null;
  anchors: Map<string, XYPosition>;
  complete?: () => void;
  moved: boolean;
};

const screenPoint = (event: ReactPointerEvent) => ({ x: event.clientX, y: event.clientY });

export function useOverviewGesture({
  enabled,
  marqueeOnBlank,
  scene,
  toWorld,
  getDragIds,
  onStartMove,
  onMove,
  onSelect,
}: {
  enabled: boolean;
  /** 选择工具或按住 Shift 时，接管空白左拖框选。 */
  marqueeOnBlank: boolean;
  scene?: OverviewScene;
  toWorld: (point: XYPosition) => XYPosition;
  getDragIds: (id: string) => ReadonlySet<string>;
  onStartMove?: (ids: ReadonlySet<string>) => (() => void) | undefined;
  onMove: (ids: ReadonlySet<string>, delta: XYPosition, event: PointerEvent) => void;
  onSelect: (ids: ReadonlySet<string>) => void;
}) {
  const [store] = useState(createOverviewGestureStore);
  const press = useRef<Press>(null);
  const suppressClick = useRef(false);

  useEffect(() => {
    if (!enabled) return;
    function cancel() {
      const current = press.current;
      if (!current) return;
      press.current = null;
      suppressClick.current = current.moved;
      store.setState(null, true);
      current.complete?.();
      if (current.target.hasPointerCapture?.(current.pointerId))
        current.target.releasePointerCapture(current.pointerId);
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || !press.current) return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    }
    window.addEventListener("keydown", escape, true);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("blur", cancel);
      cancel();
    };
  }, [enabled, store]);

  function start(event: ReactPointerEvent<HTMLDivElement>) {
    if (!enabled || !scene || press.current || event.button !== 0 || event.pointerType === "touch")
      return;
    suppressClick.current = false;
    /** GPU 节点的事件落在 pane 本身，pane 内的控件各自处理事件。 */
    if (!(event.target as Element).matches(".react-flow__pane")) return;
    const screen = screenPoint(event);
    const origin = toWorld(screen);
    const item = hitOverviewItem(scene, origin);
    /** 智能模式只在按下时判定一次。空白交给 React Flow 平移，跨过卡片也不改动节点。 */
    if (!item && !marqueeOnBlank) return;
    event.preventDefault();
    event.stopPropagation();
    press.current = {
      target: event.currentTarget,
      pointerId: event.pointerId,
      screen,
      origin,
      ids: item ? getDragIds(item.id) : null,
      anchors: new Map(),
      moved: false,
    };
  }

  function frame(current: Press, event: ReactPointerEvent<HTMLDivElement>): OverviewGesture {
    const end = toWorld(screenPoint(event));
    const delta = { x: end.x - current.origin.x, y: end.y - current.origin.y };
    return current.ids
      ? { type: "move", ids: current.ids, delta, anchors: current.anchors }
      : {
          type: "marquee",
          rect: {
            x: Math.min(current.origin.x, end.x),
            y: Math.min(current.origin.y, end.y),
            width: Math.abs(delta.x),
            height: Math.abs(delta.y),
          },
        };
  }

  function move(event: ReactPointerEvent<HTMLDivElement>) {
    const current = press.current;
    if (!enabled || current?.pointerId !== event.pointerId) return;
    if (!current.moved) {
      if (Math.hypot(event.clientX - current.screen.x, event.clientY - current.screen.y) < 4)
        return;
      current.moved = true;
      const { ids } = current;
      if (ids && scene) {
        for (const item of [...scene.cards, ...scene.groups]) {
          if (ids.has(item.id) || (item.parentId && ids.has(item.parentId))) {
            current.anchors.set(item.id, { x: item.x, y: item.y });
          }
        }
        current.complete = onStartMove?.(ids);
      }
      event.currentTarget.setPointerCapture?.(event.pointerId);
    }
    event.preventDefault();
    event.stopPropagation();
    store.setState(frame(current, event), true);
  }

  function finish(event: ReactPointerEvent<HTMLDivElement>, commit: boolean) {
    const current = press.current;
    if (current?.pointerId !== event.pointerId) return;
    press.current = null;
    if (!current.moved) return;
    suppressClick.current = true;
    event.stopPropagation();
    store.setState(null, true);
    if (current.target.hasPointerCapture?.(event.pointerId))
      current.target.releasePointerCapture(event.pointerId);
    try {
      if (!commit || !enabled) return;
      const last = frame(current, event);
      if (last.type === "move") onMove(last.ids, last.delta, event.nativeEvent);
      else if (scene) onSelect(overviewMarqueeIds(scene, last.rect));
    } finally {
      current.complete?.();
    }
  }

  return {
    store,
    start,
    move,
    finish,
    ignoreClick: () => suppressClick.current,
    pending: () => !!press.current,
    leave: (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!press.current?.moved) finish(event, false);
    },
  };
}
