import { expect, test } from "bun:test";
import plugin from "./index.mjs";
import { readFileSync } from "node:fs";

test("署名与候选版本匹配，主页保留末尾斜杠", () => {
  expect(plugin.author).toStrictEqual({
    name: "quchenchen",
    url: "https://github.com/quchenchen/",
  });
  expect(plugin.version).toBe("0.0.3");
});

test("只声明独立文本读写，拒绝非文本和空白稿", () => {
  expect(plugin).toMatchObject({
    pluginId: "offline.cue-check",
    hostRange: "=0.8.5",
  });
  expect(plugin.actions.map((a) => a.actionId)).toEqual(["check"]);
  for (const action of plugin.actions) {
    expect(action.nodeTypes).toEqual(["script"]);
    expect(action.permissions.slice().sort()).toEqual(["script.create", "script.read"]);
    for (const kind of ["image", "video", "script"])
      expect(() =>
        action.run({
          source: { kind, label: "x", text: kind === "script" ? "  " : "test" },
          values: {},
        }),
      ).toThrow();
  }
});
async function inspect(text) {
  const source = Object.freeze({ kind: "script", label: "不应回显的节点名", text });
  const result = plugin.actions[0].run({ source, values: {} });
  expect(Object.keys(result).sort()).toEqual(["op", "text"]);
  expect(result.op).toBe("script.create");
  expect(result.text).not.toContain(source.label);
  return result.text;
}

const read = (name) => readFileSync(new URL("./fixtures/" + name, import.meta.url), "utf8");

test("静音镜头和显式续行属于同一份原稿，报告不泄漏内容", async () => {
  const out = await inspect(read("example.txt"));
  for (const part of ["3 个镜头", "1 个无对白镜头", "3 条时间区间", "未发现格式或时间冲突"])
    expect(out).toContain(part);
  for (const part of ["林川", "听见了吗", "钟已经停了"]) expect(out).not.toContain(part);
});
test("中文样本报告保留源行号，角色、正文、地址均不得回显", async () => {
  const text = read("invalid-cue.txt");
  const out = await inspect("\uFEFF" + text.replace(/\n/g, "\r\n"));
  for (const expected of [
    "第 6 行 · 缺少说话人",
    "第 7 行 · 超出镜头时长",
    "第 7 行 · 对白重叠",
    "第 8 行 · 不可核查",
  ])
    expect(out).toContain(expected);
  for (const v of ["林川", "阿梨", "钟", "对岸", "镜头 2", "1.750"]) expect(out).not.toContain(v);
  expect(out).not.toContain("第 3 行");
});
test("毫秒精度、前后相接、跨镜头从零开始", async () => {
  const out = await inspect(
    "镜头 1 | 1秒\n[0-0.3] 小青：先走。\n[0.300-1.000] 阿甲:等等。\n镜头 2｜1.125秒\n[0-1.125] 阿乙：好。",
  );
  expect(out).toContain("2 个镜头");
  expect(out).toContain("3 条时间区间");
  expect(out).toContain("未发现格式或时间冲突");
});
test("零时长、倒序、负起点、缺正文及错误格式分别提示", async () => {
  const out = await inspect(
    "镜头 1｜5秒\n[2-2] 说话人：甲\n[4-1] 说话人：乙\n[-1-0.2] 说话人：丙\n[1-3] 黄：\n[0.0001-1] 黄：丁",
  );
  for (const v of [
    "第 2 行 · 起止时间无效",
    "第 3 行 · 起止时间无效",
    "第 4 行 · 超出镜头时长",
    "第 5 行 · 缺少台词",
    "第 6 行 · 不可核查",
  ])
    expect(out).toContain(v);
});
test("乱序和嵌套区间不按相邻两行判断重叠", async () => {
  const out = await inspect("镜头 1｜6秒\n[0-5] 甲：一\n[3-4] 乙：二\n[1-2] 丙：三");
  expect(out).toContain("第 3 行 · 对白重叠");
  expect(out).toContain("第 4 行 · 对白重叠");
  expect(out).toContain("第 4 行 · 起始时间乱序");
});
test("没有有效时长、重复编号和空镜头均不推断", async () => {
  const out = await inspect(
    "镜头 1｜9秒\n镜头 2｜未知\n[0-10] 林川：保密\n镜头 1｜2秒\n[0-5] 甲：保密",
  );
  expect(out).toContain("第 1 行 · 不可核查");
  expect(out).toContain("第 2 行 · 不可核查");
  expect(out).toContain("第 3 行 · 不可核查");
  expect(out).toContain("第 4 行 · 镜头编号重复");
  expect(out).not.toContain("未发现");
  expect(out).not.toContain("超出镜头时长");
});
test("无时码原稿、仅有时码、SRT、WebVTT 都不能当成合格镜头稿", async () => {
  for (const text of ["甲：一", "[0-1] 甲：一", "镜头 1｜0秒\n[0-1] 甲：一"]) {
    const out = await inspect(text);
    expect(out).toContain("不可核查");
    expect(out).not.toContain("未发现");
  }
  for (const text of [
    "1\n00:00:00,000 --> 00:00:02,000\n私密",
    "WEBVTT\n\n00:00.100 --> 00:02.300\n私密",
  ]) {
    const out = await inspect(text);
    expect(out).toContain("字幕质检");
    expect(out).not.toContain("私密");
  }
});
test("缺少说话人或分隔符时不回显原句", async () => {
  const out = await inspect(
    "镜头 1｜3秒\n[0-1] 保密台词\n[1-2] ：https://example.invalid/a\n[2-3] 丙：甲：乙",
  );
  expect(out.match(/缺少说话人/g)).toHaveLength(2);
  expect(out).not.toContain("保密");
  expect(out).not.toContain("example.invalid");
});
test("异常行只展示前一百项，不突破原生文本长度", async () => {
  const out = await inspect("镜头 1｜6秒\n" + "格式异常\n".repeat(240));
  expect(out).toContain("仅列前 100 项");
  expect(out.split("\n").filter((s) => s.startsWith("第 "))).toHaveLength(100);
  expect([...out].length).toBeLessThan(20000);
});
test("全稿无对白、重复静音和漏填时码的诊断不同", async () => {
  expect(await inspect("镜头 1｜1秒\n无对白")).toContain("全部镜头已标记无对白");
  expect(await inspect("镜头 1｜1秒\n无对白\n无对白")).toContain("不能重复");
  expect(await inspect("镜头 1｜1秒")).toContain("未给出时码");
});
test("非法续行和超出目标字幕容量的文稿不被标为通过", async () => {
  const start = "镜头 1｜1秒\n[0-1] 甲：";
  for (const tail of ["好\n\n|续行", "好\n｜二\n|三", "好\n｜[0-1] 乙：好"]) {
    expect(await inspect(start + tail)).toContain("续行");
  }
  expect(await inspect(start + "字".repeat(19980))).toContain("字幕超过 20000");
  expect(await inspect(start + "字".repeat(20001))).toContain("原稿超过 20000");
});

test("镜内时间归零后仍可统计第二镜的三个相接区间", async () => {
  const out = await inspect(read("joint.txt"));
  expect(out).toContain("5 条时间区间");
  expect(out).toContain("未发现格式或时间冲突");
});
