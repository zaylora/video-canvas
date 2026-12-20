/** 自定义界面只能提交当前会话生成的图片或标题。 */
export type CustomImageResult =
  | { type: "create-node"; image: Blob; label?: string; linkFromSource?: boolean }
  | { type: "replace-node"; image: Blob; label?: string }
  | { type: "update-node"; label: string };

const IMAGE_EXTENSIONS = new Map([
  ["image/png", "png"],
  ["image/jpeg", "jpg"],
  ["image/webp", "webp"],
]);
const MAX_IMAGE_BYTES = 64 * 1024 * 1024;

/** 在宿主边界检查结构、权限和文件大小。 */
export function readCustomImageResult(
  value: unknown,
  permissions: readonly string[],
): CustomImageResult {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid plugin result");
  const fields = value as Record<string, unknown>;
  const { type, image, label, linkFromSource } = fields;
  if (type !== "create-node" && type !== "replace-node" && type !== "update-node")
    throw new Error("Invalid plugin result type");
  const operation =
    type === "create-node" ? "create" : type === "replace-node" ? "replace" : "update";
  const grants = ["canvas.history.commit", "canvas.node." + operation];
  if (type !== "update-node") grants.push("canvas.image.read", "canvas.asset.create");
  if (!grants.every((permission) => permissions.includes(permission)))
    throw new Error("Plugin result exceeds approved permissions");
  if (label !== undefined && (typeof label !== "string" || !label.trim() || label.length > 160))
    throw new Error("Invalid label");
  const allowed =
    type === "update-node"
      ? ["type", "label"]
      : ["type", "label", "image", ...(type === "create-node" ? ["linkFromSource"] : [])];
  if (Object.keys(fields).some((key) => !allowed.includes(key)))
    throw new Error("Unknown plugin field");
  if (type === "update-node") {
    if (typeof label !== "string") throw new Error("Missing label");
    return { type, label };
  }
  if (
    !(image instanceof Blob) ||
    image.size === 0 ||
    image.size > MAX_IMAGE_BYTES ||
    !IMAGE_EXTENSIONS.has(image.type)
  )
    throw new Error("Invalid image result");
  if (linkFromSource !== undefined && typeof linkFromSource !== "boolean")
    throw new Error("Invalid source link");
  return type === "create-node" ? { type, image, label, linkFromSource } : { type, image, label };
}

/** 解码插件返回的图片，尺寸采用实际文件内容。 */
export async function prepareCustomImage(image: Blob, signal: AbortSignal) {
  signal.throwIfAborted();
  const bitmap = await createImageBitmap(image);
  try {
    signal.throwIfAborted();
    if (bitmap.width <= 0 || bitmap.height <= 0 || Math.max(bitmap.width, bitmap.height) > 4096)
      throw new Error("Invalid image dimensions");
    const extension = IMAGE_EXTENSIONS.get(image.type);
    if (!extension) throw new Error("Invalid image format");
    return {
      file: new File([image], `plugin-image.${extension}`, { type: image.type }),
      aspect: bitmap.width / bitmap.height,
    };
  } finally {
    bitmap.close();
  }
}
