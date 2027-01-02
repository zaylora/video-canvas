import { isScopedMedia } from "@/utils/canvas/media-lod";
import type { OverviewCard, OverviewRect } from "./overview-scene";

/** 约 40 MiB 未压缩 RGBA 像素，按地址计数，多张卡片可以共用一张纹理。 */
export const MAX_TEXTURES = 2048;
const MAX_DOWNLOADS = 6;
const MAX_SCOPED = 4;
const FAILURE_COOLDOWN_MS = 30_000;

/** 同一封面在当前视口内的所有使用者，优先级取最高值。 */
type Demand = {
  /** 包括可复用同一张纹理的缓冲区卡片。 */
  cards: OverviewCard[];
  /** 数值越小越先加载，最后一档仅空闲时预取。 */
  priority: number;
  /** 同档按归一化中心距离排序。 */
  distance: number;
  /** 仅所有者图片有原图兜底。 */
  fallback?: string;
};
const PREFETCH = 3;

/** 先合并和排序再限量，避免图谱保存顺序决定首屏。 */
export function rankCovers(
  cards: readonly OverviewCard[],
  viewport: OverviewRect,
  movingIds?: ReadonlySet<string>,
  limit = MAX_TEXTURES,
) {
  const candidates = new Map<string, Demand>();
  const { x, y, width, height } = viewport;
  for (const card of cards) {
    if (!card.preview) continue;
    const moving = movingIds?.has(card.id);
    const dx = (card.x + card.width / 2 - x) / width - 0.5;
    const dy = (card.y + card.height / 2 - y) / height - 0.5;
    const gap = Math.max(
      Math.abs(dx) - card.width / (2 * width),
      Math.abs(dy) - card.height / (2 * height),
    );
    if (!moving && gap >= 0.6) continue;
    const priority = moving ? 0 : gap >= 0.5 ? PREFETCH : card.selected ? 1 : 2;
    const distance = dx * dx + dy * dy;
    const current = candidates.get(card.preview);
    if (!current) {
      candidates.set(card.preview, {
        cards: [card],
        priority,
        distance,
        fallback: card.previewFallback,
      });
      continue;
    }
    current.cards.push(card);
    if (
      priority < current.priority ||
      (priority === current.priority && distance < current.distance)
    ) {
      current.priority = priority;
      current.distance = distance;
    }
  }
  return new Map(
    [...candidates]
      .sort(([, a], [, b]) => a.priority - b.priority || a.distance - b.distance)
      .slice(0, limit),
  );
}

/** 只有已知的图片处理接口可以使用小图并发预算，外链参数不能冒充缩略图。 */
function isPreview(source: string) {
  return (
    (isScopedMedia(source) || /^(?:https?:\/\/[^/?#]+)?\/files\//i.test(source)) &&
    /[?&]v=(?:thumb|poster)(?:[&#]|$)/.test(source)
  );
}

/** 每次下载使用独立控制器。取消后同一地址重入，旧回调不会释放新任务的名额。 */
type Download = {
  /** 本次请求的身份与取消信号。 */
  controller: AbortController;
  /** 原件不能预取。旧版协作图仍走协作媒体限额。 */
  original: boolean;
};

/** 只调度缓存未命中的封面。纹理归绘制层所有，队列可在场景重建时保留下载。 */
export function createCoverQueue<T>(
  load: (source: string, signal: AbortSignal) => Promise<T>,
  publish: (source: string, result: T) => void,
  retryDelays: readonly number[] = [1000, 4000],
) {
  let waiting = new Map<string, Demand>();
  const pending = new Map<string, Download>();
  const fallback = new Set<string>();
  const failures = new Map<string, { count: number; until: number }>();
  let settled = false;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;

  function stop(source: string, task: Download) {
    pending.delete(source);
    task.controller.abort();
  }

  function start(source: string, url: string, original: boolean) {
    const task = { controller: new AbortController(), original };
    pending.set(source, task);
    void load(url, task.controller.signal).then(
      (result) => {
        if (pending.get(source) !== task) return;
        pending.delete(source);
        failures.delete(source);
        fallback.delete(source);
        waiting.delete(source);
        try {
          publish(source, result);
        } finally {
          pump();
        }
      },
      (error: unknown) => {
        if (pending.get(source) !== task) return;
        pending.delete(source);
        const demand = waiting.get(source);
        const denied = error instanceof DOMException && error.name === "NotAllowedError";
        if (!denied && !original && demand?.fallback && demand.priority !== PREFETCH) {
          fallback.add(source);
        } else {
          fallback.delete(source);
          const count = (failures.get(source)?.count ?? 0) + 1;
          const until = denied
            ? Infinity
            : Date.now() + (retryDelays[count - 1] ?? FAILURE_COOLDOWN_MS);
          failures.set(source, { count, until });
        }
        pump();
      },
    );
  }

  function pump() {
    clearTimeout(retryTimer);
    let wake = Infinity;
    let scoped = 0;
    let large = false;
    let prefetching = false;
    for (const [source, task] of pending) {
      if (isScopedMedia(source)) scoped++;
      else if (task.original) large = true;
      if (waiting.get(source)?.priority === PREFETCH) prefetching = true;
    }
    const now = Date.now();
    for (const [source, demand] of waiting) {
      if (pending.size >= MAX_DOWNLOADS) break;
      const prefetch = demand.priority === PREFETCH;
      if (prefetch && (!settled || prefetching || pending.size)) break;
      if (pending.has(source)) continue;
      const failure = failures.get(source);
      if (failure && failure.until > now) {
        if (!prefetch && failure.count <= retryDelays.length) wake = Math.min(wake, failure.until);
        continue;
      }
      if (failure && failure.count > retryDelays.length) failures.delete(source);
      const url = (fallback.has(source) && demand.fallback) || source;
      const original = url !== source || !isPreview(source);
      if (original && prefetch) continue;
      /** 旧版协作地址没有缩略图参数，和受限缩略图共用四路，不占单路原图兜底。 */
      if (isScopedMedia(source)) {
        if (scoped >= MAX_SCOPED) continue;
        scoped++;
      } else if (original) {
        if (large) continue;
        large = true;
      }
      start(source, url, original);
    }
    if (Number.isFinite(wake)) retryTimer = setTimeout(pump, Math.max(0, wake - Date.now()));
  }

  function show(next: Map<string, Demand>) {
    waiting = next;
    settled = false;
    for (const [source, task] of pending) {
      const demand = waiting.get(source);
      if (!demand || demand.priority === PREFETCH) stop(source, task);
    }
    for (const source of fallback) {
      if (!waiting.has(source) || waiting.get(source)?.priority === PREFETCH)
        fallback.delete(source);
    }
    for (const source of failures.keys()) if (!waiting.has(source)) failures.delete(source);
    pump();
  }

  return {
    show,
    motion() {
      settled = false;
    },
    idle() {
      settled = true;
      pump();
    },
    pause() {
      show(new Map());
    },
  };
}
