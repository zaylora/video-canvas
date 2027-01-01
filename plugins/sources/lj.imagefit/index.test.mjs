import assert from "node:assert/strict";
import test from "node:test";
import plugin from "./index.mjs";

const [crop] = plugin.actions;
const run = (values, kind = "image") => crop.run({ source: { kind, assetId: "private" }, values });

test("署名与候选版本匹配，主页保留末尾斜杠", () => {
  assert.deepEqual(plugin.author, { name: "quchenchen", url: "https://github.com/quchenchen/" });
  assert.equal(plugin.version, "1.0.4-preview.1");
  assert.equal(plugin.hostRange, "=0.8.5");
});

test("只通过图片工具栏请求裁剪", () => {
  assert.equal(plugin.pluginId, "lj.imagefit");
  assert.equal(plugin.actions.length, 1);
  assert.deepEqual(crop.nodeTypes, ["image"]);
  assert.deepEqual(crop.permissions, ["image.crop"]);
  assert.equal(crop.controls[0].initial, "自由");
});

test("六个画幅选项只返回比例，不返回原图信息", () => {
  const options = ["自由", "1:1", "4:3", "3:4", "16:9", "9:16"];
  assert.deepEqual(crop.controls[0].options, options);
  for (const ratio of options) {
    assert.deepEqual(run({ ratio }), {
      op: "image.crop",
      ratio: ratio === "自由" ? "free" : ratio,
    });
  }
});

test("拒绝其他节点、未知比例和额外坐标", () => {
  assert.throws(() => run({ ratio: "自由" }, "video"));
  for (const values of [
    {},
    { ratio: "" },
    { ratio: "2:1" },
    { ratio: "free" },
    { ratio: "自由", x: 10 },
    { ratio: "1:1", assetId: "other" },
  ])
    assert.throws(() => run(values));
});
