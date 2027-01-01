import { expect, test } from "bun:test";
import plugin from "./index.mjs";
import { readFileSync } from "node:fs";

test("署名与候选版本匹配，主页保留末尾斜杠", () => {
  expect(plugin.author).toStrictEqual({
    name: "quchenchen",
    url: "https://github.com/quchenchen/",
  });
  expect(plugin.version).toBe("0.0.2");
});

test("只声明独立文本读写，拒绝非文本和空白稿", () => {
  expect(plugin).toMatchObject({
    pluginId: "offline.shot-srt",
    hostRange: "=0.8.5",
  });
  expect(plugin.actions.map((a) => a.actionId)).toEqual(["convert"]);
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
async function convert(text) {
  const source = Object.freeze({ kind: "script", label: "不应回显的节点名", text });
  const result = plugin.actions[0].run({ source, values: {} });
  expect(Object.keys(result).sort()).toEqual(["op", "text"]);
  expect(result.op).toBe("script.create");
  expect(result.text).not.toContain(source.label);
  return result.text;
}

const read = (name) => readFileSync(new URL("./fixtures/" + name, import.meta.url), "utf8");
async function invalid(text, ...reasons) {
  const problem = await convert(text).then(
    () => null,
    (err) => err.message,
  );
  expect(typeof problem).toBe("string");
  for (const reason of reasons) expect(problem).toContain(reason);
  expect(problem).not.toContain("不应回显");
  expect(problem).not.toContain("林川");
}
const first =
  "镜头 1｜4.5秒\n[0.250-1.750] 林川：听，是灯塔的钟。\n[1.750-3.000] 阿梨：钟已经停了。";

test("前镜静音、紧接、双行、短句、完整 SRT 与人工期望稿一致", async () => {
  expect(await convert(read("example.txt"))).toBe(read("expected.srt"));
});
test("受损的联合样例整体拒绝，4 项原因带实际源行号", async () => {
  await invalid(
    read("invalid-cue.txt"),
    "第 6 行",
    "说话人",
    "第 7 行",
    "越界",
    "重叠",
    "第 8 行",
    "时码",
  );
});
test("联合样例有效部分原样兼容，按镜长 4.5 秒偏移而非最后发言的 3 秒", async () => {
  const out = await convert(first + "\n镜头 2 | 3 秒\n[ 0 - 1.1 ] 甲:时间：12:30");
  expect(out).toContain("00:00:00,250 --> 00:00:01,750");
  expect(out).toContain("00:00:01,750 --> 00:00:03,000");
  expect(out).toContain("3\n00:00:04,500 --> 00:00:05,600\n时间：12:30\n");
  expect(out).not.toContain("林川");
});
test("不足半秒保持原区间，1 毫秒不扩写", async () => {
  expect(await convert("镜头 1｜1秒\n[0.999-1] 甲：嘘")).toBe(
    "1\n00:00:00,999 --> 00:00:01,000\n嘘\n",
  );
});
test("首镜和中间连续静音，跨分钟与小时无浮点漂移", async () => {
  const blank = Array.from({ length: 100 }, (_, i) => "镜头 " + (i + 2) + "｜0.001秒\n无对白").join(
    "\n",
  );
  const out = await convert(
    "镜头 1｜3599.899秒\n无对白\n" +
      blank +
      "\n镜头 102｜0.101秒\n[0-0.001] 甲：灯\n[0.001-0.101] 甲：亮",
  );
  expect(out).toBe(
    "1\n00:59:59,999 --> 01:00:00,000\n灯\n\n2\n01:00:00,000 --> 01:00:00,100\n亮\n",
  );
});
test("明确无对白才允许空镜，全片无对白不给空字幕", async () => {
  await invalid("镜头 1｜3秒\n\n镜头 2｜1秒\n[0-1] 甲：好", "第 1 行", "无对白");
  await invalid("镜头 1｜1秒\n无对白", "没有可转换");
  for (const tail of ["无对白\n无对白", "无对白\n[0-1] 甲：好", "[0-1] 甲：好\n无对白"])
    await invalid("镜头 1｜1秒\n" + tail, "第 3 行", "无对白");
});
test("无时间证据、无镜头、已有字幕和只有标题都不可猜测", async () => {
  for (const raw of [
    "甲：不应回显",
    "[0-1] 甲：好",
    "WEBVTT\n\n00:00.000 --> 00:01.000\n好",
    "1\n00:00:00,000 --> 00:00:01,000\n好",
    "镜头 1｜3秒",
    "镜头 1｜3秒\n甲：好",
  ])
    await invalid(raw, "第 ");
});
test("超出镜长 1 毫秒、负数、零长、反转、乱序、重叠和小数超精度均拒绝", async () => {
  for (const [time, reason] of [
    ["0-1.001", "越界"],
    ["-0.001-0.2", "越界"],
    ["0-0", "结束"],
    ["1-0", "结束"],
    ["0.0001-1", "时码"],
  ])
    await invalid("镜头 1｜1秒\n[" + time + "] 甲：不应回显", "第 2 行", reason);
  await invalid(
    "镜头 1｜5秒\n[0-4] 甲：好\n[2-3] 乙：行\n[1-2] 丙：好",
    "第 3 行",
    "重叠",
    "第 4 行",
    "乱序",
  );
});
test("非法镜头标题和重复编号拒绝，编号跳跃不补时", async () => {
  for (const header of ["镜头 0｜1秒", "镜头 1｜0秒", "镜头 1｜1.0001秒", "镜头 1", "镜头 1｜未知"])
    await invalid(header + "\n[0-1] 甲：好", "第 1 行");
  await invalid(first + "\n镜头 1｜3秒\n无对白", "第 4 行", "重复");
  expect(await convert("镜头 7｜1秒\n无对白\n镜头 18｜1秒\n[0-1] 甲：好")).toContain(
    "00:00:01,000 --> 00:00:02,000",
  );
});
test("BOM、CRLF、独立 CR、空行、全半角分隔和中文以外的正文", async () => {
  const inText = "\uFEFF镜头 2 | 2秒\r\n[0-1] B: Hello 👋\r| OK\r\n\r\n[1-2] 林川：好";
  expect(await convert(inText)).toBe(
    "1\n00:00:00,000 --> 00:00:01,000\nHello 👋\nOK\n\n2\n00:00:01,000 --> 00:00:02,000\n好\n",
  );
});
test("多行必须显式续行，禁止未标时间、游离、空续行、跨镜或跨空行拼接", async () => {
  for (const extra of [
    "正文被悄悄并入",
    "甲：无时码",
    "\n｜隔空",
    "｜  ",
    "镜头 2｜1秒\n｜跨镜",
    "｜第二行\n｜第三行",
    "｜[0-1] 乙：错位",
  ])
    await invalid(first + "\n" + extra, "第 ");
  await invalid("镜头 1｜1秒\n｜游离", "第 2 行");
});
test("无说话人、无分隔符和空台词被拒，正文不可插入字幕控制行", async () => {
  for (const extra of [
    "：私密",
    "林川",
    "林川： ",
    "甲：00:00:00,001 --> 00:00:00,999",
    "甲：a\u0000b",
    "甲：a\u009fb",
    "甲：前\u2028后",
  ])
    await invalid("镜头 1｜2秒\n[0-1] " + extra, "第 2 行");
});
test("不静默截断，原稿和 SRT 都按 20000 个 Unicode 码点设限", async () => {
  const before = "镜头 1｜1秒\n[0-1] 甲：";
  const cost = [..."1\n00:00:00,000 --> 00:00:01,000\n\n"].length;
  expect([...(await convert(before + "🟢".repeat(20000 - cost)))].length).toBe(20000);
  await invalid(before + "字".repeat(20001 - cost), "字幕", "20000");
  await invalid(before + "字".repeat(20001), "原稿", "20000");
});
test("错误报告有上限且不泄露台词和标签", async () => {
  await invalid("镜头 1｜4秒\n" + "林川：不应回显\n".repeat(450), "仅列前");
});
test("输入是检查报告时拒绝生成，不把报告摘要当作时间证据", async () => {
  await invalid(
    "镜头对白检查 · 1 个镜头 · 0 个无对白镜头 · 1 条时间区间\n未发现格式或时间冲突。未核对实际配音或表演语速。",
    "第 1 行",
  );
});

test("两镜五段对白逐行匹配预期字幕", async () => {
  expect(await convert(read("joint.txt"))).toBe(read("joint.srt"));
});

test("跨镜重复台词各自保留，换稿再转换不会沿用上一次的时码和序号", async () => {
  const cue = "[0-0.5] 甲：等等";
  const single = "镜头 1｜1.25秒\n" + cue;
  const repeated = single + "\n镜头 2｜0.5秒\n" + cue;
  const expected = "1\n00:00:00,000 --> 00:00:00,500\n等等\n";
  expect(await convert(repeated)).toBe(expected + "\n2\n00:00:01,250 --> 00:00:01,750\n等等\n");
  expect(await convert(single)).toBe(expected);
});

test("输入缺失或文本类型不正确时仍给出可操作的提示", () => {
  const convertAction = plugin.actions[0];
  for (const source of [
    undefined,
    null,
    { kind: "script", text: 42 },
    { kind: "script", text: [] },
  ])
    expect(() => convertAction.run({ source, values: {} })).toThrow("请选择含时码的独立文本");
});
