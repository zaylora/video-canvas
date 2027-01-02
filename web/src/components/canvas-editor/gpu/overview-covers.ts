import { Sprite, Texture, type Container } from "pixi.js";
import { visibleOverviewCards, type OverviewCard, type OverviewRect } from "./overview-scene";

const COVER_WIDTH = 96;
const COVER_HEIGHT = 54;
const MAX_TEXTURES = 2048;
const LOAD_CONCURRENCY = 4;

type CoverSlot = {
  card: OverviewCard;
  layer: Container;
  sprite?: Sprite;
  /** 当前封面未显示时的节点占位。 */
  placeholder?: Container;
};

async function decodeCover(source: string) {
  const image = new Image();
  image.crossOrigin = "anonymous";
  image.src = source;
  await image.decode();
  const scale = Math.min(COVER_WIDTH / image.naturalWidth, COVER_HEIGHT / image.naturalHeight);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const context = canvas.getContext("2d");
  if (!context) return null;
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas;
}

async function loadCover(source: string, fallback?: string) {
  try {
    return await decodeCover(source);
  } catch {
    return fallback ? decodeCover(fallback).catch(() => null) : null;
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

/** 视口内封面共享纹理，平移时按视口重新排队，最多并发加载四张。 */
export function createOverviewCovers(requestDraw: () => void) {
  const textures = new Map<string, Texture>();
  const pending = new Set<string>();
  const failed = new Set<string>();
  let wanted = new Map<string, CoverSlot[]>();
  let queue = wanted.entries();
  let slots = new Map<string, CoverSlot>();
  let disposed = false;

  function trimCache() {
    for (const [source, texture] of textures) {
      if (textures.size <= MAX_TEXTURES) break;
      if (wanted.has(source)) continue;
      texture.destroy(true);
      textures.delete(source);
    }
  }

  function loadNext() {
    while (pending.size < LOAD_CONCURRENCY) {
      const next = queue.next();
      if (next.done) return;
      const [source, uses] = next.value;
      if (pending.has(source) || failed.has(source) || textures.has(source)) continue;
      pending.add(source);
      void loadCover(source, uses[0]?.card.previewFallback).then((image) => {
        pending.delete(source);
        if (disposed) return;
        const current = wanted.get(source);
        if (!image) failed.add(source);
        else if (current?.length) {
          const texture = Texture.from(image, true);
          textures.set(source, texture);
          for (const slot of current) mountCover(slot, texture);
          trimCache();
          requestDraw();
        }
        loadNext();
      });
    }
  }

  return {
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
      wanted.clear();
      queue = wanted.entries();
    },
    show(viewport: OverviewRect, movingIds: ReadonlySet<string> | undefined) {
      const all = [...slots.values()];
      const visible = new Set(
        visibleOverviewCards(
          all.map(({ card }) => card),
          viewport,
        ),
      );
      const next = new Map<string, CoverSlot[]>();
      for (const slot of all) {
        const { card, sprite } = slot;
        if (card.preview && (visible.has(card) || movingIds?.has(card.id))) {
          const uses = next.get(card.preview);
          if (uses) {
            uses.push(slot);
            continue;
          }
          if (next.size < MAX_TEXTURES) {
            next.set(card.preview, [slot]);
            continue;
          }
        }
        sprite?.destroy();
        slot.sprite = undefined;
      }
      wanted = next;
      queue = wanted.entries();
      for (const [source, uses] of wanted) {
        const texture = textures.get(source);
        if (!texture) continue;
        textures.delete(source);
        textures.set(source, texture);
        for (const slot of uses) if (!slot.sprite) mountCover(slot, texture);
      }
      trimCache();
      loadNext();
    },
    destroy() {
      disposed = true;
      textures.forEach((texture) => texture.destroy(true));
      textures.clear();
      wanted.clear();
      slots.clear();
    },
  };
}
