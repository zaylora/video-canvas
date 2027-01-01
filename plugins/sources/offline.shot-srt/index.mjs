const header = /^镜头\s*([1-9]\d{0,8})\s*[｜|]\s*(\d{1,6}(?:\.\d{1,3})?)\s*秒$/u;
const timed = /^\[\s*(-?\d{1,6}(?:\.\d{1,3})?)\s*-\s*(-?\d{1,6}(?:\.\d{1,3})?)\s*\]\s*(.*)$/u;
const maxText = 20000;
const maxProblems = 20;

// 逐位补足毫秒，避免秒数浮点累加。正则限制整数位，连同原稿上限保证总值为安全整数。
function toMs(value) {
  const negative = value.startsWith("-");
  const [seconds, suffix = ""] = value.slice(negative ? 1 : 0).split(".");
  const magnitude = Number(seconds) * 1000 + Number(suffix.padEnd(3, "0"));
  return negative ? -magnitude : magnitude;
}

function stamp(ms) {
  const field = (unit, range) => String(Math.floor(ms / unit) % range).padStart(2, "0");
  const hour = String(Math.floor(ms / 3600000)).padStart(2, "0");
  return (
    hour + ":" + field(60000, 60) + ":" + field(1000, 60) + "," + String(ms % 1000).padStart(3, "0")
  );
}

function safeLine(text) {
  return Boolean(text) && !/-->|[\p{Cc}\p{Zl}\p{Zp}]/u.test(text.replaceAll("\t", " "));
}

// 所有失败均抛出无正文的诊断，原稿验证完成前不构造写入意图。
function convert(text) {
  if ([...text].length > maxText) throw new Error("原稿超过 20000 个字符，请先分段");
  const input = text.replace(/^\uFEFF/u, "").split(/\r\n?|\n/u);
  const seen = new Set();
  const entries = [];
  const notes = [];
  let errors = 0;
  let shot;
  let offset = 0;
  let continuation;
  const issue = (line, message) => {
    errors++;
    if (notes.length < maxProblems) notes.push("第 " + line + " 行 · " + message);
  };
  function finish() {
    if (!shot) return;
    if (!shot.hasRows) issue(shot.line, "未给出时码，静音镜请单独标记「无对白」");
    offset += shot.length;
    shot = undefined;
  }
  for (const [i, raw] of input.entries()) {
    const line = i + 1;
    const row = raw.trim();
    const preceding = continuation;
    continuation = undefined;
    if (!row) continue;
    if (row.startsWith("镜头")) {
      finish();
      const match = header.exec(row);
      if (!match || toMs(match[2]) <= 0) {
        issue(line, "镜头编号或秒数无效，时长须为正数且最多三位小数");
        continue;
      }
      if (seen.has(match[1])) issue(line, "镜头编号重复");
      seen.add(match[1]);
      shot = {
        line,
        length: toMs(match[2]),
        hasRows: false,
        silent: false,
        previous: -1,
        until: 0,
      };
      continue;
    }
    if (!shot) {
      issue(line, "缺少有效镜头标题");
      continue;
    }
    if (row === "无对白" || shot.silent) {
      if (shot.hasRows) issue(line, "「无对白」只允许单独出现一次，不能与对白混用");
      shot.hasRows = true;
      shot.silent = true;
      continue;
    }
    shot.hasRows = true;
    if (/^[|｜]/u.test(row)) {
      const second = row.slice(1).trim();
      if (!preceding || !safeLine(second) || /^\[\s*-?\d/u.test(second)) {
        issue(line, "续行须紧跟对白，最多两行且不得另起时码");
      } else {
        preceding.body += "\n" + second;
      }
      continue;
    }
    const parts = timed.exec(row);
    if (!parts) {
      issue(line, "缺少逐句时码或精度不符，最多三位小数");
      continue;
    }
    const start = toMs(parts[1]);
    const end = toMs(parts[2]);
    const split = parts[3].search(/[:：]/u);
    const body = parts[3].slice(split + 1).trim();
    const before = errors;
    if (split < 1 || !parts[3].slice(0, split).trim()) issue(line, "缺少说话人或分隔冒号");
    if (!safeLine(body)) issue(line, "台词为空或包含字幕控制符");
    if (start < 0 || end > shot.length) issue(line, "时码越界，须在镜头时长内");
    if (end <= start) issue(line, "结束时间须晚于开始时间");
    if (start < shot.previous) issue(line, "时码乱序");
    if (start >= 0 && start < shot.until && end > start && start >= shot.previous)
      issue(line, "对白重叠，请先核对同时说话的时间安排");
    shot.previous = start;
    if (end > start) shot.until = Math.max(shot.until, end);
    if (errors === before) {
      continuation = { start: offset + start, end: offset + end, body };
      entries.push(continuation);
    }
  }
  finish();
  if (errors) {
    if (errors > maxProblems) notes.push("共 " + errors + " 项，仅列前 " + maxProblems + " 项");
    throw new Error(notes.join("\n"));
  }
  if (!entries.length) throw new Error("没有可转换的对白，无法生成字幕");
  const output =
    entries
      .map(({ start, end, body }, index) =>
        [String(index + 1), stamp(start) + " --> " + stamp(end), body].join("\n"),
      )
      .join("\n\n") + "\n";
  if ([...output].length > maxText) throw new Error("字幕超过 20000 个字符，请分段转换并核对偏移");
  return output;
}

export default {
  pluginId: "offline.shot-srt",
  icon: "film",
  title: "镜头转字幕",
  version: "0.0.2",
  author: { name: "quchenchen", url: "https://github.com/quchenchen/" },
  hostRange: "=0.8.5",
  actions: [
    {
      actionId: "convert",
      label: "转字幕",
      icon: "film",
      nodeTypes: ["script"],
      permissions: ["script.read", "script.create"],
      controls: [],
      run({ source }) {
        if (source?.kind !== "script" || typeof source.text !== "string" || !source.text.trim())
          throw new Error("请选择含时码的独立文本");
        return { op: "script.create", text: convert(source.text) };
      },
    },
  ],
};
