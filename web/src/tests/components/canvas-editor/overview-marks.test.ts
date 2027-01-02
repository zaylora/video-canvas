import { expect, test, spyOn } from "bun:test";
import { Container, Texture } from "pixi.js";
import { overviewMarks } from "@/components/canvas-editor/gpu/overview-marks";
import { createOverviewCovers } from "@/components/canvas-editor/gpu/overview-covers";
import { installDom } from "@/tests/helpers/dom";

const viewport = { x: 0, y: 0, width: 100, height: 100 };
const card = {
  id: "a",
  x: 2,
  y: 2,
  width: 40,
  height: 40,
  preview: "/files/a?v=thumb",
};

test("共享封面到达隐藏各节点的占位，离屏和重入时由纹理状态恢复", async () => {
  const dom = await installDom();
  const image = document.createElement("img");
  image.src = "/files/a?v=thumb";
  Object.defineProperties(image, {
    complete: { value: true },
    naturalWidth: { value: 512 },
    naturalHeight: { value: 256 },
  });
  document.body.append(image);
  const originalImage = Object.getOwnPropertyDescriptor(globalThis, "Image");
  Object.defineProperty(globalThis, "Image", {
    configurable: true,
    value: function () {
      return image;
    },
  });
  image.decode = async () => {};
  const drawn: unknown[] = [];
  const proto = dom.win.HTMLCanvasElement.prototype;
  Object.defineProperty(proto, "getContext", {
    value: () => ({ drawImage: (img: unknown) => drawn.push(img), getImageData: () => ({}) }),
  });
  const texture = new Texture();
  const from = spyOn(Texture, "from").mockImplementation(() => texture);
  let paints = 0;
  const covers = createOverviewCovers(() => paints++);
  const layer = new Container();
  const group = [
    { ...card, kind: "image" as const },
    { ...card, kind: "image" as const, id: "b" },
  ];
  const { marks, badges, placeholders } = overviewMarks(group, () => 1);
  try {
    expect(placeholders.get("a")!.context).toBe(placeholders.get("b")!.context);
    expect(placeholders.get("a")!.visible).toBe(true);
    covers.reset(group, layer, [], undefined, placeholders);
    covers.show(viewport, undefined);
    const deadline = Date.now() + 750;
    while (!paints && Date.now() < deadline) await Bun.sleep(2);
    expect(drawn.length).toBe(1);
    expect(drawn[0]).toBe(image);
    expect(layer.children.length).toBe(2);
    expect(placeholders.get("a")!.visible).toBe(false);
    /** 不经过视口淘汰流程也须恢复对应占位，不能影响同图的其他节点。 */
    const first = layer.children[0];
    first.destroy();
    expect(placeholders.get("a")!.visible).toBe(true);
    expect(placeholders.get("b")!.visible).toBe(false);
    expect(first.listenerCount("destroyed")).toBe(0);
    covers.show(viewport, undefined);
    expect(layer.children).toHaveLength(2);
    expect(placeholders.get("a")!.visible).toBe(false);
    expect(drawn).toHaveLength(1);
    covers.show({ ...viewport, x: 500 }, undefined);
    expect(placeholders.get("a")!.visible).toBe(true);
    covers.show(viewport, undefined);
    expect(placeholders.get("b")!.visible).toBe(false);
  } finally {
    covers.destroy();
    marks.destroy({ children: true });
    badges.destroy();
    layer.destroy({ children: true });
    if (originalImage) Object.defineProperty(globalThis, "Image", originalImage);
    else Reflect.deleteProperty(globalThis, "Image");
    from.mockRestore();
    dom.restore();
  }
  expect(texture.destroyed).toBe(true);
}, 30000);
