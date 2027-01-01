import assert from "node:assert/strict";
import test from "node:test";
import plugin from "./index.mjs";

const [plan] = plugin.actions;

test("署名与候选版本匹配，主页保留末尾斜杠", () => {
  assert.deepEqual(plugin.author, { name: "quchenchen", url: "https://github.com/quchenchen/" });
  assert.equal(plugin.version, "1.0.4-preview.1");
  assert.equal(plugin.hostRange, "=0.8.5");
});

test("只在分镜表上声明失败批次预检，不能直接生成", () => {
  assert.equal(plugin.pluginId, "lj.batch");
  assert.equal(plugin.actions.length, 1);
  assert.deepEqual(plan.nodeTypes, ["storyboard"]);
  assert.deepEqual(plan.permissions, ["shots.scope", "batch.plan"]);
  assert.deepEqual(plan.controls, []);
});

test("不读取分镜内容，调用者无法通过表单扩大范围或直接重试", () => {
  const source = {
    kind: "storyboard",
    get shots() {
      throw new Error("不应读取镜头列表");
    },
  };
  for (const values of [
    {},
    { scope: "all" },
    { mode: "all", retry: true, submit: true },
    { ids: ["other"] },
  ])
    assert.deepEqual(plan.run({ source, values }), { op: "batch.plan", mode: "failed-only" });
});

test("其他节点不能发起批次预检", () => {
  for (const kind of ["script", "video", "image", "", undefined])
    assert.throws(() => plan.run({ source: { kind }, values: {} }));
});
