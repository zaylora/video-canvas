import { createContext, useCallback, useContext, useSyncExternalStore } from "react";
import { cn } from "@/lib/utils";
import { createScopedPreviewLoader } from "./scoped-preview";

/** 只接受站内素材变体，受限画布代理和任意外链不跨层借图。 */
const isFile = (src: string) => /^(?:https?:\/\/[^/?#]+)?\/files\//i.test(src);

/**
 * 一个画布一份，键为同一版本的远景变体地址。只借用挂载中的 img 和 GPU 已有的小画布，
 * 受限预览只在近景共享进行中的请求，不进入跨层索引。GPU 使用经跳转的图时仍须验证画布可读。
 */
export function createPreviewBridge() {
  const images = new Map<string, Set<HTMLImageElement>>();
  const covers = new Map<string, HTMLCanvasElement>();
  const pending = new Map<string, Set<() => void>>();
  function notify(source: string) {
    for (const listener of pending.get(source) ?? []) listener();
  }
  return {
    subscribeScoped: createScopedPreviewLoader(),
    /** 同一素材在多个节点出现时，各节点各自释放引用。 */
    attach(source: string, image: HTMLImageElement) {
      if (!isFile(source)) return;
      const url = image.currentSrc || image.src;
      if (!url.startsWith(window.location.origin + "/files/") && image.crossOrigin !== "anonymous")
        return;
      const uses = images.get(source) ?? new Set<HTMLImageElement>();
      uses.add(image);
      images.set(source, uses);
      return () => {
        uses.delete(image);
        if (!uses.size && images.get(source) === uses) images.delete(source);
      };
    },
    /** 图片仍在页面上且已有像素时，GPU 才能免下载。 */
    near(source: string) {
      for (const image of images.get(source) ?? []) {
        if (image.isConnected && image.complete && image.naturalWidth && image.naturalHeight)
          return image;
      }
    },
    /** 纹理销毁时按对象身份移除，迟到的旧事件不能移除同名的新图。 */
    forget(source: string, canvas: HTMLCanvasElement) {
      if (covers.get(source) !== canvas) return;
      covers.delete(source);
      notify(source);
    },
    /** 仅索引远景纹理缓存拥有的缩小画布，上限沿用 GPU 的纹理预算。 */
    remember(source: string, canvas: HTMLCanvasElement) {
      if (!isFile(source)) return;
      covers.set(source, canvas);
      notify(source);
    },
    overview: (source: string) => covers.get(source),
    /** 近景已经挂载、实际显示图还在路上时，也接收刚到的同版本远景图。 */
    subscribe(source: string, listener: () => void) {
      if (!isFile(source)) return () => {};
      const uses = pending.get(source) ?? new Set<() => void>();
      uses.add(listener);
      pending.set(source, uses);
      return () => {
        uses.delete(listener);
        if (!uses.size) pending.delete(source);
      };
    },
    clear() {
      images.clear();
      covers.clear();
      pending.forEach((_, source) => notify(source));
    },
  };
}

export type PreviewBridge = ReturnType<typeof createPreviewBridge>;
export const PreviewBridgeContext = createContext<PreviewBridge | null>(null);

/** 只让尚未显示内容的图层订阅自己的素材。 */
export function useOverviewBackdrop(source: string, pending: boolean) {
  const bridge = useContext(PreviewBridgeContext);
  const subscribe = useCallback(
    (notify: () => void) => (pending && bridge ? bridge.subscribe(source, notify) : () => {}),
    [bridge, pending, source],
  );
  const read = () => bridge?.overview(source);
  return useSyncExternalStore(subscribe, read, read);
}

/** 不把 Pixi 正在使用的 canvas 搬进 DOM。近景有了可显示的内容就释放这份临时副本。 */
export function OverviewBackdrop({
  source,
  className,
}: {
  /** 同一画布内的远景纹理底图。 */
  source: HTMLCanvasElement;
  /** 和展示图片一致的裁切模式。 */
  className?: string;
}) {
  const copy = useCallback(
    (canvas: HTMLCanvasElement | null) => {
      canvas?.getContext("2d")?.drawImage(source, 0, 0);
    },
    [source],
  );
  return (
    <canvas
      ref={copy}
      aria-hidden
      width={source.width}
      height={source.height}
      className={cn("pointer-events-none absolute inset-0 size-full", className)}
    />
  );
}
