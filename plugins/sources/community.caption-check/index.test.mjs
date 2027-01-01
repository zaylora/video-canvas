import { expect, test } from "bun:test";
import plugin from "./index.mjs";

test("署名与候选版本匹配，主页保留末尾斜杠", () => {
  expect(plugin.author).toStrictEqual({
    name: "quchenchen",
    url: "https://github.com/quchenchen/",
  });
  expect(plugin.version).toBe("1.0.1");
});

test("只声明独立文本读写，拒绝非文本和空白稿", () => {
  expect(plugin).toMatchObject({
    pluginId: "community.caption-check",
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
function check(text, preset) {
  const source = Object.freeze({ kind: "script", label: "不应回显的节点名", text });
  const result = plugin.actions[0].run({ source, values: { preset } });
  expect(Object.keys(result).sort()).toEqual(["op", "text"]);
  expect(result.op).toBe("script.create");
  expect(result.text).not.toContain(source.label);
  return result.text;
}
test("三档预设默认选用通用", () => {
  expect(plugin.actions[0].controls).toEqual([
    {
      type: "select",
      id: "preset",
      label: "预设",
      initial: "通用",
      options: ["通用", "中文成人", "中文儿童"],
    },
  ]);
});
test("SRT 保留 BOM、CRLF 与多行对应的原行号，嵌套重叠不漏报，首尾相接允许", () => {
  const lines = [
    "1",
    "00:00:00,000 --> 00:00:07,000",
    "私密台词",
    "另起一行",
    "",
    "2",
    "00:00:01,000 --> 00:00:02,000",
    "乙",
    "",
    "3",
    "00:00:03,000 --> 00:00:04,000",
    "丙",
    "",
    "4",
    "00:00:07,000 --> 00:00:08,000",
    "丁",
  ];
  const report = check("\uFEFF" + lines.join("\r\n"));
  expect(report).toContain("SRT");
  expect(report).toMatch(/第 7 行.*重叠.*第 2 行/);
  expect(report).toMatch(/第 11 行.*重叠.*第 2 行/);
  expect(report).not.toContain("第 15 行");
  expect(report).not.toContain("私密台词");
  expect(report).toContain("共 2 项");
});

test("WebVTT 跳过备注与样式块，支持提示标识、时间设置、短时间码和行内标签", () => {
  const report = check(
    "WEBVTT 视频\nKind: captions\n\nNOTE 备注\n00:00.123 --> 00:02.200\n\nSTYLE\n::cue { color: red; }\n\nREGION\nid:box\n\n私密编号\n00:00.100 --> 00:01.100 align:start position:10%\n<v 私密说话人><b>😀 1234567890</b>\n<c.green>abc</c><00:00.260>&amp;\n\n00:00:01.100 --> 00:00:02.100\n<i>第二句</i>",
  );
  expect(report).toContain("WebVTT");
  expect(report).toContain("有效时间轴 2 条");
  expect(report).toContain("共 0 项");
  expect(report).not.toContain("私密");
});

test("时序检查按时间排序，标明乱序、反转、零时长、异常分钟和无正文", () => {
  const report = check(
    "1\n00:00:10,000 --> 00:00:12,000\n甲\n\n2\n00:00:01,000 --> 00:00:02,000\n乙\n\n3\n00:00:06,000 --> 00:00:05,000\n丙\n\n4\n00:00:02,000 --> 00:00:02,000\n丁\n\n5\n00:78:03,000 --> 00:79:05,000\n甲\n\n6\n00:00:15,000 --> 00:00:17,000",
  );
  expect(report).toMatch(/第 6 行.*乱序/);
  expect(report).not.toContain("重叠");
  expect(report).toMatch(/第 10 行.*起止反转/);
  expect(report).toMatch(/第 14 行.*零时长/);
  expect(report).toMatch(/第 18 行.*时间码/);
  expect(report).toMatch(/第 22 行.*正文为空/);
});

test("超长显示、行长与速度按可见非空白码点提示，等于阈值不告警", () => {
  const report = check(
    "WEBVTT\n\n00:00.000 --> 00:07.001\n短句\n<lang en>" +
      "😀 ".repeat(43) +
      "</lang>\n\n00:08.000 --> 00:09.000\n" +
      "😀 ".repeat(18) +
      "\n\n00:09.000 --> 00:10.000\n" +
      "甲".repeat(17),
  );
  expect(report).toMatch(/第 3 行.*显示过长/);
  expect(report).toMatch(/第 5 行.*单行过长.*43/);
  expect(report).toMatch(/第 7 行.*阅读过快.*18/);
  expect(report).toContain("共 3 项");
});

test("错误输入不给出通过结论，不复述原文，缺少分隔行也能回报后续时间轴", () => {
  const report = check("内部备注无需回显");
  expect(report).toContain("未发现有效时间轴");
  expect(report).not.toContain("内部备注");
  expect(report).toContain("第 1 行");
  const joined = check(
    "1\n00:00:00,000 --> 00:00:02,000\n第一条\n2\n00:00:01,000 --> 00:00:03,000\n第二条",
  );
  expect(joined).toContain("缺少空行");
  expect(joined).toMatch(/第 5 行.*重叠/);
});

test("超多问题保留总数与省略提示，输出长度严格小于画布正文限制", () => {
  const report = check(Array(160).fill("00:00:03,000 --> 00:00:01,000\n密文").join("\n\n"));
  expect(report).toContain("共 160 项");
  expect(report).toContain("省略 60 项");
  expect([...report].length).toBeLessThan(20000);
  expect(report).not.toContain("密文");
});
test("预设为复核建议，中文成人与儿童限速不同，不接受未声明值", () => {
  const body =
    "WEBVTT\n\n00:00.000 --> 00:01.000\n12345678\n\n00:01.000 --> 00:04.000\n12345678901234567";
  expect(check(body)).toContain("共 0 项");
  const adult = check(body, "中文成人");
  expect(adult).toContain("共 1 项");
  expect(adult).toContain("单行过长");
  const child = check(body, "中文儿童");
  expect(child).toContain("共 2 项");
  expect(child).toContain("阅读过快");
  expect(child).toContain("建议");
  expect(() => check(body, "伪造")).toThrow();
});
test("WebVTT 重叠仅提示复核，嵌套提示使用原行号", () => {
  const report = check("WEBVTT\n\n00:00.000 --> 00:03.000\n甲\n\n00:01.000 --> 00:02.000\n乙");
  expect(report).toContain("错误 0 项");
  expect(report).toMatch(/第 6 行.*复核.*重叠.*第 3 行/);
});
