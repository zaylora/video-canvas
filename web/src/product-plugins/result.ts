export type Crop = { x: number; y: number; width: number; height: number };
export const FULL_CROP: Crop = { x: 0, y: 0, width: 1, height: 1 };
export type ImageTransform = {
  crop: Crop;
  rotation: number;
  flipX?: boolean;
  flipY?: boolean;
  lighting?: ImageLight[];
};
/** 新图默认从当前源节点连线，插件可以省略这条线。 */
export type CreatePluginImage = ImageTransform & {
  type: "create-node";
  label?: string;
  linkFromSource?: boolean;
};
export type PluginResult =
  | (ImageTransform & { type: "preview" })
  | CreatePluginImage
  | (ImageTransform & { type: "replace-node"; label?: string })
  | { type: "update-node"; label: string };

const permissionsByType: Record<PluginResult["type"], string[]> = {
  preview: ["canvas.image.read"],
  "create-node": [
    "canvas.image.read",
    "canvas.asset.create",
    "canvas.node.create",
    "canvas.history.commit",
  ],
  "replace-node": [
    "canvas.image.read",
    "canvas.asset.create",
    "canvas.node.replace",
    "canvas.history.commit",
  ],
  "update-node": ["canvas.node.update", "canvas.history.commit"],
};

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid plugin result");
  return value as Record<string, unknown>;
}

function onlyKeys(value: Record<string, unknown>, keys: string[]) {
  if (Object.keys(value).some((key) => !keys.includes(key)))
    throw new Error("Unknown plugin field");
}

export function readCrop(value: unknown): Crop {
  const fields = record(value);
  onlyKeys(fields, ["x", "y", "width", "height"]);
  const { x, y, width, height } = fields;
  if (
    typeof x !== "number" ||
    typeof y !== "number" ||
    typeof width !== "number" ||
    typeof height !== "number" ||
    ![x, y, width, height].every(Number.isFinite) ||
    x < 0 ||
    y < 0 ||
    width <= 0 ||
    height <= 0 ||
    x + width > 1.000001 ||
    y + height > 1.000001
  ) {
    throw new Error("Invalid image selection");
  }
  return { x, y, width, height };
}

/** 插件输出只能表达当前图片的受控意图，不能传入节点 ID 或素材 ID。 */
export function readPluginResult(
  value: unknown,
  permissions: readonly string[],
): PluginResult | null {
  if (value === null || value === undefined) return null;
  const result = record(value);
  const { type, label, rotation, flipX, flipY, linkFromSource, lighting } = result;
  if (
    type !== "preview" &&
    type !== "create-node" &&
    type !== "replace-node" &&
    type !== "update-node"
  ) {
    throw new Error("Unsupported plugin result");
  }
  if (!permissionsByType[type].every((permission) => permissions.includes(permission))) {
    throw new Error("Plugin result exceeds approved permissions");
  }
  if (label !== undefined && (typeof label !== "string" || !label.trim() || label.length > 160)) {
    throw new Error("Invalid plugin label");
  }
  if (type === "update-node") {
    onlyKeys(result, ["type", "label"]);
    if (typeof label !== "string") throw new Error("Missing plugin label");
    return { type, label };
  }
  onlyKeys(result, [
    "type",
    "crop",
    "rotation",
    "flipX",
    "flipY",
    "lighting",
    ...(type === "preview" ? [] : ["label"]),
    ...(type === "create-node" ? ["linkFromSource"] : []),
  ]);
  if (
    typeof rotation !== "number" ||
    ![0, 90, 180, 270].includes(rotation) ||
    (flipX !== undefined && typeof flipX !== "boolean") ||
    (flipY !== undefined && typeof flipY !== "boolean") ||
    (linkFromSource !== undefined && typeof linkFromSource !== "boolean")
  ) {
    throw new Error("Invalid image transform");
  }
  const transform = {
    crop: readCrop(result.crop),
    rotation,
    flipX,
    flipY,
    ...(lighting === undefined ? {} : { lighting: readLighting(lighting) }),
  };
  if (type === "create-node") return { type, ...transform, label, linkFromSource };
  return type === "preview" ? { type, ...transform } : { type, ...transform, label };
}
import { readLighting, type ImageLight } from "./lighting";
