import { posterRetryDelay } from "@/utils/canvas/media-lod";

/** 进入预览范围的一个图片或视频封面。 */
type Subscriber = {
  /** 只向仍挂载的目标写入解码地址。 */
  image: HTMLImageElement;
  /** 受限预览不可用时显示占位，不回退原件。 */
  fail: () => void;
  /** 服务端正在补图时通知封面显示重试状态。 */
  onRetry?: (attempt: number) => void;
};

/** 同一次请求共用退避和对象地址。完成后退出请求表，后来的引用必须重新核对权限。 */
function createRequest(url: string, forget: () => void) {
  const subscribers = new Set<Subscriber>();
  const controller = new AbortController();
  const { signal } = controller;
  let objectUrl: string | undefined;
  let timer: number | undefined;
  let attempt = 0;

  async function request() {
    if (signal.aborted) return;
    try {
      const response = await fetch(url, { signal, redirect: "error", cache: "no-store" });
      if (signal.aborted) return;
      const delay = posterRetryDelay(attempt);
      if (response.status === 502 && delay !== null) {
        attempt++;
        for (const sub of subscribers) sub.onRetry?.(attempt);
        timer = window.setTimeout(() => void request(), delay);
        return;
      }
      if (!response.ok || !response.headers.get("Content-Type")?.startsWith("image/"))
        throw new Error("Preview unavailable");
      const blob = await response.blob();
      if (signal.aborted) return;
      objectUrl = URL.createObjectURL(blob);
      forget();
      for (const sub of subscribers) sub.image.src = objectUrl;
    } catch {
      if (signal.aborted) return;
      forget();
      for (const sub of subscribers) sub.fail();
    }
  }

  return (sub: Subscriber) => {
    subscribers.add(sub);
    if (subscribers.size === 1) void request();
    else if (attempt) sub.onRetry?.(attempt);
    return () => {
      if (!subscribers.delete(sub) || subscribers.size) return;
      forget();
      controller.abort();
      window.clearTimeout(timer);
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  };
}

/** 每份画布独立持有请求表，查询参数、素材版本及变体都参与匹配。 */
export function createScopedPreviewLoader() {
  const pending = new Map<string, ReturnType<typeof createRequest>>();
  return (url: string, sub: Subscriber) => {
    let join = pending.get(url);
    if (!join) {
      join = createRequest(url, () => {
        if (pending.get(url) === join) pending.delete(url);
      });
      pending.set(url, join);
    }
    return join(sub);
  };
}

/** 每个节点独立判断可见性。画布之外没有共享作用域，沿用单个组件的生命周期。 */
export function observeScopedPreview(
  url: string,
  sub: Subscriber,
  subscribe = createScopedPreviewLoader(),
) {
  if (typeof IntersectionObserver === "undefined") return subscribe(url, sub);
  let release: (() => void) | undefined;
  let disposed = false;
  const observer = new IntersectionObserver(
    (entries) => {
      if (disposed || release || !entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      release = subscribe(url, sub);
    },
    { rootMargin: "300px" },
  );
  observer.observe(sub.image);
  return () => {
    disposed = true;
    observer.disconnect();
    release?.();
  };
}
