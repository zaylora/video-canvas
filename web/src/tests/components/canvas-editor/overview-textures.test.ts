import { expect, test, spyOn } from "bun:test";
import { Container, Texture } from "pixi.js";
import { createOverviewCovers } from "@/components/canvas-editor/gpu/overview-covers";
import { createPreviewBridge } from "@/components/canvas/preview-bridge";
import { installDom } from "@/tests/helpers/dom";

const viewport = { x: 0, y: 0, width: 100, height: 100 };
const card = {
  id: "a",
  x: 2,
  y: 2,
  width: 40,
  height: 40,
  preview: "/files/a?v=thumb&size=overview",
};

test("近景已有像素直接进入 GPU，重建和重入不再下载，销毁时释放底图", async () => {
  const dom = await installDom();
  const bridge = createPreviewBridge();
  const image = document.createElement("img");
  image.src = "/files/a?v=thumb";
  Object.defineProperties(image, {
    complete: { value: true },
    naturalWidth: { value: 512 },
    naturalHeight: { value: 256 },
  });
  document.body.append(image);
  bridge.attach(card.preview, image);
  const drawn: unknown[] = [];
  const proto = dom.win.HTMLCanvasElement.prototype;
  Object.defineProperty(proto, "getContext", {
    value: () => ({ drawImage: (img: unknown) => drawn.push(img), getImageData: () => ({}) }),
  });
  const texture = new Texture();
  const from = spyOn(Texture, "from").mockImplementation(() => texture);
  let paints = 0;
  const covers = createOverviewCovers(() => paints++, bridge);
  const layer = new Container();
  const group = [card, { ...card, id: "b" }];
  try {
    covers.reset(group, layer, []);
    covers.show(viewport, undefined);
    const deadline = Date.now() + 750;
    while (!paints && Date.now() < deadline) await Bun.sleep(2);
    expect(drawn.length).toBe(1);
    expect(drawn[0]).toBe(image);
    expect(layer.children.length).toBe(2);
    covers.show({ ...viewport, x: 500 }, undefined);
    covers.show(viewport, undefined);
    expect(bridge.overview(card.preview)?.width).toBe(96);
    covers.pause();
    layer.destroy({ children: true });
    image.remove();
    const next = new Container();
    covers.reset([card], next, []);
    covers.show(viewport, undefined);
    expect(next.children.length).toBe(1);
    expect(from).toHaveBeenCalledTimes(1);
    next.destroy({ children: true });
  } finally {
    covers.destroy();
    from.mockRestore();
    dom.restore();
  }
  expect(bridge.overview(card.preview)).toBeUndefined();
  expect(texture.destroyed).toBe(true);
}, 30000);

test("受限封面请求可中止，离开后拒绝的旧请求不能触发原件下载", async () => {
  const requests: AbortSignal[] = [];
  const fetchImage = spyOn(globalThis, "fetch").mockImplementation(
    (_, opts) =>
      new Promise((_, reject) => {
        const signal = opts!.signal!;
        requests.push(signal);
        signal.addEventListener("abort", () => reject(signal.reason));
      }),
  );
  const layer = new Container();
  const covers = createOverviewCovers(() => {
    throw new Error("unexpected draw");
  });
  try {
    covers.reset(
      [{ ...card, preview: "/api/v1/canvas-media/c/a?variants=1&v=thumb&size=overview" }],
      layer,
      [],
    );
    covers.show(viewport, undefined);
    expect(requests).toHaveLength(1);
    covers.pause();
    expect(requests[0].aborted).toBe(true);
    await Promise.resolve();
    expect(requests).toHaveLength(1);
  } finally {
    covers.destroy();
    layer.destroy();
    fetchImage.mockRestore();
  }
});
