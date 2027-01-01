const presets = [
  {
    type: "template",
    id: "delivery",
    label: "交付单",
    initial:
      "# 交付单\n\n## 创作内容\n\n{{input}}\n\n## 交付检查\n\n- [ ] 核对角色与场景\n- [ ] 确认素材版本\n- [ ] 复核画幅与时长\n- [ ] 记录交付人和日期",
  },
  {
    type: "template",
    id: "shot",
    label: "镜头说明",
    initial:
      "# 镜头说明\n\n## 画面内容\n\n{{input}}\n\n## 拍摄要求\n\n- 景别与机位：\n- 运镜与时长：\n- 角色与场景：\n- 衔接要求：",
  },
  {
    type: "template",
    id: "continuity",
    label: "镜头衔接",
    initial:
      "## {{title}} · 连戏记录\n\n{{input}}\n\n- [ ] 核对上镜出画与本镜入画方向\n- [ ] 核对人物站位、视线与服装\n- [ ] 核对道具位置、光线与动作接点",
  },
];

// 只解析格式中的占位符。标题和原稿逐段拼接，保留其中的替换符和大括号。
function formatDraft(pattern, source) {
  if (typeof pattern !== "string" || [...pattern].length > 20000)
    throw new Error("模板必须为不超过 20000 字的文本");
  const pieces = pattern.split(/\{\{\s*(input|title)\s*\}\}/u);
  const draft = [];
  let hasInput = false;
  let remaining = 20000;
  for (const [index, piece] of pieces.entries()) {
    let value = piece;
    if (index % 2 === 0) {
      if (piece.includes("{{") || piece.includes("}}")) throw new Error("模板中存在未知字段");
    } else if (piece === "input") {
      value = source.text;
      hasInput = true;
    } else {
      value = source.label;
    }
    remaining -= [...value].length;
    if (remaining < 0) throw new Error("生成的文本超过 20000 字，请缩短原稿或模板");
    draft.push(value);
  }
  if (!hasInput) throw new Error("请在模板中保留 {{input}}");
  return draft.join("");
}

/** 镜头卡读取原稿的三个字段，不能走宿主逐字核对预览的模板控件。 */
const card = {
  actionId: "card",
  label: "生成镜头卡",
  icon: "film",
  nodeTypes: ["script"],
  permissions: ["script.read", "script.create"],
  controls: [],
  run({ source }) {
    if (source.kind !== "script") throw new Error("请选择独立文本节点");
    const text = (source.text ?? "").trim();
    if (/[\r\n\u2028\u2029]/u.test(text)) throw new Error("每次请只输入一行镜头描述");
    const fields = text.split(/[|｜]/u, 4).map((field) => field.trim());
    if (fields.length > 3) throw new Error("请只填写三项，格式为 画面｜动作｜运镜");
    const lines = ["画面", "动作", "运镜"].map((name, index) => {
      if (!fields[index]) throw new Error("请补充" + name + "，格式为 画面｜动作｜运镜");
      return name + "：" + fields[index];
    });
    const result = [source.label, ...lines].join("\n");
    if ([...result].length > 20000) throw new Error("生成的镜头卡超过 20000 字，请缩短原稿");
    return { op: "script.create", text: result };
  },
};

export default {
  pluginId: "community.textkit",
  icon: "template",
  title: "创作文本模板",
  version: "1.1.1",
  author: { name: "quchenchen", url: "https://github.com/quchenchen/" },
  hostRange: "=0.8.5",
  actions: [
    {
      actionId: "format",
      icon: "template",
      label: "套模板",
      nodeTypes: ["script"],
      permissions: ["script.read", "script.create"],
      controls: presets,
      run({ source, values }) {
        if (source.kind !== "script" || !source.text?.trim())
          throw new Error("请选择有正文的独立文本节点");
        const body = values.pattern ?? presets.find((p) => p.label === values.template)?.initial;
        if (!body) throw new Error("请选择支持的模板");
        return { op: "script.create", text: formatDraft(body, source) };
      },
    },
    card,
  ],
};
