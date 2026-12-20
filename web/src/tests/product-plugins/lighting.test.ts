import { expect, test } from "bun:test";
import { FULL_CROP, readPluginResult } from "@/product-plugins/result";
import { lightingPasses } from "@/product-plugins/lighting";

const light = { x: 0.25, y: 0.7, intensity: 0.8, softness: 0.4, color: "#FFB060" };
const grants = ["canvas.image.read"];

test("灯光意图通过宿主验证，越界或不合法颜色被拒绝", () => {
  const result = { type: "preview", crop: FULL_CROP, rotation: 0, lighting: [light] };
  expect(readPluginResult(result, grants)).toMatchObject({ lighting: [light] });
  for (const invalid of [
    { ...light, x: 2 },
    { ...light, color: "url(bad)" },
    { ...light, softness: -1 },
  ]) {
    expect(() => readPluginResult({ ...result, lighting: [invalid] }, grants)).toThrow();
  }
  expect(() =>
    readPluginResult({ ...result, lighting: Array.from({ length: 5 }, () => light) }, grants),
  ).toThrow();
});

test("软光覆盖范围更广，关闭全部灯光不会改变原图", () => {
  const hard = lightingPasses([{ ...light, softness: 0 }], 400, 600);
  const soft = lightingPasses([{ ...light, softness: 1 }], 400, 600);
  expect(soft.lights[0].radius).toBeGreaterThan(hard.lights[0].radius);
  expect(hard.lights[0]).toMatchObject({ x: 100, y: 420, color: "#FFB060" });
  expect(lightingPasses([{ ...light, intensity: 0 }], 400, 600)).toEqual({ shadow: 0, lights: [] });
});
