const ratios = ["自由", "1:1", "4:3", "3:4", "16:9", "9:16"];

// 工具栏只选择比例，原图与选区由宿主面板处理。
export default {
  pluginId: "lj.imagefit",
  icon: "crop",
  title: "图片裁剪",
  version: "1.0.4-preview.1",
  author: { name: "quchenchen", url: "https://github.com/quchenchen/" },
  hostRange: "=0.8.5",
  actions: [
    {
      actionId: "crop",
      icon: "crop",
      label: "裁剪",
      nodeTypes: ["image"],
      permissions: ["image.crop"],
      controls: [
        { type: "select", id: "ratio", label: "裁剪比例", options: ratios, initial: "自由" },
      ],
      run({ source, values }) {
        if (source.kind !== "image") throw new Error("请选择一张图片");
        if (
          Object.keys(values).length !== 1 ||
          !Object.hasOwn(values, "ratio") ||
          !ratios.includes(values.ratio)
        )
          throw new RangeError("请选择预设裁剪比例");
        return { op: "image.crop", ratio: values.ratio === "自由" ? "free" : values.ratio };
      },
    },
  ],
};
