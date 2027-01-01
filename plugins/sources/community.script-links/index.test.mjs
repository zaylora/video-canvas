import test from "node:test";
import assert from "node:assert/strict";
import plugin from "./index.mjs";

const [action] = plugin.actions;
const { run, ...declaration } = action;

test("署名与候选版本匹配，主页保留末尾斜杠", () => {
  assert.deepEqual(plugin.author, { name: "quchenchen", url: "https://github.com/quchenchen/" });
  assert.equal(plugin.version, "1.0.3-preview.1");
});

test("仅声明原稿关联的工作室入口与权限", () => {
  assert.equal(plugin.pluginId, "community.script-links");
  assert.equal(plugin.hostRange, "=0.8.5");
  assert.equal(plugin.surface, "drama.inspect");
  assert.equal(plugin.actions.length, 1);
  assert.deepEqual(declaration, {
    surface: "drama.inspect",
    actionId: "script-links",
    label: "原稿关联",
    icon: "book",
    nodeTypes: ["document", "segment"],
    permissions: ["studio.references", "studio.locate"],
    controls: [],
  });
});

const read = "studio.references";
function inspect(target, facts) {
  const rows = facts.map(([kind, status, count = 1, version], i) =>
    Object.freeze({
      kind,
      status,
      count,
      ref: String(i),
      ...(version === undefined ? {} : { version }),
    }),
  );
  return run(Object.freeze({ target, read, rows: Object.freeze(rows) }));
}

test("拒绝跨入口、错误的读取类别、重复临时引用和多余字段", () => {
  const row = { ref: "a", kind: "scene", status: "ready", count: 1 };
  const input = { target: "segment", read, rows: [row] };
  for (const patch of [
    { target: "assets" },
    { read: "studio.versions" },
    { projectId: "other" },
    { rows: [row, row] },
    { rows: null },
  ])
    assert.throws(() => run({ ...input, ...patch }), TypeError);
  for (const patch of [
    { ref: "" },
    { kind: "video" },
    { count: 0 },
    { count: 1.5 },
    { status: "" },
    { nodeId: "other" },
    { label: "hidden" },
    { text: "hidden" },
    { url: "hidden" },
    { version: -1 },
  ])
    assert.throws(() => run({ ...input, rows: [{ ...row, ...patch }] }), TypeError);
});

test("保留文档、角色、场景与未解析提示，排除音频和道具", () => {
  const rows = [
    ["document", "ready"],
    ["character", "ready"],
    ["audio", "ready"],
    ["scene", "empty"],
    ["prop", "ready"],
    ["unknown", "missing"],
  ];
  assert.deepEqual(inspect("document", rows), { op: "report", refs: ["0", "1", "3", "5"] });
  assert.deepEqual(inspect("document", [["document", "empty"]]), { op: "report", refs: ["0"] });
});

test("无结构化证据不猜测角色；未知、同类多条和重复计数保留各自引用", () => {
  assert.deepEqual(inspect("segment", []), { op: "report", refs: [] });
  assert.deepEqual(
    inspect("segment", [
      ["audio", "ready"],
      ["character", "ready", 2],
      ["unknown", "ambiguous"],
      ["character", "ready"],
    ]),
    { op: "report", refs: ["1", "2", "3"] },
  );
});

test("剧本入口必须以唯一原稿行开头，其他入口不接收原稿行", () => {
  assert.throws(() => inspect("document", []), TypeError);
  assert.throws(() => inspect("document", [["scene", "ready"]]), TypeError);
  assert.throws(
    () =>
      inspect("document", [
        ["scene", "ready"],
        ["document", "ready"],
      ]),
    TypeError,
  );
  assert.throws(
    () =>
      inspect("document", [
        ["document", "ready"],
        ["document", "empty"],
      ]),
    TypeError,
  );
  assert.throws(() => inspect("segment", [["document", "ready"]]), TypeError);
});
