import assert from "node:assert/strict";
import test from "node:test";
import plugin from "./index.mjs";

const actions = Object.fromEntries(plugin.actions.map((action) => [action.actionId, action]));
const invoke = (key, kind, values = {}, extra = {}) =>
  actions[key].run({ source: { kind, label: "镜头一", ...extra }, values });

test("署名与候选版本匹配，主页保留末尾斜杠", () => {
  assert.deepEqual(plugin.author, { name: "quchenchen", url: "https://github.com/quchenchen/" });
  assert.equal(plugin.version, "1.0.3-preview.1");
  assert.equal(plugin.hostRange, "=0.8.5");
});

test("组合应用分开声明权限，仅整理空行读取正文", () => {
  assert.equal(plugin.pluginId, "example.studio");
  assert.deepEqual(
    plugin.actions.map(({ actionId, nodeTypes, permissions }) => [
      actionId,
      nodeTypes,
      permissions,
    ]),
    [
      ["prefix", ["script", "image", "video"], ["node.rename"]],
      ["clean", ["script"], ["script.read", "script.create"]],
      ["split", ["image"], ["image.grid"]],
      ["frame", ["video"], ["video.frame"]],
    ],
  );
});

test("前缀只影响名称，清理正文保留换行并拒绝空白和超长文本", () => {
  for (const kind of ["script", "image", "video"])
    assert.deepEqual(invoke("prefix", kind, { episode: " EP02 " }), {
      op: "node.rename",
      label: "EP02 镜头一",
    });
  assert.deepEqual(invoke("clean", "script", {}, { text: " 甲\n\n\n乙 " }), {
    op: "script.create",
    text: "甲\n\n乙",
  });
  for (const text of [" ", "文".repeat(20001), undefined])
    assert.throws(() => invoke("clean", "script", {}, { text }));
  assert.throws(() => invoke("prefix", "script", { episode: "  " }));
});

test("宫格和取帧仅返回受支持的预设，不返回来源路径", () => {
  for (const [layout, rows, cols] of [
    ["2×3", 2, 3],
    ["3×2", 3, 2],
    ["3×3", 3, 3],
  ])
    assert.deepEqual(invoke("split", "image", { layout }), { op: "image.grid", rows, cols });
  for (const [position, value] of [
    ["首帧", "first"],
    ["尾帧", "last"],
    ["手动选帧", "custom"],
  ])
    assert.deepEqual(invoke("frame", "video", { position }, { src: "private" }), {
      op: "video.frame",
      position: value,
    });
});

test("拒绝错误目标、未声明的布局和附加操作", () => {
  for (const args of [
    ["prefix", "storyboard", { episode: "EP01" }],
    ["clean", "image", {}, { text: "甲" }],
    ["split", "video", { layout: "3×2" }],
    ["frame", "image", { position: "首帧" }],
    ["split", "image", { layout: "4×4" }],
    ["frame", "video", { position: "其他" }],
    ["frame", "video", { position: "首帧", time: 1 }],
    ["split", "image", { layout: "3×3", selected: [1] }],
  ])
    assert.throws(() => invoke(...args));
});

test("集号和正文按 Unicode 字符处理，支持 Windows 换行", () => {
  const label = "😀".repeat(35);
  assert.deepEqual(invoke("prefix", "script", { episode: "EP01" }, { label: label + "结束" }), {
    op: "node.rename",
    label: "EP01 " + label,
  });
  assert.throws(() => invoke("prefix", "script", { episode: "甲".repeat(257) }));
  assert.deepEqual(invoke("clean", "script", {}, { text: "甲\r\n\r\n\r\n乙" }), {
    op: "script.create",
    text: "甲\n\n乙",
  });
  const text = "😀".repeat(20000);
  assert.deepEqual(invoke("clean", "script", {}, { text }), { op: "script.create", text });
  assert.throws(() => invoke("clean", "script", { replace: true }, { text: "原文" }));
});
