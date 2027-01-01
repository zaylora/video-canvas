import assert from "node:assert/strict";
import test from "node:test";
import plugin from "./index.mjs";

const [extract] = plugin.actions;
const run = (values, kind = "image") =>
  extract.run({ source: { kind, src: "private", assetId: "private" }, values });

test("署名与候选版本匹配，主页保留末尾斜杠", () => {
  assert.deepEqual(plugin.author, { name: "quchenchen", url: "https://github.com/quchenchen/" });
  assert.equal(plugin.version, "1.0.4-preview.1");
  assert.equal(plugin.hostRange, "=0.8.5");
});

test("仅声明图片提词草稿，默认目标为构图", () => {
  assert.equal(plugin.pluginId, "lj.imageprompt");
  assert.equal(plugin.actions.length, 1);
  assert.deepEqual(extract.nodeTypes, ["image"]);
  assert.deepEqual(extract.permissions, ["generation.draft"]);
  assert.deepEqual(extract.controls[0].options, ["构图", "风格"]);
  assert.equal(extract.controls[0].initial, "构图");
});

test("只返回目标和模式，不传递图片或生成参数", () => {
  for (const [goal, value] of [
    ["构图", "composition"],
    ["风格", "style"],
  ])
    assert.deepEqual(run({ goal }), { op: "generation.draft", mode: "vision-text", goal: value });
});

test("拒绝错误节点和未声明的提词目标、模型、提交标记", () => {
  assert.throws(() => run({ goal: "构图" }, "video"));
  for (const values of [
    {},
    { goal: "" },
    { goal: "other" },
    { goal: "风格", submit: true },
    { goal: "构图", model: "custom" },
  ])
    assert.throws(() => run(values));
});
