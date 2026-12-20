import { expect, test } from "bun:test";
import { previewLayout } from "@/product-plugins/preview";
import { FULL_CROP } from "@/product-plugins/result";

test("选框高于选中图片，缩放后手柄仍保持屏幕尺寸", () => {
  const layout = previewLayout({ crop: FULL_CROP, rotation: 0 }, 300, 400, 0.5);
  expect(layout.zIndex).toBeGreaterThan(1000);
  expect(layout.handle * 0.5).toBe(14);
});

test("旋转后拖动选框仍按新选区等比显示，并保留翻转方向", () => {
  const draft = { crop: { x: 0.25, y: 0, width: 0.5, height: 1 }, rotation: 90, flipX: true };
  const layout = previewLayout(draft, 400, 300, 1);
  expect(layout.scale).toBeCloseTo(2 / 3);
  expect(layout.transform).toContain("rotate(90deg)");
  expect(layout.transform).toContain("scale(-1, 1)");
  expect(previewLayout({ ...draft, crop: FULL_CROP }, 400, 300, 1).scale).toBe(0.75);
});
