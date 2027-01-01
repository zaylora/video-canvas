import { expect, test, spyOn } from "bun:test";
import { mediaSource, inspectAsset, reportRows } from "@/product-plugins/media-inspection/asset";
import type { CanvasNodeData } from "@/types";
import service from "@/utils/requests/service";
import i18n from "i18next";

const node: CanvasNodeData = {
  kind: "audio",
  label: "配音",
  assetId: "asset-1",
  src: "https://untrusted.invalid/ignore?private",
  status: "done",
};
test("内置检查只向个人画布已完成的音视频开放", () => {
  expect(mediaSource(node, true)).toEqual({ kind: "audio", assetId: "asset-1" });
  expect(mediaSource({ ...node, kind: "video" }, true)?.kind).toBe("video");
  expect(mediaSource(node, false)).toBeNull();
  for (const patch of [
    { kind: "image" },
    { assetSource: "official" },
    { status: "running" },
    { status: "error" },
    { pendingTaskIds: ["t"] },
    { uploadProgress: 0 },
    { src: "blob:local" },
    { src: "" },
    { assetId: ".." },
    { assetId: "a/b" },
    { assetId: "" },
    { drama: {} },
    { mediaType: "video" },
  ]) {
    expect(mediaSource({ ...node, ...patch } as CanvasNodeData, true)).toBeNull();
  }
});
test("先按素材 ID 查授权、匹配类型和体积，禁止读节点地址或把失效结果送入解码器", async () => {
  const ctl = new AbortController();
  const meta = { id: "asset-1", kind: "audio", byte_size: 100 };
  const get = spyOn(service, "get");
  try {
    for (const bad of [
      { kind: "video" },
      { id: "other" },
      { byte_size: 0 },
      { byte_size: 536870913 },
    ]) {
      get.mockResolvedValueOnce({ ...meta, ...bad });
      await expect(inspectAsset(mediaSource(node, true)!, ctl.signal)).rejects.toThrow();
    }
    expect(get).toHaveBeenCalledTimes(4);
    get.mockResolvedValueOnce(meta).mockResolvedValueOnce(new Blob(["short"]));
    await expect(inspectAsset(mediaSource(node, true)!, ctl.signal)).rejects.toThrow();
    expect(get.mock.calls.map((c) => c[0])).toEqual([
      ...Array(5).fill("/assets/asset-1"),
      "/assets/asset-1/download",
    ]);
    ctl.abort();
    await expect(inspectAsset(mediaSource(node, true)!, ctl.signal)).rejects.toThrow();
    expect(get).toHaveBeenCalledTimes(6);
  } finally {
    get.mockRestore();
  }
});
test("报告区分未知、无声、近削波和静音区间，视频没有音轨时不宣称音频正常", () => {
  const t = (k: string) => String(i18n.t("canvas:mediaInspection." + k));
  const audio = reportRows(
    {
      kind: "audio",
      duration: 1.5,
      codec: "pcm",
      sampleRate: 8000,
      channels: 2,
      pcmIssue: null,
      pcm: {
        peakDbfs: -Infinity,
        nearClipSamples: 0,
        silenceCount: 1,
        silenceIntervals: [{ start: 0, end: 1.5 }],
        channelImbalanceDb: null,
      },
    },
    t,
  )
    .flat()
    .join(" ");
  expect(audio).toContain("00:00.000 – 00:01.500");
  expect(audio).not.toContain("Infinity");
  expect(audio).toContain(t("silent"));
  const video = reportRows(
    {
      kind: "video",
      duration: null,
      codec: null,
      width: 1080,
      height: 1920,
      aspectRatio: "9:16",
      frameRate: 29.97,
      hasAudio: false,
    },
    t,
  )
    .flat()
    .join(" ");
  for (const expected of [t("unknown"), t("absent"), "1080 × 1920", "9:16", "29.97"])
    expect(video).toContain(expected);
});

test("中英文都提供音视频检查文案", async () => {
  for (const lang of ["zh-CN", "en-US"]) {
    const { mediaInspection } = await Bun.file(
      new URL("../../locales/" + lang + "/canvas.json", import.meta.url),
    ).json();
    expect(mediaInspection.inspect).toBeTruthy();
    expect(mediaInspection.audioTitle).toBeTruthy();
    expect(mediaInspection.videoTitle).toBeTruthy();
    expect(mediaInspection.audioNote).toContain(
      lang === "zh-CN" ? "可播放起点" : "start of playback",
    );
  }
});
