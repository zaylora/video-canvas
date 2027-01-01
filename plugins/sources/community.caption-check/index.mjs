export default {
  pluginId: "community.caption-check",
  icon: "scan",
  title: "字幕质检",
  version: "1.0.1",
  author: { name: "quchenchen", url: "https://github.com/quchenchen/" },
  hostRange: "=0.8.5",
  actions: [
    {
      actionId: "check",
      icon: "scan",
      label: "查字幕",
      nodeTypes: ["script"],
      permissions: ["script.read", "script.create"],
      controls: [
        {
          type: "select",
          id: "preset",
          label: "预设",
          initial: "通用",
          options: ["通用", "中文成人", "中文儿童"],
        },
      ],
      run({ source, values }) {
        if (source.kind !== "script" || !source.text?.trim())
          throw new Error("请选择含 SRT 或 WebVTT 字幕的文本节点");
        const preset = values.preset ?? "通用";
        if (!["通用", "中文成人", "中文儿童"].includes(preset)) throw new Error("未知字幕预设");
        const lineLimit = preset === "通用" ? 42 : 16;
        const speedLimit = preset === "通用" ? 17 : preset === "中文成人" ? 9 : 7;
        const lines = source.text
          .replace(/^\uFEFF/, "")
          .split(/\r\n?|\n/)
          .map((line) => line.trim());
        const first = lines.findIndex(Boolean);
        const vtt = /^WEBVTT(?:[ \t]|$)/.test(lines[first]);
        const cues = [];
        const issues = [];
        let errors = 0;
        function note(line, message, error = false) {
          if (error) errors++;
          issues.push({ line, message: error ? "错误 · " + message : "建议复核 · " + message });
        }
        // 统一用整数毫秒比较，相接的两条字幕不算重叠。
        function time(value) {
          const parts = /^(?:(\d{2,}):)?([0-5]\d):([0-5]\d)([.,])(\d{3})$/.exec(value);
          if (!parts || (vtt ? parts[4] !== "." : !parts[1] || parts[4] !== ",")) return null;
          const ms =
            ((Number(parts[1] ?? 0) * 60 + Number(parts[2])) * 60 + Number(parts[3])) * 1000 +
            Number(parts[5]);
          return Number.isSafeInteger(ms) ? ms : null;
        }
        // 只统计显示文字，报告不会回显原文、说话人或提示标识。
        function lengthOf(line) {
          const plain = line
            .replace(
              /<\/?(?:b|i|u|ruby|rt|font|v|lang|c)(?:[. \t][^<>]*)?>|<(?:\d{2,}:)?\d\d:\d\d\.\d{3}>/gi,
              "",
            )
            .replace(/\s|&(?:nbsp|lrm|rlm);/gi, "")
            .replace(/&(?:amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);/gi, ".");
          return [...plain].length;
        }
        function inspect(index, until) {
          const line = index + 1;
          const match = /^(\S+)\s+-->\s+(\S+)(?:\s+(.+))?$/.exec(lines[index]);
          const start = match && time(match[1]);
          const end = match && time(match[2]);
          if (
            start === null ||
            end === null ||
            (!vtt && match?.[3] && !/^X1:\d+\s+X2:\d+\s+Y1:\d+\s+Y2:\d+$/.test(match[3]))
          ) {
            note(line, "时间码格式异常", true);
            return;
          }
          if (end <= start) {
            note(line, end < start ? "起止反转" : "零时长", true);
            return;
          }
          const previous = cues.at(-1);
          if (previous && previous.start > start) note(line, "开始时间乱序，请检查上一条时间轴");
          cues.push({ start, end, line });
          const duration = end - start;
          if (duration > 7000) note(line, "显示过长，持续 " + duration + " 毫秒");
          let total = 0;
          for (let i = index + 1; i < until; i++) {
            const count = lengthOf(lines[i]);
            if (count > lineLimit) note(i + 1, "单行过长，共 " + count + " 字");
            total += count;
          }
          if (!total) note(line, "正文为空", true);
          if (total * 1000 > duration * speedLimit)
            note(line, "阅读过快，约 " + ((total * 1000) / duration).toFixed(1) + " 字/秒");
        }
        // 按原始行扫描，跳过 WebVTT 的头信息、注释及样式区块。
        for (let i = first; i < lines.length;) {
          if (!lines[i]) {
            i++;
            continue;
          }
          const begin = i;
          while (i < lines.length && lines[i]) i++;
          if (vtt && /^(?:NOTE(?:[ \t]|$)|STYLE$|REGION$)/.test(lines[begin])) continue;
          const header = vtt && begin === first;
          let axis = -1;
          for (let j = begin; j < i; j++) {
            if (!lines[j].includes("-->")) continue;
            if (axis >= 0) {
              const numbered = !vtt && j > axis + 1 && /^\d+$/.test(lines[j - 1]);
              inspect(axis, numbered ? j - 1 : j);
              note(j + 1, "相邻字幕缺少空行", true);
            } else if (header) note(j + 1, "WebVTT 头部缺少空行", true);
            else if (j > begin + 1 || (!vtt && j === begin + 1 && !/^\d+$/.test(lines[begin])))
              note(begin + 1, "字幕标识格式异常", true);
            axis = j;
          }
          if (axis >= 0) inspect(axis, i);
          else if (!header) note(begin + 1, "缺少有效时间轴", true);
        }
        // 用已出现的最晚结束时间覆盖嵌套区间。WebVTT 允许多条并列展示，提示人工复核。
        cues.sort((a, b) => a.start - b.start);
        let longest;
        for (const cue of cues) {
          if (longest && cue.start < longest.end)
            note(cue.line, "时间重叠，参见第 " + longest.line + " 行");
          if (!longest || cue.end > longest.end) longest = cue;
        }
        issues.sort((a, b) => a.line - b.line);
        const report = [
          "字幕质检 · " + (vtt ? "WebVTT" : "SRT") + " · " + preset,
          "有效时间轴 " +
            cues.length +
            " 条，共 " +
            issues.length +
            " 项（错误 " +
            errors +
            " 项，建议复核 " +
            (issues.length - errors) +
            " 项）",
          "建议值为每行 " +
            lineLimit +
            " 字、每秒 " +
            speedLimit +
            " 字、每条 7 秒。按非空白 Unicode 码点近似计数，仅供复核。",
        ];
        if (!cues.length) report.push("未发现有效时间轴，请检查字幕格式。");
        report.push(
          ...issues.slice(0, 100).map((item) => "第 " + item.line + " 行 · " + item.message),
        );
        if (issues.length > 100)
          report.push("仅列出前 100 项，省略 " + (issues.length - 100) + " 项。");
        return { op: "script.create", text: report.join("\n") };
      },
    },
  ],
};
