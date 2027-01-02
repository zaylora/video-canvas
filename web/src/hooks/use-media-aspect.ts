import { useCallback, useSyncExternalStore } from "react";

import type { NodeMediaType } from "@/types";
import { probeVideoAspect, shouldRecordAspect } from "@/utils/canvas/media-aspect";
import { isScopedMedia, variantUrl } from "@/utils/canvas/media-lod";

/** 只留比例，不持有图片。图谱很大时优先保留仍在使用的记录。 */
const MAX_ASPECTS = 1024;
type Measurement = {
  /** 当前图像的宽 / 高。 */
  aspect: number;
  /** 原始图片或视频的像素比优先于缩略图取整后的比例。 */
  original: boolean;
};
const measured = new Map<string, Measurement>();
const listeners = new Map<string, Set<() => void>>();
const probes = new Map<string, AbortController>();

function remember(key: string, aspect: number, original: boolean) {
  if (!Number.isFinite(aspect) || aspect <= 0) return;
  const previous = measured.get(key);
  if (previous?.original && !original) return;
  if (previous?.aspect === aspect && previous.original === original) return;
  measured.delete(key);
  measured.set(key, { aspect, original });
  if (measured.size > MAX_ASPECTS) {
    for (const oldest of measured.keys()) {
      if (oldest !== key && !listeners.has(oldest)) {
        measured.delete(oldest);
        break;
      }
    }
  }
  for (const notify of listeners.get(key) ?? []) notify();
}

/** 只使用已经加载到页面的图像，按稳定地址和素材种类合并同一版本的多处展示。 */
export function reportMediaAspect(
  src: string,
  mediaType: "image" | "video",
  width: number,
  height: number,
  original = false,
) {
  if (!src || width <= 0 || height <= 0) return;
  const key = mediaType + src;
  /** 只展示、不读取画幅的临时预览不应将整个 data URL 留在缓存里。 */
  if (
    !listeners.has(key) &&
    (src.startsWith("data:") || src.startsWith("blob:") || isScopedMedia(src))
  )
    return;
  remember(key, width / height, original);
}

/**
 * 优先用节点已知比例占位，展示图加载后校验，旧版本的回调只影响自己的地址。
 * 仅没有封面、也没有可靠尺寸的外链视频需要额外读取元数据。
 */
export function useMediaAspect(
  src: string | null | undefined,
  mediaType: NodeMediaType | undefined,
  declared?: number,
): number | null {
  const key = src && mediaType && mediaType !== "audio" ? mediaType + src : null;
  const known = declared && declared > 0 && Number.isFinite(declared) ? declared : null;
  const subscribe = useCallback(
    (notify: () => void) => {
      if (!key || !src) return () => {};
      const uses = listeners.get(key) ?? new Set<() => void>();
      uses.add(notify);
      listeners.set(key, uses);
      if (
        mediaType === "video" &&
        !known &&
        !measured.has(key) &&
        !probes.has(key) &&
        !variantUrl(src, "poster").hasVariant
      ) {
        const controller = new AbortController();
        probes.set(key, controller);
        void probeVideoAspect(src, controller.signal).then((aspect) => {
          if (probes.get(key) !== controller) return;
          probes.delete(key);
          if (aspect !== null) remember(key, aspect, true);
        });
      }
      return () => {
        uses.delete(notify);
        if (uses.size) return;
        listeners.delete(key);
        probes.get(key)?.abort();
        probes.delete(key);
        if (
          measured.size > MAX_ASPECTS ||
          isScopedMedia(src) ||
          src.startsWith("data:") ||
          src.startsWith("blob:")
        )
          measured.delete(key);
      };
    },
    [key, src, mediaType, known],
  );

  const read = () => {
    if (!key) return null;
    const result = measured.get(key);
    if (!result || (known && !shouldRecordAspect(known, result.aspect))) return known;
    return result.aspect;
  };
  return useSyncExternalStore(subscribe, read, read);
}
