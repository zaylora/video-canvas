import { Sprite, Texture, type Container } from "pixi.js";
import type { PreviewBridge } from "@/components/canvas/preview-bridge";
import { isScopedMedia } from "@/utils/canvas/media-lod";
import { createCoverQueue, MAX_TEXTURES, rankCovers } from "./overview-cover-queue";
import type { OverviewCard, OverviewRect } from "./overview-scene";

const COVER_WIDTH = 96;
const COVER_HEIGHT = 54;
const PREFETCH_IDLE_MS = 120;

/** 纹理可共用，精灵和图层坐标属于单张卡片。 */
type CoverSlot = {
  /** 场景中的卡片。 */
  card: OverviewCard;
  /** 静止图层或拖动图层。 */
  layer: Container;
  /** 当前挂载的封面。 */
  sprite?: Sprite;
  /** 当前封面未显示时的节点占位。 */
  placeholder?: Container;
};

function shrinkCover(image: HTMLImageElement, verify = false) {
  const scale = Math.min(1, COVER_WIDTH / image.naturalWidth, COVER_HEIGHT / image.naturalHeight);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const context = canvas.getContext("2d", { willReadFrequently: verify });
  if (!context) throw new Error("Canvas 2D unavailable");
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  if (verify) context.getImageData(0, 0, 1, 1);
  return canvas;
}

/** 受限媒体禁止重定向和客户端缓存。权限与引用失效均不可重试或回退。 */
async function scopedObjectUrl(source: string, signal: AbortSignal) {
  const response = await fetch(source, { signal, redirect: "error", cache: "no-store" });
  if ([401, 403, 404].includes(response.status))
    throw new DOMException("Unavailable", "NotAllowedError");
  if (!response.ok || !response.headers.get("Content-Type")?.startsWith("image/"))
    throw new Error("Preview unavailable");
  const blob = await response.blob();
  signal.throwIfAborted();
  return URL.createObjectURL(blob);
}

/** /files/ 可能跳转至跨域存储，保留匿名图片加载。撤销后不再解码或上传过期纹理。 */
async function decodeCover(source: string, signal: AbortSignal) {
  const objectUrl = isScopedMedia(source) ? await scopedObjectUrl(source, signal) : undefined;
  const image = new Image();
  const abort = () => image.removeAttribute("src");
  try {
    signal.throwIfAborted();
    signal.addEventListener("abort", abort);
    image.crossOrigin = "anonymous";
    image.src = objectUrl ?? source;
    await image.decode();
    signal.throwIfAborted();
    return shrinkCover(image);
  } finally {
    signal.removeEventListener("abort", abort);
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}

function mountCover(slot: CoverSlot, texture: Texture) {
  const { card } = slot;
  const sprite = new Sprite(texture);
  const scale = Math.min(card.width / texture.width, card.height / texture.height);
  sprite.width = texture.width * scale;
  sprite.height = texture.height * scale;
  sprite.position.set(
    card.x + (card.width - sprite.width) / 2,
    card.y + (card.height - sprite.height) / 2,
  );
  slot.sprite = sprite;
  if (slot.placeholder) {
    slot.placeholder.visible = false;
    /** 封面可能随图层直接销毁。只监听当前精灵，避免共享纹理保留旧卡片。 */
    sprite.once("destroyed", (removed) => {
      if (slot.sprite !== removed) return;
      slot.sprite = undefined;
      if (slot.placeholder && !slot.placeholder.destroyed) slot.placeholder.visible = true;
    });
  }
  slot.layer.addChild(sprite);
}

/** 场景更新时重新绑定精灵，只有当前仍在使用的下载可以发布纹理。 */
export function createOverviewCovers(requestDraw: () => void, bridge?: PreviewBridge | null) {
  const textures = new Map<string, { texture: Texture; image: HTMLCanvasElement }>();
  let wanted = new Map<string, CoverSlot[]>();
  let slots = new Map<string, CoverSlot>();
  let cards: readonly OverviewCard[] = [];
  let idleTimer: ReturnType<typeof setTimeout> | undefined;

  function trimCache() {
    for (const [source, { texture, image }] of textures) {
      if (wanted.has(source)) continue;
      if (textures.size <= MAX_TEXTURES && !isScopedMedia(source)) continue;
      bridge?.forget(source, image);
      texture.destroy(true);
      textures.delete(source);
    }
  }

  async function load(source: string, signal: AbortSignal) {
    const near = bridge?.near(source);
    if (near) {
      try {
        return shrinkCover(near, true);
      } catch {
        /** 站内 /files/ 也可能重定向至无跨域响应头的存储，污染画布不能上传到 WebGL。 */
        return decodeCover(source, signal);
      }
    }
    return decodeCover(source, signal);
  }

  const queue = createCoverQueue(load, (source, image) => {
    const current = wanted.get(source);
    if (!current) return;
    const texture = Texture.from(image, true);
    bridge?.remember(source, image);
    textures.set(source, { texture, image });
    for (const slot of current) mountCover(slot, texture);
    if (textures.size > MAX_TEXTURES) trimCache();
    requestDraw();
  });

  function motion() {
    clearTimeout(idleTimer);
    queue.motion();
  }

  function pause() {
    motion();
    queue.pause();
    for (const [source, uses] of wanted) {
      if (!isScopedMedia(source)) continue;
      for (const slot of uses) {
        slot.sprite?.destroy();
        slot.sprite = undefined;
      }
    }
    wanted.clear();
    trimCache();
  }

  return {
    motion,
    pause,
    reset(
      still: readonly OverviewCard[],
      stillLayer: Container,
      moving: readonly OverviewCard[],
      movingLayer?: Container,
      stillMarks?: ReadonlyMap<string, Container>,
      movingMarks?: ReadonlyMap<string, Container>,
    ) {
      slots = new Map(
        still.map((card) => [
          card.id,
          { card, layer: stillLayer, placeholder: stillMarks?.get(card.id) },
        ]),
      );
      if (movingLayer) {
        for (const card of moving)
          slots.set(card.id, { card, layer: movingLayer, placeholder: movingMarks?.get(card.id) });
      }
      cards = [...still, ...moving];
    },
    show(viewport: OverviewRect, movingIds: ReadonlySet<string> | undefined) {
      motion();
      const ranked = rankCovers(cards, viewport, movingIds);
      wanted = new Map();
      const visible = new Set<CoverSlot>();
      for (const [source, demand] of ranked) {
        const uses = demand.cards.map((card) => slots.get(card.id)!);
        wanted.set(source, uses);
        for (const slot of uses) visible.add(slot);
        const entry = textures.get(source);
        if (!entry) continue;
        ranked.delete(source);
        textures.delete(source);
        textures.set(source, entry);
        for (const slot of uses) if (!slot.sprite) mountCover(slot, entry.texture);
      }
      for (const slot of slots.values()) {
        if (slot.sprite && !visible.has(slot)) {
          slot.sprite.destroy();
          slot.sprite = undefined;
        }
      }
      trimCache();
      queue.show(ranked);
      if (!movingIds) idleTimer = setTimeout(queue.idle, PREFETCH_IDLE_MS);
    },
    destroy() {
      pause();
      textures.forEach(({ texture, image }, source) => {
        bridge?.forget(source, image);
        texture.destroy(true);
      });
      textures.clear();
      slots.clear();
      cards = [];
    },
  };
}
