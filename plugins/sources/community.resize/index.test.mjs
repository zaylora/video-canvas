import assert from "node:assert/strict";
import test from "node:test";
import plugin from "./index.mjs";

const [resize] = plugin.actions;
const run = (values, kind = "image") => resize.run({ source: { kind, src: "private" }, values });

test("署名与候选版本匹配，主页保留末尾斜杠", () => {
  assert.deepEqual(plugin.author, { name: "quchenchen", url: "https://github.com/quchenchen/" });
  assert.equal(plugin.version, "1.0.4-preview.1");
  assert.equal(plugin.hostRange, "=0.8.5");
});

test("只申请图片缩放权限，默认使用 2048 和平滑插值", () => {
  assert.equal(plugin.pluginId, "community.resize");
  assert.equal(plugin.actions.length, 1);
  assert.deepEqual(resize.nodeTypes, ["image"]);
  assert.deepEqual(resize.permissions, ["image.resize"]);
  assert.deepEqual(
    resize.controls.map(({ id, initial }) => [id, initial]),
    [
      ["size", "2048"],
      ["method", "平滑插值"],
    ],
  );
});

test("六档长边和两种插值只返回本地重采样参数", () => {
  const [edges, methods] = resize.controls;
  assert.deepEqual(edges.options, ["1024", "1536", "2048", "3072", "4096", "5120"]);
  assert.deepEqual(methods.options, ["平滑插值", "像素保留"]);
  for (const size of edges.options)
    for (const method of methods.options) {
      assert.deepEqual(run({ size, method }), {
        op: "image.resize",
        longEdge: Number(size),
        method: method === "平滑插值" ? "smooth" : "pixel",
      });
    }
});

test("不能扩展到任意尺寸、外部算法或视频节点", () => {
  const valid = { size: "2048", method: "平滑插值" };
  assert.throws(() => run(valid, "video"));
  for (const patch of [
    { method: "AI" },
    { size: "-1" },
    { size: "4097" },
    { size: 2048 },
    { size: " 2048" },
    { url: "other" },
  ])
    assert.throws(() => run({ ...valid, ...patch }));
});
