import { describe, expect, spyOn, test } from "bun:test";
import { useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { MediaPreview, VideoPoster } from "@/components/canvas/media-preview";
import { createPreviewBridge, PreviewBridgeContext } from "@/components/canvas/preview-bridge";
import { CanvasEditorProviders, type CanvasEditorApi } from "@/components/canvas-editor/editor-api";
import { installStaticMotionDom } from "@/tests/helpers/dom";
import { posterRetryDelay } from "@/utils/canvas/media-lod";

const SRC = "/files/abc/a.png";

/** 数 img 标签里 src 命中某段文字的个数 */
const imgCount = (out: string, needle: string) =>
  [...out.matchAll(/<img[^>]*\ssrc="([^"]*)"/g)].filter((match) => match[1].includes(needle))
    .length;

describe("MediaPreview 的 full 模式（不依赖画布缩放）", () => {
  test("缩略图和原图两层都渲染：缩略图先出，原图加载完再叠上去", () => {
    const out = renderToStaticMarkup(<MediaPreview src={SRC} mode="full" />);
    expect(imgCount(out, "v=thumb")).toBe(1);
    // 原图层：地址不带 v 参数
    expect([...out.matchAll(/<img[^>]*\ssrc="([^"]*)"/g)].map((match) => match[1])).toContain(SRC);
    expect(out).not.toContain("<video");
  });

  test("两层都没加载出来时盖着灰色扫光占位", () => {
    const out = renderToStaticMarkup(<MediaPreview src={SRC} mode="full" />);
    expect(out).toContain('data-slot="media-skeleton"');
  });

  test("thumb 模式只请求缩略图，不叠原图", () => {
    const out = renderToStaticMarkup(<MediaPreview src={SRC} mode="thumb" />);
    expect(imgCount(out, "a.png")).toBe(1);
    expect(imgCount(out, "v=thumb")).toBe(1);
  });

  test("外链没有缩略图变体，直接看原图", () => {
    const out = renderToStaticMarkup(
      <MediaPreview src="https://cdn.example.com/a.png" mode="full" />,
    );
    expect(imgCount(out, "cdn.example.com")).toBe(1);
    expect(imgCount(out, "v=thumb")).toBe(0);
  });
});

const scoped = "/api/v1/canvas-media/room/asset?variants=1";

function captureRetryTimers() {
  const pending: Array<() => void> = [];
  const timer = spyOn(window, "setTimeout").mockImplementation(((
    callback: () => void,
    delay: number,
  ) => {
    if (delay >= 2000) pending.push(callback);
    return pending.length;
  }) as never);
  return { pending, restore: () => timer.mockRestore() };
}

test("同画布八个受限缩略图共享一次请求和一次重试，只在最后一个引用离开后释放", async () => {
  const dom = await installStaticMotionDom();
  const timers = captureRetryTimers();
  const pending = Promise.withResolvers<Response>();
  const fetchImage = spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(new Response(null, { status: 502 }))
    .mockImplementation(() => pending.promise);
  const revoke = spyOn(URL, "revokeObjectURL");
  const bridge = createPreviewBridge();
  function Gallery() {
    const [count, setCount] = useState(8);
    return (
      <PreviewBridgeContext value={bridge}>
        {[4, 1, 0].map((n) => (
          <button key={n} type="button" data-count={n} onClick={() => setCount(n)} />
        ))}
        {Array.from({ length: count }, (_, n) => (
          <MediaPreview key={n} src={scoped} mode="thumb" />
        ))}
      </PreviewBridgeContext>
    );
  }
  const view = await dom.mount(<Gallery />);
  const resize = (count: number) =>
    dom.click(view.container.querySelector(`[data-count="${count}"]`));
  try {
    await dom.flush();
    expect(fetchImage).toHaveBeenCalledTimes(1);
    expect(timers.pending).toHaveLength(1);
    await resize(4);
    expect(fetchImage.mock.calls[0]![1]?.signal?.aborted).toBe(false);
    await dom.act(() => timers.pending.shift()!());
    expect(fetchImage).toHaveBeenCalledTimes(2);
    for (const [url, init] of fetchImage.mock.calls) {
      expect(url).toBe(scoped + "&v=thumb");
      expect(init).toMatchObject({ cache: "no-store", redirect: "error" });
    }
    await dom.act(async () => {
      pending.resolve(new Response("preview", { headers: { "Content-Type": "image/png" } }));
    });
    await dom.flush();
    const images = Array.from(view.container.querySelectorAll("img[src]"));
    expect(images).toHaveLength(4);
    const url = images[0]!.src;
    expect(url.startsWith("blob:")).toBe(true);
    expect(images.every((image) => image.src === url)).toBe(true);
    await resize(1);
    expect(revoke).not.toHaveBeenCalled();
    await resize(0);
    expect(revoke.mock.calls).toEqual([[url]]);
  } finally {
    await view.unmount();
    fetchImage.mockRestore();
    timers.restore();
    revoke.mockRestore();
    dom.restore();
  }
});

test("受限请求按画布和完整地址隔离，旧画布最后一个订阅离开就取消，迟到响应不能回写", async () => {
  const dom = await installStaticMotionDom();
  const old = Promise.withResolvers<Response>();
  const fetchImage = spyOn(globalThis, "fetch")
    .mockImplementationOnce(() => old.promise)
    .mockImplementation(() => new Promise(() => {}));
  const create = spyOn(URL, "createObjectURL");
  function Room() {
    const [id, setId] = useState("a");
    return (
      <CanvasEditorProviders api={{ canvasId: id } as CanvasEditorApi} nodes={[]}>
        <button type="button" onClick={() => setId("b")} />
        <MediaPreview src={scoped} mode="thumb" />
        <MediaPreview src={scoped} mode="thumb" />
        <MediaPreview src={scoped + "&rev=2"} mode="thumb" />
        <VideoPoster src={scoped} />
      </CanvasEditorProviders>
    );
  }
  const view = await dom.mount(<Room />);
  try {
    const urls = [scoped + "&v=thumb", scoped + "&rev=2&v=thumb", scoped + "&v=poster"];
    expect(fetchImage.mock.calls.map(([url]) => url)).toEqual(urls);
    await dom.click(view.container.querySelector("button"));
    expect(fetchImage.mock.calls.map(([url]) => url)).toEqual([...urls, ...urls]);
    const aborted = () => fetchImage.mock.calls.map(([, init]) => init?.signal?.aborted);
    expect(aborted()).toEqual([true, true, true, false, false, false]);
    old.resolve(new Response("old", { headers: { "Content-Type": "image/png" } }));
    await dom.flush();
    expect(create).not.toHaveBeenCalled();
    expect(view.container.querySelector("img[src]")).toBeNull();
  } finally {
    await view.unmount();
    const cancelled = fetchImage.mock.calls.every(([, init]) => init?.signal?.aborted);
    fetchImage.mockRestore();
    create.mockRestore();
    dom.restore();
    expect(cancelled).toBe(true);
  }
});

test("受限缩略图与视频封面在补图后直接展示响应，不额外探测或回退原件", async () => {
  const dom = await installStaticMotionDom();
  const timers = captureRetryTimers();
  const fetchImage = spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(new Response(null, { status: 502 }))
    .mockResolvedValueOnce(new Response(null, { status: 502 }))
    .mockImplementation(
      async () => new Response("preview", { headers: { "Content-Type": "image/jpeg" } }),
    );
  const revoke = spyOn(URL, "revokeObjectURL");
  let released = 0;
  const view = await dom.mount(
    <>
      <MediaPreview src={scoped} mode="thumb" />
      <VideoPoster src={scoped.replace("asset", "video")} />
    </>,
  );
  try {
    await dom.flush();
    expect(fetchImage).toHaveBeenCalledTimes(2);
    expect(timers.pending).toHaveLength(2);
    expect(view.container.querySelectorAll("img[src]")).toHaveLength(0);
    await dom.act(async () => {
      for (const retry of timers.pending.splice(0)) retry();
    });
    await dom.flush();
    const urls = [scoped + "&v=thumb", scoped.replace("asset", "video") + "&v=poster"];
    expect(fetchImage.mock.calls.map(([url]) => url)).toEqual([...urls, ...urls]);
    for (const [, options] of fetchImage.mock.calls) {
      expect(options?.redirect).toBe("error");
      expect(options?.cache).toBe("no-store");
    }
    const images = view.container.querySelectorAll("img");
    expect(images).toHaveLength(2);
    for (const image of images) {
      expect(image.src.startsWith("blob:")).toBe(true);
      await dom.act(() => {
        image.dispatchEvent(new Event("load"));
      });
    }
    expect(timers.pending).toHaveLength(0);
    expect(view.container.querySelector('[role="img"]')).toBeNull();
  } finally {
    await view.unmount();
    fetchImage.mockRestore();
    timers.restore();
    dom.restore();
    released = revoke.mock.calls.length;
    revoke.mockRestore();
  }
  expect(released).toBe(2);
}, 30000);

test("受限预览拒绝无权、缺失和非图片响应，旧图片地址保留原来入口", async () => {
  const dom = await installStaticMotionDom();
  const timers = captureRetryTimers();
  const fetchImage = spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockResolvedValueOnce(new Response(null, { status: 403 }))
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(new Response("not an image"));
  const old = "/api/v1/canvas-media/room/old";
  const view = await dom.mount(
    <>
      {[1, 2, 3, 4].map((i) => (
        <MediaPreview key={i} src={scoped + "&id=" + i} mode="thumb" />
      ))}
      <MediaPreview src={old} mode="thumb" />
      <VideoPoster src={old + "-video"} />
    </>,
  );
  try {
    await dom.flush();
    expect(fetchImage).toHaveBeenCalledTimes(4);
    expect(timers.pending).toHaveLength(0);
    expect(view.container.querySelectorAll('[role="img"]')).toHaveLength(4);
    expect(
      [...view.container.querySelectorAll("img")].map((img) => img.getAttribute("src")),
    ).toEqual([old, old + "-video?v=poster"]);
  } finally {
    await view.unmount();
    fetchImage.mockRestore();
    timers.restore();
    dom.restore();
  }
});

test("持续未就绪时有限退避，离开画布后旧任务不得再请求", async () => {
  const dom = await installStaticMotionDom();
  const timers = captureRetryTimers();
  const fetchImage = spyOn(globalThis, "fetch").mockImplementation(
    async () => new Response(null, { status: 502 }),
  );
  const view = await dom.mount(<MediaPreview src={scoped} mode="thumb" />);
  try {
    await dom.flush();
    let attempt = 0;
    while (posterRetryDelay(attempt) !== null) {
      expect(timers.pending).toHaveLength(1);
      await dom.act(async () => timers.pending.shift()!());
      attempt++;
    }
    expect(fetchImage).toHaveBeenCalledTimes(attempt + 1);
    expect(timers.pending).toHaveLength(0);
    expect(view.container.querySelector('[role="img"]')).not.toBeNull();
    const next = await dom.mount(<MediaPreview src={scoped} mode="thumb" />);
    await dom.flush();
    await next.unmount();
    expect(fetchImage.mock.calls.at(-1)?.[1]?.signal?.aborted).toBe(true);
    await dom.act(async () => timers.pending.shift()!());
    expect(fetchImage).toHaveBeenCalledTimes(attempt + 2);
  } finally {
    await view.unmount();
    fetchImage.mockRestore();
    timers.restore();
    dom.restore();
  }
});

test("原图先到后的缩小过程在缩略图加载完前保留原图，不闪占位", async () => {
  const dom = await installStaticMotionDom();
  function Switching() {
    const [small, setSmall] = useState(false);
    return (
      <>
        <button onClick={() => setSmall(!small)}>toggle</button>
        <MediaPreview src="/files/downgrade.png" mode={small ? "thumb" : "full"} />
      </>
    );
  }
  const { container, unmount } = await dom.mount(<Switching />);
  try {
    const [thumb, full] = container.querySelectorAll("img");
    await dom.act(() => {
      full.dispatchEvent(new Event("load"));
    });
    await dom.click(container.querySelector("button"));
    expect(full.isConnected).toBe(true);
    await dom.act(() => {
      thumb.dispatchEvent(new Event("load"));
    });
    expect(full.isConnected).toBe(false);
    expect(thumb.isConnected).toBe(true);
    await dom.click(container.querySelector("button"));
    expect(thumb.isConnected).toBe(true);
  } finally {
    await unmount();
    dom.restore();
  }
});

test("旧版受限封面失败不绕行，普通封面仍按退避间隔重试", async () => {
  const dom = await installStaticMotionDom();
  const { container, unmount } = await dom.mount(
    <>
      <VideoPoster src="/api/v1/canvas-media/room/clip" />
      <VideoPoster src="/files/preview/retry.mp4" />
    </>,
  );
  const timer = spyOn(globalThis, "setTimeout");
  const retries = () =>
    timer.mock.calls.filter(([, delay]) => delay === posterRetryDelay(0)).length;
  try {
    const [scoped, owner] = container.querySelectorAll("img");
    await dom.act(() => {
      scoped.dispatchEvent(new Event("error"));
    });
    expect(retries()).toBe(0);
    await dom.act(() => {
      owner.dispatchEvent(new Event("error"));
    });
    expect(retries()).toBe(1);
  } finally {
    timer.mockRestore();
    await unmount();
    dom.restore();
  }
});
