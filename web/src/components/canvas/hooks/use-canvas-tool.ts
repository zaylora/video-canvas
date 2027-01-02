import { useCallback, useEffect, useRef, useState } from "react";
import { isCanvasShortcutBusy } from "@/components/canvas-editor/keys";

/** 智能按落点操作，选择支持连续框选，纯抓手允许从节点上平移。 */
export type CanvasTool = "smart" | "select" | "pan";

/**
 * 工具栏展示常驻工具。Shift 临时框选，空格优先平移。
 * 仅在按键变化和手势结束时同步，不在鼠标移动期间更新编辑器。
 */
export function useCanvasTool() {
  const [tool, choose] = useState<CanvasTool>("smart");
  const [temporary, setTemporary] = useState<CanvasTool | null>(null);
  const pointer = useRef<number | null>(null);
  const setTool = useCallback((next: CanvasTool) => {
    if (pointer.current === null) choose(next);
  }, []);

  useEffect(() => {
    const held = new Set<string>();
    const sync = () => {
      if (pointer.current === null)
        setTemporary(held.has("Space") ? "pan" : held.size ? "select" : null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      const { code } = event;
      if (code !== "Space" && code !== "ShiftLeft" && code !== "ShiftRight") return;
      if (
        event.defaultPrevented ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        isCanvasShortcutBusy(event)
      )
        return;
      if (code === "Space") event.preventDefault();
      if (event.repeat) return;
      held.add(code);
      sync();
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (held.delete(event.code)) sync();
    };
    /** 在捕获阶段记录，远景和连接端口可能会截断后续冒泡。 */
    const start = (event: PointerEvent) => {
      if (pointer.current !== null || event.isPrimary === false || event.button > 1) return;
      if (event.target instanceof Element && event.target.closest("[data-canvas-root]"))
        pointer.current = event.pointerId;
    };
    const finish = (event: PointerEvent) => {
      if (pointer.current !== event.pointerId) return;
      pointer.current = null;
      sync();
    };
    const reset = () => {
      held.clear();
      pointer.current = null;
      sync();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("pointerdown", start, true);
    window.addEventListener("pointerup", finish, true);
    window.addEventListener("pointercancel", finish, true);
    window.addEventListener("blur", reset);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("pointerdown", start, true);
      window.removeEventListener("pointerup", finish, true);
      window.removeEventListener("pointercancel", finish, true);
      window.removeEventListener("blur", reset);
    };
  }, []);
  const activeTool = tool === "pan" ? tool : (temporary ?? tool);
  return { tool, activeTool, setTool };
}
