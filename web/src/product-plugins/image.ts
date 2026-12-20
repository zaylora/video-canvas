import { loadSourceImage } from "@/utils/canvas/outpaint-compose";
import { paintLighting } from "./lighting";
import type { ImageTransform } from "./result";

/** 使用同一套取整和旋转规则计算占位节点与导出图片的尺寸。 */
export function pluginImageSize(image: { width: number; height: number }, intent: ImageTransform) {
  const sourceWidth = intent.crop.width * image.width;
  const sourceHeight = intent.crop.height * image.height;
  const scale = Math.min(1, 4096 / Math.max(sourceWidth, sourceHeight));
  const width = Math.max(1, Math.round(sourceWidth * scale));
  const height = Math.max(1, Math.round(sourceHeight * scale));
  const turned = intent.rotation % 180 !== 0;
  return {
    width,
    height,
    sourceWidth,
    sourceHeight,
    turned,
    aspect: turned ? height / width : width / height,
  };
}

export const PLUGIN_IMAGE_FILE_NAME = "plugin-image.png";

/** 在宿主内处理授权图片。插件只收到尺寸和选框，不接触素材地址。 */
export async function renderPluginImage(src: string, intent: ImageTransform, signal: AbortSignal) {
  const image = await loadSourceImage(src, (resource, options) =>
    fetch(resource, { ...options, signal }),
  );
  try {
    signal.throwIfAborted();
    const { crop, rotation, flipX, flipY } = intent;
    const { width, height, sourceWidth, sourceHeight, turned } = pluginImageSize(image, intent);
    const canvas = document.createElement("canvas");
    canvas.width = turned ? height : width;
    canvas.height = turned ? width : height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Image renderer unavailable");
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate((rotation * Math.PI) / 180);
    ctx.scale(flipX ? -1 : 1, flipY ? -1 : 1);
    ctx.drawImage(
      image,
      crop.x * image.width,
      crop.y * image.height,
      sourceWidth,
      sourceHeight,
      -width / 2,
      -height / 2,
      width,
      height,
    );
    if (intent.lighting) paintLighting(ctx, canvas.width, canvas.height, intent.lighting);
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (value) => (value ? resolve(value) : reject(new Error("Image encoding failed"))),
        "image/png",
      ),
    );
    signal.throwIfAborted();
    return new File([blob], PLUGIN_IMAGE_FILE_NAME, { type: "image/png" });
  } finally {
    image.close();
  }
}
