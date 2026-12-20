/** 图像平面上的归一化灯光，强度和柔度均为 0 到 1。 */
export type ImageLight = {
  x: number;
  y: number;
  intensity: number;
  softness: number;
  color: string;
};
export type LightingPanel = {
  presets: { label: string; lights: ImageLight[] }[];
  colors: string[];
};

const isUnit = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;

/** 拒绝异常灯光参数和任意绘制指令。 */
export function readLighting(value: unknown): ImageLight[] {
  if (!Array.isArray(value) || value.length > 4) throw new Error("Invalid lighting");
  return value.map((candidate: unknown) => {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate))
      throw new Error("Invalid light");
    const fields = candidate as Record<string, unknown>;
    const { x, y, intensity, softness, color } = fields;
    if (
      Object.keys(fields).some(
        (key) => !["x", "y", "intensity", "softness", "color"].includes(key),
      ) ||
      !isUnit(x) ||
      !isUnit(y) ||
      !isUnit(intensity) ||
      !isUnit(softness) ||
      typeof color !== "string" ||
      !/^#[0-9a-f]{6}$/i.test(color)
    )
      throw new Error("Invalid light");
    return { x, y, intensity, softness, color };
  });
}

/** 同一套灯光参数用于预览与最终图像导出。 */
export function lightingPasses(lights: ImageLight[], width: number, height: number) {
  const active = lights.filter((light) => light.intensity > 0);
  const strength = Math.max(0, ...active.map((light) => light.intensity));
  return {
    shadow: strength * 0.32,
    lights: active.map((light) => ({
      x: light.x * width,
      y: light.y * height,
      radius: Math.hypot(width, height) * (0.24 + 0.6 * light.softness),
      color: light.color,
      alpha: light.intensity * 0.58,
      softness: light.softness,
    })),
  };
}

/** 保留图像原有透明度，用可叠加的柔光渐变模拟局部补光。 */
export function paintLighting(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  lights: ImageLight[],
) {
  const plan = lightingPasses(lights, width, height);
  ctx.save();
  ctx.resetTransform();
  ctx.globalCompositeOperation = "source-atop";
  ctx.fillStyle = `rgba(0,0,0,${plan.shadow})`;
  ctx.fillRect(0, 0, width, height);
  for (const light of plan.lights) {
    const gradient = ctx.createRadialGradient(light.x, light.y, 0, light.x, light.y, light.radius);
    const alpha = (value: number) =>
      Math.round(value * 255)
        .toString(16)
        .padStart(2, "0");
    gradient.addColorStop(0, light.color + alpha(light.alpha));
    gradient.addColorStop(
      0.35 + 0.3 * (1 - light.softness),
      light.color + alpha(light.alpha * (0.4 + 0.25 * (1 - light.softness))),
    );
    gradient.addColorStop(1, light.color + "00");
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, width, height);
  }
  ctx.restore();
}
