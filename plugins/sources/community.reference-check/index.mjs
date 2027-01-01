const targets = ["document", "assets", "segment"];
const read = "studio.references";
const fields = new Set(["ref", "kind", "status", "count"]);
const kinds = new Set(["document", "character", "scene", "prop", "audio", "unknown"]);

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
  if (input.target === "document" && input.rows[0]?.kind !== "document")
    throw new TypeError("缺少原稿记录");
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
    if (row.kind === "document" && (input.target !== "document" || row !== input.rows[0]))
      throw new TypeError("无效的原稿位置");
    seen.add(row.ref);
  }

  /** 多次引用同一资产是复核提示，不应自动合并或删除。 */
  const selected = input.rows.filter((row) => row.count > 1 || row.status !== "ready");

  return { op: "report", refs: selected.map((row) => row.ref) };
}

export default {
  pluginId: "community.reference-check",
  title: "资产引用检查",
  version: "1.0.3-preview.1",
  author: { name: "quchenchen", url: "https://github.com/quchenchen/" },
  hostRange: "=0.8.5",
  icon: "scan",
  surface: "drama.inspect",
  actions: [
    {
      surface: "drama.inspect",
      actionId: "check-links",
      label: "查引用",
      icon: "scan",
      nodeTypes: targets,
      permissions: [read, "studio.locate"],
      controls: [],
      run,
    },
  ],
};
