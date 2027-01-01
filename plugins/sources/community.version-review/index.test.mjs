import test from "node:test";
import assert from "node:assert/strict";
import plugin from "./index.mjs";

const [action] = plugin.actions;
const { run, ...declaration } = action;

test("署名与候选版本匹配，主页保留末尾斜杠", () => {
  assert.deepEqual(plugin.author, { name: "quchenchen", url: "https://github.com/quchenchen/" });
  assert.equal(plugin.version, "1.0.3-preview.1");
});

test("仅声明版本对比的工作室入口与权限", () => {
  assert.equal(plugin.pluginId, "community.version-review");
  assert.equal(plugin.hostRange, "=0.8.5");
  assert.equal(plugin.surface, "drama.inspect");
  assert.equal(plugin.actions.length, 1);
  assert.deepEqual(declaration, {
    surface: "drama.inspect",
    actionId: "version-review",
    label: "版本对比",
    icon: "history",
    nodeTypes: ["segment"],
    permissions: ["studio.versions", "studio.locate"],
    controls: [],
  });
});

const read = "studio.versions";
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
  const row = { ref: "a", kind: "video", status: "ready", count: 1 };
  const input = { target: "segment", read, rows: [row] };
  for (const patch of [
    { target: "assets" },
    { read: "studio.references" },
    { projectId: "other" },
    { rows: [row, row] },
    { rows: null },
  ])
    assert.throws(() => run({ ...input, ...patch }), TypeError);
  for (const patch of [
    { ref: "" },
    { kind: "scene" },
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

test("新任务仍在运行或已失败时，故事板和已采用视频优先，组内顺序不变", () => {
  const rows = [
    ["video", "running", 1, 3],
    ["board", "ready", 1, 2],
    ["video", "failed", 1, 2],
    ["video", "chosen", 1, 1],
    ["video", "succeeded", 1, 4],
  ];
  assert.deepEqual(inspect("segment", rows), { op: "report", refs: ["1", "3", "0", "2", "4"] });
});

test("没有采用记录、没有候选或没有版本时按现有证据返回", () => {
  assert.deepEqual(
    inspect("segment", [
      ["board", "ready", 1, 1],
      ["video", "failed", 1, 2],
    ]),
    { op: "report", refs: ["0", "1"] },
  );
  assert.deepEqual(inspect("segment", [["board", "empty"]]), { op: "report", refs: ["0"] });
  assert.deepEqual(
    inspect("segment", [
      ["video", "succeeded", 1, 4],
      ["video", "canceled", 1, 3],
    ]),
    { op: "report", refs: ["0", "1"] },
  );
  assert.deepEqual(inspect("segment", []), { op: "report", refs: [] });
});
