/** 个人画布独立文本。仅计算行号、时长和输出长度，不生成或回显字幕。 */
const limit = 20000;
const points = (text) => [...text].length;
const safe = (text) =>
  text.length > 0 && !/-->|[\p{Cc}\p{Zl}\p{Zp}]/u.test(text.replaceAll("\t", " "));
const clockSize = (ms) => 10 + Math.max(2, String(Math.floor(ms / 3600000)).length);
function millis(token) {
  const [integer, fraction = ""] = token.replace(/^-/, "").split(".");
  const value = Number(integer) * 1000 + Number(fraction.padEnd(3, "0"));
  return token.startsWith("-") ? -value : value;
}

function report(text) {
  if (points(text) > limit) return "不可核查，原稿超过 20000 个字符，请先分段。";
  const rows = text.replace(/^\uFEFF/, "").split(/\r\n?|\n/);
  const first = rows.findIndex((line) => line.trim());
  if (
    /^WEBVTT(?:\s|$)/i.test(rows[first]?.trim()) ||
    rows.some((line) => /^\s*(?:\d{2,}:)?\d\d:\d\d[,.]\d{3}\s*-->/.test(line))
  ) {
    return "第 " + (first + 1) + " 行 · 不可核查，请使用字幕质检处理 SRT 或 WebVTT。";
  }
  const notes = [];
  const add = (line, reason) => notes.push({ line, reason });
  const seen = new Set();
  let shot;
  let silent = 0;
  let cues = 0;
  let offset = 0;
  let length = 0;
  let canContinue = false;
  function finish() {
    if (!shot) return;
    if (!shot.rows) add(shot.line, "不可核查，未给出时码。静音镜请单独标记「无对白」");
    if (shot.silent && shot.rows === 1) silent++;
    let until = -Infinity;
    for (const cue of shot.times.sort((a, b) => a.start - b.start || a.line - b.line)) {
      if (cue.start < until) add(cue.line, "对白重叠，请复核是否为同时说话");
      until = Math.max(until, cue.end);
    }
    offset += shot.duration;
    shot = undefined;
  }
  for (let index = 0; index < rows.length; index++) {
    const line = index + 1;
    const value = rows[index].trim();
    const followsCue = canContinue;
    canContinue = false;
    if (!value) continue;
    if (value.startsWith("镜头")) {
      finish();
      const header = /^镜头\s*([1-9]\d{0,8})\s*[|｜]\s*(\d{1,6}(?:\.\d{1,3})?)\s*秒$/.exec(value);
      if (!header || millis(header[2]) <= 0) {
        add(line, "不可核查，请填写有效镜头编号及正数秒长");
      } else if (seen.has(header[1])) {
        add(line, "镜头编号重复，本镜头不可核查");
      } else {
        seen.add(header[1]);
        shot = { line, duration: millis(header[2]), rows: 0, silent: false, until: 0, times: [] };
      }
      continue;
    }
    if (!shot) {
      add(line, "不可核查，缺少有效镜头标题");
      continue;
    }
    shot.rows++;
    if (value === "无对白" || shot.silent) {
      if (shot.rows !== 1) add(line, "「无对白」须独占本镜头，不能重复或与对白混用");
      shot.silent = true;
      continue;
    }
    if (/^[|｜]/u.test(value)) {
      const extra = value.slice(1).trim();
      if (!followsCue || !safe(extra) || /^\[\s*-?\d/u.test(extra)) {
        add(line, "续行须紧跟有效对白，仅限一行且不能含新时码或控制符");
      } else {
        length += 1 + points(extra);
      }
      continue;
    }
    const cue = /^\[\s*(-?\d{1,6}(?:\.\d{1,3})?)\s*-\s*(-?\d{1,6}(?:\.\d{1,3})?)\s*\]\s*(.*)$/.exec(
      value,
    );
    if (!cue) {
      add(line, "不可核查，缺少逐句起止秒数或格式不符");
      continue;
    }
    const before = notes.length;
    const pair = cue[3].search(/[:：]/);
    const body = cue[3].slice(pair + 1).trim();
    if (pair < 0 || !cue[3].slice(0, pair).trim()) add(line, "缺少说话人或冒号");
    if (!body) add(line, "缺少台词");
    else if (!safe(body)) add(line, "台词包含字幕控制符");
    const start = millis(cue[1]);
    const end = millis(cue[2]);
    if (start < 0 || end > shot.duration) add(line, "超出镜头时长");
    if (start < shot.previous) add(line, "起始时间乱序");
    shot.previous = start;
    if (end <= start) {
      add(line, "起止时间无效，结束时间须晚于开始时间");
      continue;
    }
    canContinue = before === notes.length && start >= shot.until;
    shot.until = Math.max(shot.until, end);
    shot.times.push({ line, start, end });
    cues++;
    /** 编号、两个时码、箭头和换行按 SRT 的实际字符数计算，兼容三位及以上小时。 */
    length +=
      String(cues).length +
      clockSize(offset + start) +
      clockSize(offset + end) +
      5 +
      3 +
      (cues > 1 ? 1 : 0) +
      points(body);
  }
  finish();
  const summary =
    "镜头对白检查 · " +
    seen.size +
    " 个镜头 · " +
    silent +
    " 个无对白镜头 · " +
    cues +
    " 条时间区间";
  if (!notes.length) {
    if (!cues) return summary + "\n全部镜头已标记无对白，没有可转换的台词。";
    if (length > limit) return summary + "\n字幕超过 20000 个字符，请分段转换并核对偏移。";
    return summary + "\n未发现格式或时间冲突。未核对实际配音或表演语速。";
  }
  notes.sort((a, b) => a.line - b.line);
  return [
    summary + " · " + notes.length + " 项提示" + (notes.length > 100 ? "（仅列前 100 项）" : ""),
    ...notes.slice(0, 100).map(({ line, reason }) => "第 " + line + " 行 · " + reason),
  ].join("\n");
}

export default {
  pluginId: "offline.cue-check",
  icon: "scan",
  title: "镜头对白检查",
  version: "0.0.3",
  author: { name: "quchenchen", url: "https://github.com/quchenchen/" },
  hostRange: "=0.8.5",
  actions: [
    {
      actionId: "check",
      label: "查对白时长",
      icon: "scan",
      nodeTypes: ["script"],
      permissions: ["script.read", "script.create"],
      controls: [],
      run({ source }) {
        if (source.kind !== "script" || !source.text?.trim()) throw new Error("请选择非空独立文本");
        return { op: "script.create", text: report(source.text) };
      },
    },
  ],
};
