/**
 * 部分 MP4 的 AAC 尾包含补齐帧。Mediabunny 返回末包终点，电影头 mvhd 才记录播放时长。
 * 只沿顶层和 moov 的直接子项读少量头部，跳过 mdat。缺失或不可信时保留轨道测量结果。
 */
export async function movieDuration(blob: Blob, signal: AbortSignal): Promise<number | null> {
  let offset = 0;
  let limit = blob.size;
  let inMovie = false;
  for (let i = 0; i < 32 && offset + 8 <= limit; i++) {
    signal.throwIfAborted();
    const view = new DataView(await blob.slice(offset, Math.min(offset + 48, limit)).arrayBuffer());
    const type = String.fromCharCode(...new Uint8Array(view.buffer, 4, 4));
    if (!offset && type !== "ftyp") return null;
    const size = view.getUint32(0);
    const header = size === 1 ? 16 : 8;
    if (view.byteLength < header) return null;
    const length = size === 1 ? Number(view.getBigUint64(8)) : size;
    if (length < header || length > limit - offset) return null;
    if (!inMovie && type === "moov") {
      inMovie = true;
      limit = offset + length;
      offset += header;
    } else if (inMovie && type === "mvhd") {
      if (length < header + 20) return null;
      const version = view.getUint8(header);
      if (version > 1 || (version === 1 && length < header + 32)) return null;
      const scale = view.getUint32(header + (version ? 20 : 12));
      const ticks = version ? Number(view.getBigUint64(header + 24)) : view.getUint32(header + 16);
      return scale && ticks > 0 && Number.isSafeInteger(ticks) ? ticks / scale : null;
    } else {
      offset += length;
    }
  }
  return null;
}
