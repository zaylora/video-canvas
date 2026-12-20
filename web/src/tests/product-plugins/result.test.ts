import { describe, expect, test } from "bun:test";

import { readPluginResult } from "@/product-plugins/result";

const crop = { x: 0.1, y: 0.2, width: 0.7, height: 0.6 };
const permissions = [
  "canvas.image.read",
  "canvas.asset.create",
  "canvas.node.create",
  "canvas.history.commit",
];

describe("plugin result", () => {
  test("accepts a bounded crop with an approved target", () => {
    expect(
      readPluginResult({ type: "create-node", crop, rotation: 90, label: "Crop" }, permissions),
    ).toMatchObject({
      type: "create-node",
      crop,
      rotation: 90,
      label: "Crop",
    });
  });

  test("rejects out-of-bounds geometry, writes without permission, and foreign references", () => {
    for (const [result, grants] of [
      [{ type: "preview", crop: { ...crop, x: 0.5 }, rotation: 0 }, permissions],
      [{ type: "replace-node", crop, rotation: 0 }, permissions],
      [{ type: "create-node", crop, rotation: 0, assetId: "other-user" }, permissions],
      [{ type: "create-node", crop, rotation: 0, linkFromSource: "other-node" }, permissions],
    ] as const) {
      expect(() => readPluginResult(result, grants)).toThrow();
    }
  });

  test("accepts a boolean source link choice on new nodes", () => {
    expect(
      readPluginResult(
        { type: "create-node", crop, rotation: 0, linkFromSource: false },
        permissions,
      ),
    ).toMatchObject({ type: "create-node", linkFromSource: false });
  });
});
