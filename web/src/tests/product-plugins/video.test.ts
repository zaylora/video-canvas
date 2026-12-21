import { test, expect } from "bun:test";
import { readVideoResult, checkVideoRequest } from "@/product-plugins/video";
const grants = [
  "canvas.video.read",
  "canvas.asset.create",
  "canvas.node.create",
  "canvas.history.commit",
  "canvas.video.frame",
  "canvas.video.trim",
];
const frame = {
  type: "create-node",
  mediaType: "image",
  image: new Blob(["png"], { type: "image/png" }),
};
test("批量截帧只接受 1 至 9 个图片结果，整批校验", () => {
  const batch = (operations: unknown[]) => readVideoResult({ type: "batch", operations }, grants);
  expect(batch([frame, frame])).toHaveLength(2);
  for (const items of [
    [],
    Array(10).fill(frame),
    [frame, { ...frame, nodeId: "other" }],
    [{ ...frame, type: "replace-node" }],
  ])
    expect(() => batch(items)).toThrow();
});
test("限制视频结果的授权和媒体类型", () => {
  const video = {
    type: "create-node",
    mediaType: "video",
    video: new Blob(["mp4"], { type: "video/mp4" }),
  };
  expect(readVideoResult(video, grants)).toHaveLength(1);
  expect(() => readVideoResult({ ...video, type: "replace-node" }, grants)).toThrow();
  expect(() => readVideoResult({ ...video, video: frame.image }, grants)).toThrow();
  expect(() => readVideoResult(frame, [])).toThrow();
});
test("限制宿主操作到当前视频、合法时间及已批准的能力", () => {
  expect(() => checkVideoRequest("frame", { time: 3 }, 4, grants)).not.toThrow();
  expect(() => checkVideoRequest("frame", { time: 5 }, 4, grants)).toThrow();
  expect(() => checkVideoRequest("frame", { time: 1, nodeId: "other" }, 4, grants)).toThrow();
  expect(() =>
    checkVideoRequest("trim", { start: 1, end: 1.1, keepAudio: true }, 4, grants),
  ).toThrow();
  expect(() => checkVideoRequest("thumbnails", { count: 3 }, 4, grants)).toThrow();
});

test("实际视频文件可探测到音轨、时长和帧率，取消后拒绝继续解析", async () => {
  const file = Bun.file(
    new URL("../../../../backend/internal/marketing/samples/cream_ref.mp4", import.meta.url),
  );
  const source = new Blob([await file.arrayBuffer()], { type: "video/mp4" });
  const controller = new AbortController();
  const { probeVideo } = await import("@/product-plugins/video");
  const info = await probeVideo(source, controller.signal);
  expect(info).toMatchObject({ width: 1280, height: 720, hasAudio: false });
  expect(info.duration).toBeCloseTo(10);
  expect(info.frameRate).toBeCloseTo(24);
  controller.abort();
  await expect(probeVideo(source, controller.signal)).rejects.toThrow();
});
