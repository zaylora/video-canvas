import { UPLOAD_SIZE_LIMIT } from "@/constants/canvas";
import type { VideoOperation, VideoMetadata } from "@/api/product-plugins/video-type";
import { MAX_STAGED_FRAMES } from "@/utils/canvas/frame";
import { TRIM_MIN_GAP, thumbTimes } from "@/utils/canvas/trim";
import { frameEngine, trimEngine } from "@/utils/canvas/trim-engine";
import { prepareCustomImage } from "./custom-result";

function check(valid: unknown): asserts valid {
  if (!valid) throw new Error("Invalid video plugin request");
}
function record(input: unknown) {
  check(input && typeof input === "object" && !Array.isArray(input));
  return input as Record<string, unknown>;
}
function only(fields: Record<string, unknown>, keys: string[]) {
  check(Object.keys(fields).every((key) => keys.includes(key)));
}
function validTime(time: unknown, duration: number): time is number {
  return typeof time === "number" && Number.isFinite(time) && time >= 0 && time <= duration;
}

/** 时间单位为秒，所有读取固定在当前节点。 */
export function checkVideoRequest(
  method: string,
  input: unknown,
  duration: number,
  permissions: readonly string[],
) {
  check(permissions.includes("canvas.video." + method));
  const fields = record(input);
  switch (method) {
    case "metadata":
    case "read":
      only(fields, []);
      return { method } as const;
    case "frame": {
      only(fields, ["time"]);
      const { time } = fields;
      check(validTime(time, duration));
      return { method, time } as const;
    }
    case "thumbnails": {
      only(fields, ["count"]);
      const { count } = fields;
      check(typeof count === "number" && Number.isInteger(count) && count > 0 && count <= 32);
      return { method, count } as const;
    }
    case "trim": {
      only(fields, ["start", "end", "keepAudio"]);
      const { start, end, keepAudio } = fields;
      check(
        validTime(start, duration) &&
          validTime(end, duration) &&
          end - start >= TRIM_MIN_GAP - 1e-6 &&
          typeof keepAudio === "boolean",
      );
      return { method, start, end, keepAudio } as const;
    }
    default:
      throw new Error("Unknown video operation");
  }
}

function operation(value: unknown, permissions: readonly string[]): VideoOperation {
  const fields = record(value);
  const { type, label, mediaType, image, video, linkFromSource } = fields;
  check(permissions.includes("canvas.history.commit") && permissions.includes("canvas.video.read"));
  check(label === undefined || (typeof label === "string" && label.trim() && label.length <= 160));
  if (type === "update-node") {
    only(fields, ["type", "label"]);
    check(typeof label === "string" && permissions.includes("canvas.node.update"));
    return { type, label };
  }
  check(type === "create-node" || type === "replace-node");
  check(
    permissions.includes("canvas.asset.create") &&
      permissions.includes(type === "create-node" ? "canvas.node.create" : "canvas.node.replace"),
  );
  check(mediaType === "image" || mediaType === "video");
  only(fields, [
    "type",
    "label",
    "mediaType",
    mediaType,
    ...(type === "create-node" ? ["linkFromSource"] : []),
  ]);
  check(linkFromSource === undefined || typeof linkFromSource === "boolean");
  if (mediaType === "image") {
    check(
      type === "create-node" &&
        image instanceof Blob &&
        image.size > 0 &&
        image.size <= UPLOAD_SIZE_LIMIT.image &&
        ["image/png", "image/jpeg", "image/webp"].includes(image.type),
    );
    return { type, mediaType, image, label, linkFromSource };
  }
  check(
    video instanceof Blob &&
      video.size > 0 &&
      video.size <= UPLOAD_SIZE_LIMIT.video &&
      ["video/mp4", "video/webm"].includes(video.type.split(";")[0]),
  );
  return type === "create-node"
    ? { type, mediaType, video, label, linkFromSource }
    : { type, mediaType, video, label };
}

/** 批量提交只支持图片新建，先验证整批再交给画布。 */
export function readVideoResult(value: unknown, permissions: readonly string[]) {
  const fields = record(value);
  if (fields.type !== "batch") return [operation(fields, permissions)];
  only(fields, ["type", "operations"]);
  const items = fields.operations;
  check(Array.isArray(items) && items.length > 0 && items.length <= MAX_STAGED_FRAMES);
  return Array.from(items, (item) => {
    const result = operation(item, permissions);
    check(result.type === "create-node" && result.mediaType === "image");
    return result;
  });
}

/** 使用素材本身探测尺寸、时长和音轨，帧率为采样值。 */
export async function probeVideo(blob: Blob, signal: AbortSignal): Promise<VideoMetadata> {
  signal.throwIfAborted();
  const { Input, BlobSource, ALL_FORMATS } = await import("mediabunny");
  const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryVideoTrack();
    check(track);
    const duration = await input.computeDuration();
    const { displayWidth: width, displayHeight: height } = track;
    check(Number.isFinite(duration) && duration > 0 && width > 0 && height > 0);
    const hasAudio = !!(await input.getPrimaryAudioTrack());
    const fps = await track.computePacketStats(60).then(
      (stats) => stats.averagePacketRate,
      () => 0,
    );
    signal.throwIfAborted();
    return {
      width,
      height,
      duration,
      hasAudio,
      ...(Number.isFinite(fps) && fps > 0 ? { frameRate: fps } : {}),
    };
  } finally {
    input.dispose();
  }
}

export async function prepareVideoOutput(
  result: Exclude<VideoOperation, { type: "update-node" }>,
  signal: AbortSignal,
) {
  if (result.mediaType === "image") return prepareCustomImage(result.image, signal);
  const { width, height } = await probeVideo(result.video, signal);
  const ext = result.video.type.startsWith("video/mp4") ? "mp4" : "webm";
  return {
    aspect: width / height,
    file: new File([result.video], "plugin-video." + ext, { type: "video/" + ext }),
  };
}

export async function videoRequest(
  method: string,
  input: unknown,
  source: Blob,
  metadata: VideoMetadata,
  permissions: readonly string[],
  signal: AbortSignal,
  onProgress: (ratio: number) => void,
) {
  signal.throwIfAborted();
  const request = checkVideoRequest(method, input, metadata.duration, permissions);
  if (request.method === "metadata") return metadata;
  if (request.method === "read") return source;
  const src = URL.createObjectURL(source);
  try {
    if (request.method === "trim")
      return await trimEngine.encode({
        ...request,
        src,
        signal,
        onProgress,
        discardAudio: !request.keepAudio,
      });
    if (request.method === "frame")
      return await frameEngine.frameAt(
        src,
        request.time,
        { maxEdge: 4096, type: "image/png" },
        signal,
      );
    if (request.method !== "thumbnails") throw new Error("Invalid request");
    const output: Blob[] = [];
    for (const time of thumbTimes(metadata.duration, request.count)) {
      signal.throwIfAborted();
      output.push(
        await frameEngine.frameAt(src, time, { maxEdge: 192, type: "image/jpeg" }, signal),
      );
    }
    return output;
  } finally {
    URL.revokeObjectURL(src);
  }
}
