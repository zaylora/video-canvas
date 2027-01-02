import { expect, test } from "bun:test";
import { useState } from "react";

import { VideoPlayer } from "@/components/video-player";
import { MediaPreview, VideoPoster } from "@/components/canvas/media-preview";
import { useMediaAspect } from "@/hooks/use-media-aspect";
import { installStaticMotionDom } from "@/tests/helpers/dom";

/** 探测器通过 new Image() 额外请求图片，展示层由 React 创建 img。 */
async function withImageCounter(
  run: (
    dom: Awaited<ReturnType<typeof installStaticMotionDom>>,
    requests: string[],
  ) => Promise<void>,
) {
  const dom = await installStaticMotionDom();
  const requests: string[] = [];
  const saved = Object.getOwnPropertyDescriptor(globalThis, "Image");
  Object.defineProperty(globalThis, "Image", {
    configurable: true,
    value: class {
      set src(url: string) {
        requests.push(url);
      }
    },
  });
  try {
    await run(dom, requests);
  } finally {
    if (saved) Object.defineProperty(globalThis, "Image", saved);
    else Reflect.deleteProperty(globalThis, "Image");
    dom.restore();
  }
}

function load(image: HTMLImageElement, width: number, height: number) {
  Object.defineProperties(image, {
    naturalWidth: { value: width, configurable: true },
    naturalHeight: { value: height, configurable: true },
    complete: { value: true, configurable: true },
  });
  image.dispatchEvent(new Event("load"));
}

test("同一个素材有多个节点，直接复用实际显示的图片尺寸，版本切换隔离旧回调", async () => {
  await withImageCounter(async (dom, requests) => {
    const first = "/files/measure/one.png";
    const second = "/files/measure/two.png";
    function Viewer({ src }: { src: string }) {
      const aspect = useMediaAspect(src, "image");
      return <output>{aspect ?? "?"}</output>;
    }
    function Scene() {
      const [src, setSrc] = useState(first);
      return (
        <>
          <button onClick={() => setSrc(second)}>换版</button>
          <Viewer src={src} />
          <Viewer src={src} />
          <MediaPreview src={src} mode="full" />
          <MediaPreview src={first} mode="thumb" />
        </>
      );
    }
    const { container, unmount } = await dom.mount(<Scene />);
    const values = () => Array.from(container.querySelectorAll("output"), (el) => el.textContent);
    try {
      expect(requests).toEqual([]);
      const [thumb, full, old] = container.querySelectorAll("img");
      expect(values()).toEqual(["?", "?"]);
      await dom.act(() => load(thumb, 320, 160));
      expect(values()).toEqual(["2", "2"]);
      await dom.act(() => load(full, 1920, 1080));
      expect(values()).toEqual([String(16 / 9), String(16 / 9)]);
      await dom.act(() => load(old, 320, 160));
      expect(values()).toEqual([String(16 / 9), String(16 / 9)]);
      await dom.click(container.querySelector("button"));
      await dom.act(() => load(old, 60, 120));
      expect(values()).toEqual(["?", "?"]);
      await dom.act(() => load(container.querySelector("img")!, 180, 320));
      expect(values()).toEqual(["0.5625", "0.5625"]);
      expect(requests).toEqual([]);
    } finally {
      await unmount();
    }
  });
}, 30000);

test("已知画幅直接占位，视频使用实际封面校正旧版比例，无效尺寸不覆盖", async () => {
  await withImageCounter(async (dom, requests) => {
    const src = "/files/measure/clip.mp4";
    function Scene() {
      const aspect = useMediaAspect(src, "video", 0.75);
      return (
        <>
          <output>{aspect}</output>
          <VideoPoster src={src} />
        </>
      );
    }
    const { container, unmount } = await dom.mount(<Scene />);
    try {
      expect(container.querySelector("output")!.textContent).toBe("0.75");
      const poster = container.querySelector("img")!;
      await dom.act(() => load(poster, 0, 0));
      expect(container.querySelector("output")!.textContent).toBe("0.75");
      await dom.act(() => load(poster, 512, 256));
      expect(container.querySelector("output")!.textContent).toBe("2");
      expect(requests).toEqual([]);
      expect(container.querySelector("video")).toBeNull();
    } finally {
      await unmount();
    }
  });
});

test("仅未提供画幅的外链视频共享一次元数据探测，最后一处卸载时中止", async () => {
  const dom = await installStaticMotionDom();
  const videos: HTMLVideoElement[] = [];
  Object.defineProperty(dom.win.HTMLMediaElement.prototype, "src", {
    configurable: true,
    set(this: HTMLVideoElement, value: string) {
      videos.push(this);
      this.setAttribute("src", value);
    },
  });
  dom.win.HTMLMediaElement.prototype.load = () => {};
  const src = "https://media.example.org/unmanaged.mp4";
  function Viewer({ known }: { known?: number }) {
    const aspect = useMediaAspect(src, "video", known);
    return <output>{aspect ?? "?"}</output>;
  }
  function Scene() {
    const [count, setCount] = useState(2);
    return (
      <>
        <button onClick={() => setCount(count - 1)}>减一</button>
        {count >= 1 && <Viewer />}
        {count === 2 && <Viewer />}
        {count === 0 && <Viewer known={0.5} />}
      </>
    );
  }
  const { container, unmount } = await dom.mount(<Scene />);
  try {
    expect(videos).toHaveLength(1);
    await dom.click(container.querySelector("button"));
    expect(videos[0].getAttribute("src")).toBe(src);
    await dom.click(container.querySelector("button"));
    expect(videos[0].hasAttribute("src")).toBe(false);
    expect(videos).toHaveLength(1);
    expect(container.querySelector("output")!.textContent).toBe("0.5");
  } finally {
    await unmount();
    dom.restore();
  }
});

test("共享画布的角色主图和补充图在低缩放只用缩略图，已知外链视频不创建探测播放器", async () => {
  await withImageCounter(async (dom, requests) => {
    const { ReactFlowProvider, useStoreApi } = await import("@xyflow/react");
    const { TooltipProvider } = await import("@/components/ui/tooltip");
    const { CharacterCanvasNode } = await import("@/components/canvas-editor/character-node");
    const { VideoCanvasNode } = await import("@/components/canvas-editor/video-node");
    const { SharedCanvasProvider } = await import("@/utils/canvas/read-only");
    let videos = 0;
    Object.defineProperty(dom.win.HTMLMediaElement.prototype, "src", {
      configurable: true,
      set() {
        videos += 1;
      },
    });
    dom.win.HTMLMediaElement.prototype.load = () => {};
    function Example() {
      const store = useStoreApi();
      const [ready, setReady] = useState(false);
      if (!ready)
        return (
          <button
            onClick={() => {
              store.setState({ transform: [0, 0, 0.15] });
              setReady(true);
            }}
          >
            开始
          </button>
        );
      return (
        <>
          <CharacterCanvasNode
            id="person"
            data={{
              kind: "character",
              label: "角色",
              src: "/files/measure/person.png",
              mediaAspect: 1,
              character: {
                name: "角色",
                look: "主图",
                description: "",
                voice: null,
                extras: [{ assetId: "3", src: "/files/measure/extra.png", origin: "upload" }],
              },
            }}
          />
          <VideoCanvasNode
            id="clip"
            data={{
              kind: "video",
              label: "成片",
              src: "https://example.org/known.mp4",
              mediaAspect: 1.5,
            }}
          />
        </>
      );
    }
    const { container, unmount } = await dom.mount(
      <ReactFlowProvider>
        <SharedCanvasProvider value>
          <TooltipProvider>
            <Example />
          </TooltipProvider>
        </SharedCanvasProvider>
      </ReactFlowProvider>,
    );
    try {
      await dom.click(container.querySelector("button"));
      expect(Array.from(container.querySelectorAll("img"), (el) => el.getAttribute("src"))).toEqual(
        ["/files/measure/person.png?v=thumb", "/files/measure/extra.png?v=thumb"],
      );
      expect(videos).toBe(0);
      expect(requests).toEqual([]);
    } finally {
      await unmount();
    }
  });
}, 30000);

test("播放器已有的视频元数据校正封面比例，原始尺寸优先", async () => {
  await withImageCounter(async (dom, requests) => {
    const src = "/files/measure/real-clip.mp4";
    function Scene() {
      const aspect = useMediaAspect(src, "video", 0.75);
      return (
        <>
          <output>{aspect}</output>
          <VideoPoster src={src} />
          <VideoPlayer src={src} />
        </>
      );
    }
    const proto = dom.win.HTMLMediaElement.prototype;
    proto.pause = () => {};
    proto.load = () => {};
    const { container, unmount } = await dom.mount(<Scene />);
    try {
      await dom.click(container.querySelector("button")!);
      const video = container.querySelector("video")!;
      Object.defineProperties(video, {
        videoWidth: { value: 1920 },
        videoHeight: { value: 1080 },
      });
      await dom.act(() => {
        video.dispatchEvent(new Event("loadedmetadata"));
      });
      expect(container.querySelector("output")!.textContent).toBe(String(1920 / 1080));
      await dom.act(() => load(container.querySelector("img")!, 512, 289));
      expect(container.querySelector("output")!.textContent).toBe(String(1920 / 1080));
      expect(requests).toEqual([]);
    } finally {
      await unmount();
    }
  });
}, 30000);
