import { expect, test } from "bun:test";
import plugin from "./index.mjs";

test("署名与候选版本匹配，主页保留末尾斜杠", () => {
  expect(plugin.author).toStrictEqual({
    name: "quchenchen",
    url: "https://github.com/quchenchen/",
  });
  expect(plugin.version).toBe("1.1.1");
});

test("只声明独立文本读写，拒绝非文本和空白稿", () => {
  expect(plugin).toMatchObject({
    pluginId: "community.textkit",
    hostRange: "=0.8.5",
  });
  expect(plugin.actions.map((a) => a.actionId)).toEqual(["format", "card"]);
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

const [action, card] = plugin.actions;
const generate = (text, template = "交付单") =>
  action.run({ source: { kind: "script", label: "分镜 12", text }, values: { template } });
test("交付单、镜头说明和镜头衔接保持独立，镜头卡无需模板控件", () => {
  expect(action.controls.map((c) => [c.id, c.type, c.label])).toEqual([
    ["delivery", "template", "交付单"],
    ["shot", "template", "镜头说明"],
    ["continuity", "template", "镜头衔接"],
  ]);
  expect(card.controls).toEqual([]);
  expect(generate("站台", "镜头衔接").text).toStartWith("## 分镜 12 · 连戏记录\n\n站台");
});
test("编辑后的模板按原文展开，避免把原文当表达式", () => {
  const source = { kind: "script", label: "S1", text: "$& {{title}} @雨" };
  expect(action.run({ source, values: { pattern: "{{title}}\n{{ input }}\n{{input}}" } })).toEqual({
    op: "script.create",
    text: "S1\n$& {{title}} @雨\n$& {{title}} @雨",
  });
  expect(() => action.run({ source, values: { pattern: "{{unknown}}" } })).toThrow();
});
test("交付单保留全部原文、引用与时间码，输出不携带任意节点标识", () => {
  const text = "  @角色甲  00:03\n\n# 预备\n- 转身 🎬  ";
  const source = Object.freeze({ kind: "script", label: "A", text });
  const result = action.run({ source, values: { template: "交付单" } });
  expect(result).toEqual({
    op: "script.create",
    text:
      "# 交付单\n\n## 创作内容\n\n" +
      text +
      "\n\n## 交付检查\n\n- [ ] 核对角色与场景\n- [ ] 确认素材版本\n- [ ] 复核画幅与时长\n- [ ] 记录交付人和日期",
  });
  expect(source.text).toBe(text);
});
test("镜头说明与交付单独立，不推测人物和时长", () => {
  const result = generate("雨夜，主角回头。", "镜头说明");
  expect(result).toEqual({
    op: "script.create",
    text: "# 镜头说明\n\n## 画面内容\n\n雨夜，主角回头。\n\n## 拍摄要求\n\n- 景别与机位：\n- 运镜与时长：\n- 角色与场景：\n- 衔接要求：",
  });
});
test("空白、错误来源和非法模板均拒绝", () => {
  for (const text of [undefined, "", " \t\n"]) expect(() => generate(text)).toThrow();
  for (const template of ["", "unknown", "__proto__"])
    expect(() => generate("原稿", template)).toThrow();
  expect(() =>
    action.run({
      source: { kind: "video", label: "视频", text: "越界" },
      values: { template: "交付单" },
    }),
  ).toThrow();
});
test("按宿主的 Unicode 码点上限计算，超长不截断", () => {
  for (const template of ["交付单", "镜头说明"]) {
    const output = generate("甲", template);
    if ("then" in output || output.op !== "script.create")
      throw Error("expected a synchronous text action");
    const text = "🎬".repeat(20001 - [...output.text].length);
    expect(() => generate(text, template)).not.toThrow();
    expect(() => generate(text + "乙", template)).toThrow();
  }
});

test("自定义格式必须包含正文，不允许未知字段或超长结果", () => {
  const source = { kind: "script", label: "A", text: "雨".repeat(10001) };
  for (const pattern of ["{{title}}", "{{input}} {{unknown}}", "{{input}}{{input}}", false]) {
    expect(() => action.run({ source, values: { pattern } })).toThrow();
  }
});
const makeCard = (text) =>
  card.run({ source: Object.freeze({ kind: "script", label: "镜头 07", text }), values: {} });
test("镜头卡只派生一份新稿，原稿中的占位符保持字面含义", () => {
  expect(makeCard(" \n 站台 ｜ 抬头 | 缓慢前推 \r\n")).toEqual({
    op: "script.create",
    text: "镜头 07\n画面：站台\n动作：抬头\n运镜：缓慢前推",
  });
  expect(makeCard("{{title}}|$&|📷")).toEqual({
    op: "script.create",
    text: "镜头 07\n画面：{{title}}\n动作：$&\n运镜：📷",
  });
});
test("缺项、多项和多行只提示位置和格式", () => {
  for (const [text, reason] of [
    ["｜保密｜运镜", "画面"],
    ["保密｜ ｜运镜", "动作"],
    ["保密｜动作", "运镜"],
    ["保密｜动作｜", "运镜"],
    ["保密|动作|运镜|", "三项"],
    ["保密｜动作｜运镜｜多余", "三项"],
    ...["\r", "\n", "\r\n", "\u2028", "\u2029"].map((sep) => [
      "保密|动作|运镜" + sep + "下一镜",
      "一行",
    ]),
  ]) {
    expect(() => makeCard(text)).toThrow(reason);
    expect(() => makeCard(text)).not.toThrow("保密");
  }
});
test("标题、字段和换行计入两万码点，不截断表情", () => {
  const prefix = "镜头 07\n画面：站台\n动作：抬头\n运镜：";
  const camera = "📷".repeat(20000 - [...prefix].length);
  expect(makeCard("站台｜抬头｜" + camera).text).toBe(prefix + camera);
  expect(() => makeCard("站台｜抬头｜" + camera + "推")).toThrow("20000");
});
