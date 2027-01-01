const goals = ["构图", "风格"];

export default {
  pluginId: "lj.imageprompt",
  icon: "wand",
  title: "图片提词",
  version: "1.0.4-preview.1",
  author: { name: "quchenchen", url: "https://github.com/quchenchen/" },
  hostRange: "=0.8.5",
  actions: [
    {
      actionId: "extract",
      icon: "wand",
      label: "提词预检",
      nodeTypes: ["image"],
      permissions: ["generation.draft"],
      controls: [
        { type: "select", id: "goal", label: "提词目标", options: goals, initial: "构图" },
      ],
      run({ source, values }) {
        if (source.kind !== "image") throw new Error("请选择一张图片");
        if (
          Object.keys(values).length !== 1 ||
          !Object.hasOwn(values, "goal") ||
          !goals.includes(values.goal)
        )
          throw new RangeError("请选择提词目标");
        // 模型、费用和最终提交由宿主另行确认。
        return {
          op: "generation.draft",
          mode: "vision-text",
          goal: values.goal === "风格" ? "style" : "composition",
        };
      },
    },
  ],
};
