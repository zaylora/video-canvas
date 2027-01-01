import { expect, spyOn, test } from "bun:test";
import { installDom } from "@/tests/helpers/dom";
import { setToken, removeToken } from "@/utils/storage/token";
import { useMeStore } from "@/store/me";
import type { MeDto } from "@/api/me/type";
import type { CanvasNodeData } from "@/types";
import * as assets from "@/product-plugins/media-inspection/asset";

test("节点检查可重试、复制，切换素材和登录账号时取消未完成的检查", async () => {
  const dom = await installDom();
  const { useMediaInspection } = await import("@/product-plugins/media-inspection/panel");
  const { useState } = await import("react");
  const original = useMeStore.getState();
  const run = spyOn(assets, "inspectAsset");
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (_text: string) => {} },
  });
  const copy = spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  const node: CanvasNodeData = { kind: "video", assetId: "asset1", src: "/preview", label: "镜头" };
  function Test() {
    const [data, setData] = useState(node);
    const check = useMediaInspection("id", data, true);
    return (
      <>
        {check.action && (
          <button type="button" id="open" onClick={check.open}>
            {check.action.label}
          </button>
        )}
        <button type="button" id="switch" onClick={() => setData({ ...node, assetId: "asset2" })} />
        {check.panel}
      </>
    );
  }
  try {
    setToken("x." + btoa(JSON.stringify({ user_id: 7 })) + ".x", Date.now() / 1000 + 3600);
    useMeStore.getState().setMe({ id: "7" } as MeDto);
    run
      .mockRejectedValueOnce(new Error("private-path"))
      .mockResolvedValueOnce({
        kind: "video",
        codec: "avc",
        duration: 1.08,
        width: 1280,
        height: 720,
        aspectRatio: "16:9",
        frameRate: 25,
        hasAudio: false,
      })
      .mockImplementation(() => new Promise(() => {}));
    const v = await dom.mount(<Test />);
    try {
      const btn = (label: string) =>
        Array.from(document.querySelectorAll("button")).find((b) => b.textContent === label);
      const changeAccount = async (user_id: number) => {
        await dom.act(async () => {
          setToken("x." + btoa(JSON.stringify({ user_id })) + ".x", Date.now() / 1000 + 3600);
          window.dispatchEvent(new Event("storage"));
        });
      };
      await changeAccount(8);
      expect(btn("检查素材")).toBeUndefined();
      await changeAccount(7);
      await dom.click(btn("检查素材"));
      await dom.flush();
      expect(document.body.textContent).not.toContain("private-path");
      await dom.click(btn("重试"));
      await dom.flush();
      expect(document.body.textContent).toContain("1280 × 720");
      expect(document.querySelector('[role="dialog"]')?.textContent).toContain("00:01.080");
      await dom.click(btn("复制报告"));
      expect(copy.mock.calls[0]![0]).toContain("时长  00:01.080");
      expect(copy.mock.calls[0]![0]).toContain("16:9");
      expect(copy.mock.calls[0]![0]).not.toContain("/preview");
      await dom.click(btn("关闭检查"));
      await dom.click(v.container.querySelector("#open"));
      const signal = run.mock.calls.at(-1)![1];
      expect(signal.aborted).toBe(false);
      await dom.click(v.container.querySelector("#switch"));
      expect(signal.aborted).toBe(true);
      expect(document.querySelector('[role="dialog"]')).toBeNull();
      await dom.click(v.container.querySelector("#open"));
      const last = run.mock.calls.at(-1)![1];
      await dom.act(async () => useMeStore.setState({ me: null, status: "idle" }));
      expect(last.aborted).toBe(true);
      expect(document.querySelector('[role="dialog"]')).toBeNull();
    } finally {
      await v.unmount();
    }
  } finally {
    run.mockRestore();
    copy.mockRestore();
    useMeStore.setState(original);
    removeToken();
    dom.restore();
  }
}, 15000);
test("真实工具栏在缺失音频和禁用画布时撤回入口", async () => {
  const dom = await installDom();
  const { NodeActionBar } = await import("@/components/canvas/node-action-bar");
  const { TooltipProvider } = await import("@/components/ui/tooltip");
  const { NODE_TOOLBAR } = await import("@/constants/node-toolbar");
  const { CanvasAudioAvailability } = await import("@/hooks/use-audio-availability");
  const { ProductPluginCatalog, usePersonalPluginCanvas } =
    await import("@/product-plugins/catalog");
  const { useMediaInspection } = await import("@/product-plugins/media-inspection/panel");
  const { useState } = await import("react");
  const { default: service } = await import("@/utils/requests/service");
  const original = useMeStore.getState();
  const get = spyOn(service, "get").mockResolvedValue([]);
  const run = spyOn(assets, "inspectAsset").mockImplementation(() => new Promise(() => {}));
  const node: CanvasNodeData = { kind: "audio", assetId: "voice", label: "原声", src: "/unused" };
  function Toolbar() {
    const check = useMediaInspection("audio-id", node, usePersonalPluginCanvas());
    return (
      <>
        <TooltipProvider>
          <NodeActionBar
            config={{
              ...NODE_TOOLBAR.audio,
              actions: [...NODE_TOOLBAR.audio.actions, ...(check.action ? [check.action] : [])],
            }}
            gate={{ visible: true, actionsDisabled: false }}
            label="原声"
            onAction={check.action ? { [check.action.id]: check.open } : {}}
            onGridPick={() => {}}
          />
        </TooltipProvider>
        {check.panel}
      </>
    );
  }
  function Page() {
    const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
    const [enabled, setEnabled] = useState(false);
    return (
      <ProductPluginCatalog enabled={enabled}>
        <CanvasAudioAvailability.Provider value={gone}>
          <button type="button" id="activate" onClick={() => setEnabled(true)} />
          <button type="button" id="missing" onClick={() => setGone(new Set(["voice"]))} />
          <Toolbar />
        </CanvasAudioAvailability.Provider>
      </ProductPluginCatalog>
    );
  }
  try {
    setToken("x." + btoa(JSON.stringify({ user_id: 7 })) + ".x", Date.now() / 1000 + 3600);
    useMeStore.getState().setMe({ id: "7" } as MeDto);
    const v = await dom.mount(<Page />);
    try {
      const btn = () =>
        Array.from(v.container.querySelectorAll("button")).find(
          (b) => b.textContent === "检查素材",
        );
      expect(btn()).toBeUndefined();
      await dom.click(v.container.querySelector("#activate"));
      await dom.click(btn());
      expect(run).toHaveBeenCalledTimes(1);
      await dom.click(v.container.querySelector("#missing"));
      expect(btn()).toBeUndefined();
      expect(run.mock.calls[0]![1].aborted).toBe(true);
      expect(document.querySelector('[role="dialog"]')).toBeNull();
    } finally {
      await v.unmount();
    }
  } finally {
    get.mockRestore();
    run.mockRestore();
    useMeStore.setState(original);
    removeToken();
    dom.restore();
  }
}, 15000);
