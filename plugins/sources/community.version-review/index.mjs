const targets = ["segment"];
const read = "studio.versions";
const fields = new Set(["ref", "kind", "status", "count", "version"]);
const kinds = new Set(["board", "video"]);

/** 只处理当前入口的匿名行。真实节点身份与项目权限由宿主保留。 */
function run(input) {
  if (
    !input ||
    Object.keys(input).length !== 3 ||
    !Object.hasOwn(input, "read") ||
    input.read !== read ||
    !Object.hasOwn(input, "target") ||
    !targets.includes(input.target) ||
    !Object.hasOwn(input, "rows") ||
    !Array.isArray(input.rows)
  )
    throw new TypeError("无效的检查范围");

  const seen = new Set();
  for (const row of input.rows) {
    if (
      !row ||
      Object.keys(row).some((key) => !fields.has(key)) ||
      !kinds.has(row.kind) ||
      typeof row.ref !== "string" ||
      !row.ref.trim() ||
      seen.has(row.ref) ||
      typeof row.status !== "string" ||
      !row.status.trim() ||
      !Number.isSafeInteger(row.count) ||
      row.count < 1
    )
      throw new TypeError("无效的检查记录");
    if (Object.hasOwn(row, "version") && (!Number.isSafeInteger(row.version) || row.version < 1))
      throw new TypeError("无效的版本号");
    seen.add(row.ref);
  }

  /** 仅认宿主明确标出的采用状态，组内维持本轮输入顺序。 */
  const selected = [
    ...input.rows.filter((row) => row.kind === "board"),
    ...input.rows.filter((row) => row.kind === "video" && row.status === "chosen"),
    ...input.rows.filter((row) => row.kind === "video" && row.status !== "chosen"),
  ];

  return { op: "report", refs: selected.map((row) => row.ref) };
}

export default {
  pluginId: "community.version-review",
  title: "分镜版本对比",
  version: "1.0.3-preview.1",
  author: { name: "quchenchen", url: "https://github.com/quchenchen/" },
  hostRange: "=0.8.5",
  icon: "history",
  surface: "drama.inspect",
  actions: [
    {
      surface: "drama.inspect",
      actionId: "version-review",
      label: "版本对比",
      icon: "history",
      nodeTypes: targets,
      permissions: [read, "studio.locate"],
      controls: [],
      run,
    },
  ],
};
