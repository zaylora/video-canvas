import { getAssetMetadata, readAssetBlob } from "@/api/asset";
import type { CanvasNodeData } from "@/types";
import { inspectMedia, type MediaInspection } from "./index";

export type InspectionSource = { kind: MediaInspection["kind"]; assetId: string };

/** 仅从当前个人画布取宿主素材 ID，绝不把节点地址交给下载器。 */
export function mediaSource(data: CanvasNodeData, personal: boolean): InspectionSource | null {
  const { kind, assetId } = data;
  if (
    !personal ||
    data.drama ||
    data.assetSource === "official" ||
    (kind !== "audio" && kind !== "video") ||
    !assetId ||
    !/^[a-zA-Z0-9_-]+$/.test(assetId) ||
    !data.src ||
    /^(blob|data):/i.test(data.src) ||
    (data.mediaType && data.mediaType !== kind) ||
    data.uploadProgress !== undefined ||
    data.pendingTaskIds?.length ||
    data.status === "running" ||
    data.status === "error"
  )
    return null;
  return { kind, assetId };
}

/** 先验证服务端元数据，下载后复核长度，检查过程不创建画布版本。 */
export async function inspectAsset(source: InspectionSource, signal: AbortSignal) {
  signal.throwIfAborted();
  const { kind, assetId } = source;
  const asset = await getAssetMetadata(assetId, signal);
  signal.throwIfAborted();
  if (asset.kind !== kind || asset.id !== assetId) throw new Error("Asset changed");
  if (
    !Number.isSafeInteger(asset.byteSize) ||
    asset.byteSize <= 0 ||
    asset.byteSize > 512 * 1024 * 1024
  )
    throw new RangeError("Invalid media size");
  const file = await readAssetBlob(assetId, signal);
  signal.throwIfAborted();
  if (file.size !== asset.byteSize) throw new Error("Incomplete file");
  return inspectMedia(file, kind, signal);
}

function time(seconds: number) {
  const ms = Math.round(seconds * 1000);
  return (
    String(Math.floor(ms / 60000)).padStart(2, "0") +
    ":" +
    String(Math.floor(ms / 1000) % 60).padStart(2, "0") +
    "." +
    String(ms % 1000).padStart(3, "0")
  );
}

/** 界面和剪贴板使用同一份数值，避免将未知指标或未完整解码的音轨误报为正常。 */
export function reportRows(r: MediaInspection, t: (key: string) => string) {
  const unknown = t("unknown");
  const rows: [string, string][] = [
    [t("duration"), r.duration === null ? unknown : time(r.duration)],
    [t("codec"), r.codec?.toUpperCase() || unknown],
  ];
  if (r.kind === "video") {
    rows.push(
      [t("dimensions"), r.width && r.height ? r.width + " × " + r.height : unknown],
      [t("aspect"), r.aspectRatio ?? unknown],
      [t("rate"), r.frameRate ? r.frameRate.toFixed(2) + " fps" : unknown],
      [t("audio"), r.hasAudio === null ? unknown : t(r.hasAudio ? "present" : "absent")],
    );
  } else {
    rows.push(
      [t("sampleRate"), r.sampleRate ? r.sampleRate + " Hz" : unknown],
      [t("channels"), r.channels ? String(r.channels) : unknown],
    );
    if (!r.pcm) rows.push([t("sampling"), t(r.pcmIssue ?? "incomplete")]);
    else {
      const p = r.pcm;
      rows.push(
        [t("peak"), Number.isFinite(p.peakDbfs) ? p.peakDbfs.toFixed(2) + " dBFS" : t("silent")],
        [t("clip"), String(p.nearClipSamples)],
        [t("gaps"), String(p.silenceCount)],
      );
      if (p.channelImbalanceDb !== null)
        rows.push([
          t("difference"),
          Number.isFinite(p.channelImbalanceDb)
            ? p.channelImbalanceDb.toFixed(2) + " dB"
            : t("muted"),
        ]);
      if (p.silenceIntervals.length)
        rows.push([
          t("ranges"),
          p.silenceIntervals.map((i) => time(i.start) + " – " + time(i.end)).join("\n"),
        ]);
    }
  }
  return rows;
}
