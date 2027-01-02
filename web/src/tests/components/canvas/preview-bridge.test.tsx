import { expect, test } from "bun:test";

import { MediaPreview, VideoPoster } from "@/components/canvas/media-preview";
import { createPreviewBridge, PreviewBridgeContext } from "@/components/canvas/preview-bridge";
import { installStaticMotionDom } from "@/tests/helpers/dom";
import { variantUrl } from "@/utils/canvas/media-lod";

test("仅在同一画布内复用已挂载的图片，换版、受限媒体和未知来源不能借用", async () => {
  const dom = await installStaticMotionDom();
  const bridge = createPreviewBridge();
  const src = "/files/preview/one.png";
  const key = variantUrl(src, "thumb", "overview").url;
  const { container, unmount } = await dom.mount(
    <PreviewBridgeContext value={bridge}>
      <MediaPreview src={src} mode="thumb" />
      <MediaPreview src={src} mode="thumb" />
      <MediaPreview src="/api/v1/canvas-media/room/asset" mode="thumb" />
      <MediaPreview src="https://cdn.example.org/files/p.png" mode="thumb" />
    </PreviewBridgeContext>,
  );
  try {
    expect(bridge.near(key)).toBeUndefined();
    const images = Array.from(container.querySelectorAll("img"));
    for (const image of images) {
      Object.defineProperties(image, {
        naturalWidth: { value: 256 },
        naturalHeight: { value: 128 },
        complete: { value: true },
      });
      await dom.act(() => {
        image.dispatchEvent(new Event("load"));
      });
    }
    expect(images).toContain(bridge.near(key)!);
    expect(createPreviewBridge().near(key)).toBeUndefined();
    expect(
      bridge.near(variantUrl("/files/preview/two.png", "thumb", "overview").url),
    ).toBeUndefined();
    expect(
      bridge.near(variantUrl("/api/v1/canvas-media/room/asset", "thumb", "overview").url),
    ).toBeUndefined();
    expect(
      bridge.near(variantUrl("https://cdn.example.org/files/p.png", "thumb", "overview").url),
    ).toBeUndefined();
  } finally {
    await unmount();
    dom.restore();
  }
  expect(bridge.near(key)).toBeUndefined();
}, 30000);

test("重挂近景时以远景小图打底，已加载时撤下，不能误删相同地址的新图", async () => {
  const dom = await installStaticMotionDom();
  const bridge = createPreviewBridge();
  const img = "/files/preview/from-gpu.png";
  const clip = "/files/preview/from-gpu.mp4";
  const key = variantUrl(img, "thumb", "overview").url;
  const poster = variantUrl(clip, "poster", "overview").url;
  const old = document.createElement("canvas");
  const current = document.createElement("canvas");
  const restricted = "/api/v1/canvas-media/room/asset";
  bridge.remember(key, old);
  bridge.remember(key, current);
  bridge.forget(key, old);
  bridge.remember(variantUrl(restricted, "thumb", "overview").url, old);
  const drawn: unknown[] = [];
  const proto = dom.win.HTMLCanvasElement.prototype;
  const original = Object.getOwnPropertyDescriptor(proto, "getContext")!;
  Object.defineProperty(proto, "getContext", {
    configurable: true,
    value: () => ({ drawImage: (canvas: HTMLCanvasElement) => drawn.push(canvas) }),
  });
  const { container, unmount } = await dom.mount(
    <PreviewBridgeContext value={bridge}>
      <MediaPreview src={img} mode="thumb" />
      <VideoPoster src={clip} />
      <MediaPreview src={restricted} mode="thumb" />
    </PreviewBridgeContext>,
  );
  try {
    expect(drawn).toHaveLength(1);
    expect(drawn[0] === current).toBe(true);
    expect(container.querySelectorAll('[data-slot="media-skeleton"]')).toHaveLength(2);
    expect(
      container
        .querySelector("canvas")!
        .parentElement!.querySelector('[data-slot="media-skeleton"]'),
    ).toBeNull();
    await dom.act(() => bridge.remember(poster, old));
    expect(drawn).toHaveLength(2);
    expect(drawn[1] === old).toBe(true);
    expect(container.querySelectorAll("canvas")).toHaveLength(2);
    const image = container.querySelector("img")!;
    await dom.act(() => {
      image.dispatchEvent(new Event("load"));
    });
    expect(container.querySelectorAll("canvas")).toHaveLength(1);
    await dom.act(() => bridge.clear());
    expect(container.querySelectorAll("canvas")).toHaveLength(0);
    expect(bridge.overview(key)).toBeUndefined();
    expect(bridge.overview(poster)).toBeUndefined();
  } finally {
    await unmount();
    Object.defineProperty(proto, "getContext", original);
    dom.restore();
  }
});
