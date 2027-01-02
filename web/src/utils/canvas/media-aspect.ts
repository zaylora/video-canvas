import type { NodeMediaType } from "@/types";

/**
 * 仅无封面、无可信尺寸的外链视频需要主动读取元数据。
 * 同一地址的最后一个观察者离开时取消，避免过期回调启动第二次请求。
 */
export function probeVideoAspect(url: string, signal: AbortSignal): Promise<number | null> {
  if (signal.aborted) return Promise.resolve(null);
  return new Promise((resolve) => {
    const video = document.createElement("video");
    const done = (aspect: number | null) => {
      signal.removeEventListener("abort", abort);
      video.onloadedmetadata = null;
      video.onerror = null;
      video.removeAttribute("src");
      video.load();
      resolve(aspect);
    };
    const abort = () => done(null);
    signal.addEventListener("abort", abort, { once: true });
    video.preload = "metadata";
    video.crossOrigin = "anonymous";
    video.onloadedmetadata = () =>
      done(
        video.videoWidth > 0 && video.videoHeight > 0 ? video.videoWidth / video.videoHeight : null,
      );
    video.onerror = () => {
      if (video.crossOrigin !== "anonymous") return done(null);
      video.removeAttribute("crossorigin");
      video.src = url;
    };
    video.src = url;
  });
}

/** 本地文件解出来的像素尺寸 */
type PixelSize = { width: number; height: number };

/** 读本地文件尺寸的两个办法，测试时注入假的 */
type FileSizeReaders = {
  imageSize: (file: File) => Promise<PixelSize | null>;
  videoSize: (file: File) => Promise<PixelSize | null>;
};

/** 读本地文件尺寸最多等多久（毫秒）：超时就放弃，不拖住上传 */
const FILE_PROBE_TIMEOUT_MS = 3000;

/** 用 blob 地址临时托着文件，跑完 read 就释放 */
async function withObjectUrl<T>(file: File, read: (url: string) => Promise<T>): Promise<T> {
  const url = URL.createObjectURL(file);
  try {
    return await read(url);
  } finally {
    URL.revokeObjectURL(url);
  }
}

const browserReaders: FileSizeReaders = {
  imageSize: (file) =>
    withObjectUrl(
      file,
      (url) =>
        new Promise((resolve) => {
          const image = new Image();
          image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight });
          image.onerror = () => resolve(null);
          image.src = url;
        }),
    ),
  videoSize: (file) =>
    withObjectUrl(
      file,
      (url) =>
        new Promise((resolve) => {
          const video = document.createElement("video");
          const done = (size: PixelSize | null) => {
            video.removeAttribute("src");
            video.load();
            resolve(size);
          };
          video.preload = "metadata";
          video.onloadedmetadata = () =>
            done({ width: video.videoWidth, height: video.videoHeight });
          video.onerror = () => done(null);
          video.src = url;
        }),
    ),
};

/**
 * 上传前读本地文件的宽高比，让节点一建出来就按真实画幅占位。只读元数据，不上传、不等网络。
 * @param file 要上传的文件
 * @param mediaType 文件种类；音频没有画面，直接返回 null
 * @param readers 读尺寸的办法，默认走浏览器；测试时注入
 * @param timeoutMs 最多等多久，超时返回 null
 * @returns 宽 / 高；读不出来、尺寸为 0、读取出错或超时为 null
 */
export async function probeFileAspect(
  file: File,
  mediaType: NodeMediaType,
  readers: FileSizeReaders = browserReaders,
  timeoutMs: number = FILE_PROBE_TIMEOUT_MS,
): Promise<number | null> {
  if (mediaType === "audio") return null;
  const read = mediaType === "image" ? readers.imageSize : readers.videoSize;
  const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs));
  try {
    const size = await Promise.race([read(file), timeout]);
    return size && size.width > 0 && size.height > 0 ? size.width / size.height : null;
  } catch {
    return null;
  }
}

/** 记下的画幅和量到的差在这以内就算一样（比例的相对误差） */
const ASPECT_EPSILON = 0.005;

/**
 * 量到成片画幅后，要不要把它回写进节点的 mediaAspect。
 * @param recorded 节点里已记下的画幅；没记过为 undefined
 * @param measured 量到的成片宽 / 高
 * @returns 没记过或对不上为 true；差在浮点误差内为 false，免得白白触发画布保存
 */
export function shouldRecordAspect(recorded: number | undefined, measured: number): boolean {
  if (recorded === undefined) return true;
  return Math.abs(recorded - measured) / measured > ASPECT_EPSILON;
}
