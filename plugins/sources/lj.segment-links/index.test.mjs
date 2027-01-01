import test from "node:test";
import assert from "node:assert/strict";
import plugin from "./index.mjs";

const [action] = plugin.actions;
const { run, ...declaration } = action;

test("署名与候选版本匹配，主页保留末尾斜杠", () => {
  assert.deepEqual(plugin.author, { name: "quchenchen", url: "https://github.com/quchenchen/" });
  assert.equal(plugin.version, "1.0.3-preview.1");
});

test("仅声明查看本段关联的工作室入口与权限", () => {
  assert.equal(plugin.pluginId, "lj.segment-links");
  assert.equal(plugin.hostRange, "=0.8.5");
  assert.equal(plugin.surface, "drama.segment");
  assert.equal(plugin.actions.length, 1);
  assert.deepEqual(declaration, {
    surface: "drama.segment",
    actionId: "relations",
    label: "查看本段关联",
    icon: "layers",
    nodeTypes: ["segment"],
    permissions: ["segment.relations", "segment.locate"],
    controls: [],
  });
});

const ref = "398d3daa-94fb-4b29-a799-51f0b86fa49f";
test("六类有效点击都只返回本轮临时引用", () => {
  for (const kind of ["board", "video", "character", "scene", "prop", "audio"]) {
    assert.deepEqual(run(Object.freeze({ kind, ref })), { op: "locate", ref });
  }
});

test("拒绝有效点击外的额外信息、未知对象和非临时引用", () => {
  for (const input of [
    null,
    {},
    { kind: "unknown", ref },
    { kind: "document", ref },
    { kind: "board", ref: "node_22" },
    { kind: "scene", ref, nodeId: "other" },
    { kind: "prop", ref, url: "hidden" },
    { kind: "audio", ref, userId: 1 },
    { kind: "video", ref: ref.replace("-4b29", "-1b29") },
    { kind: "video", ref: ref.replace("-a799", "-0799") },
    { kind: "board", ref: 42 },
  ])
    assert.throws(() => run(input), TypeError);
});
