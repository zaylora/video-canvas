import { expect, test } from "bun:test";
import { createCoverQueue, rankCovers } from "@/components/canvas-editor/gpu/overview-cover-queue";
import type { OverviewCard } from "@/components/canvas-editor/gpu/overview-scene";

const viewport = { x: 0, y: 0, width: 100, height: 100 };
function card(id: string, x = 45, preview = `/files/${id}?v=thumb&size=overview`): OverviewCard {
  return { id, x, y: 45, width: 10, height: 10, preview };
}
function harness(delays?: number[]) {
  const calls: {
    source: string;
    signal: AbortSignal;
    finish: (result: string) => void;
    fail: (error?: Error) => void;
  }[] = [];
  const ready = new Map<string, string>();
  const queue = createCoverQueue<string>(
    (source, signal) => new Promise((finish, fail) => calls.push({ source, signal, finish, fail })),
    (source, result) => ready.set(source, result),
    delays,
  );
  return {
    queue,
    calls,
    ready,
    show: (...cards: OverviewCard[]) => queue.show(rankCovers(cards, viewport)),
  };
}
const flush = () => new Promise<void>((resolve) => queueMicrotask(resolve));

test("先按最高优先级合并同图引用，再限制容量；缓冲区不会挤掉选中与中心", () => {
  const edge = card("edge", 1);
  const first = card("early", 103);
  const selected = { ...card("selected", 93, first.preview), selected: true };
  const cards = [edge, first, card("buffer", 104), card("center"), card("drag", 120), selected];
  const ranked = rankCovers(cards, viewport, new Set(["drag"]), 3);
  expect([...ranked.keys()]).toEqual([card("drag").preview, first.preview, card("center").preview]);
  expect(ranked.get(first.preview!)?.cards.map((item) => item.id)).toEqual(["early", "selected"]);
});

test("可见预览占六路，受限媒体最多四路，纯原图只用一路", () => {
  for (const [prefix, limit] of [
    ["/files/", 6],
    ["/api/v1/canvas-media/c/", 4],
    ["https://example.test/", 1],
  ] as const) {
    const { show, queue, calls } = harness();
    show(...Array.from({ length: 12 }, (_, n) => card(String(n), 45, prefix + n + "?v=thumb")));
    expect(calls).toHaveLength(limit);
    queue.pause();
    expect(calls.every((call) => call.signal.aborted)).toBe(true);
  }
});

test("旧版协作图保留原地址并发四路，慢图不阻塞补位，屏外原件不预取", async () => {
  const { show, queue, calls } = harness();
  const urls = Array.from({ length: 8 }, (_, n) => "/api/v1/canvas-media/scene/" + n);
  show(
    ...urls.map((url) => card(url, 45, url)),
    card("outside", 102, "/api/v1/canvas-media/scene/out"),
  );
  expect(calls.map((call) => call.source)).toEqual(urls.slice(0, 4));
  queue.idle();
  for (let i = 1; i < urls.length; i++) {
    calls[i].finish("ready");
    await flush();
    expect(calls).toHaveLength(Math.min(4 + i, urls.length));
  }
  calls[0].finish("slow");
  await flush();
  expect(calls.map((call) => call.source)).toEqual(urls);
  queue.pause();
});

test("旧版协作图和新版缩略图共享四路限额，不占用所有者原图兜底名额", async () => {
  const { show, queue, calls } = harness();
  const owner = { ...card("owner"), previewFallback: "/files/owner" };
  const legacy = card("legacy", 45, "/api/v1/canvas-media/c/legacy");
  const thumbs = Array.from({ length: 4 }, (_, n) =>
    card(String(n), 45, "/api/v1/canvas-media/c/" + n + "?variants=1&v=thumb"),
  );
  show(owner, legacy, ...thumbs);
  expect(calls).toHaveLength(5);
  calls[0].fail();
  await flush();
  expect(calls[5]?.source).toBe(owner.previewFallback);
  calls[1].finish("ready");
  await flush();
  expect(calls[6]?.source).toBe(thumbs[3].preview!);
  queue.pause();
});

test("停稳且屏内已完成才单路预取，移动中不启动下一张，屏外永不回退原图", async () => {
  const { show, queue, calls } = harness();
  show(
    card("visible"),
    { ...card("first", 101), previewFallback: "/files/full" },
    card("second", 103),
    card("raw", 101, "/files/raw"),
  );
  queue.idle();
  expect(calls).toHaveLength(1);
  calls[0].finish("done");
  await flush();
  expect(calls).toHaveLength(2);
  queue.motion();
  calls[1].fail();
  await flush();
  expect(calls).toHaveLength(2);
  queue.idle();
  expect(calls[2].source).toBe(card("second").preview!);
  calls[2].finish("done");
  await flush();
  expect(calls).toHaveLength(3);
  queue.pause();
});

test("平移立即补满空位，共享地址仍有引用时复用，旧回调不能删除同名新任务", async () => {
  const { show, calls, ready, queue } = harness();
  const cards = Array.from({ length: 6 }, (_, i) => card(String(i)));
  show(...cards);
  show(card("shared", 45, cards[0].preview), ...cards.slice(1).map((c) => card("new-" + c.id)));
  expect(calls[0].signal.aborted).toBe(false);
  expect(calls.slice(1, 6).every((it) => it.signal.aborted)).toBe(true);
  expect(calls).toHaveLength(11);
  show(...cards);
  calls[1].finish("stale");
  calls[2].fail();
  await flush();
  expect(calls).toHaveLength(16);
  expect(ready.size).toBe(0);
  calls[11].finish("fresh");
  await flush();
  expect(ready.get(cards[1].preview!)).toBe("fresh");
  queue.pause();
});

test("只有可见图片允许单路原件兜底，退出后失败和旧回调均不再发请求，重入可加载", async () => {
  const { show, calls, ready, queue } = harness();
  const a = { ...card("a"), previewFallback: "/files/a" };
  const b = { ...card("b"), previewFallback: "/files/b" };
  show(a, b);
  calls[0].fail();
  calls[1].fail();
  await flush();
  expect(calls).toHaveLength(3);
  expect(calls[2].source).toBe("/files/a");
  queue.pause();
  calls[2].finish("obsolete");
  await flush();
  expect(calls).toHaveLength(3);
  expect(ready.size).toBe(0);
  show(a, b);
  queue.pause();
  calls[3].fail();
  await flush();
  expect(calls).toHaveLength(5);
});

test("可恢复错误只做有限重试；鉴权错误不重试也不拉原件", async () => {
  const { show, calls, queue } = harness([1]);
  show(card("a"), { ...card("b"), previewFallback: "/files/b" });
  calls[0].fail();
  calls[1].fail(new DOMException("denied", "NotAllowedError"));
  const deadline = Date.now() + 1000;
  while (calls.length < 3 && Date.now() < deadline) await Bun.sleep(2);
  expect(calls).toHaveLength(3);
  expect(calls[2].source).toBe(card("a").preview!);
  calls[2].fail();
  await flush();
  show(card("a"), card("b"));
  expect(calls).toHaveLength(3);
  queue.pause();
});

test("平移后六张旧图都退到缓冲区，六张新可见图应直接起跑", () => {
  const { show, calls, queue } = harness();
  const old = Array.from({ length: 6 }, (_, i) => card("old-" + i));
  show(...old);
  show(...old.map((item) => ({ ...item, x: 103 })), ...old.map((item) => card("new-" + item.id)));
  expect(calls).toHaveLength(12);
  expect(calls.slice(0, 6).every((call) => call.signal.aborted)).toBe(true);
  queue.pause();
});

test("千节点图在同一视口下按 URL 去重，刷新场景不重启相同的六个下载", () => {
  const { show, queue, calls } = harness();
  const cards = Array.from({ length: 1000 }, (_, i) =>
    card(String(i), i % 90, "/files/" + (i % 500) + "?v=thumb"),
  );
  const ranked = rankCovers(cards, viewport);
  expect(ranked.size).toBe(500);
  expect([...ranked.values()].every((use) => use.cards.length === 2)).toBe(true);
  show(...cards);
  show(...cards.map((item) => ({ ...item })));
  expect(calls).toHaveLength(6);
  expect(calls.every((call) => !call.signal.aborted)).toBe(true);
  queue.pause();
});
