const edges = ["1024", "1536", "2048", "3072", "4096", "5120"];
const methods = ["平滑插值", "像素保留"];

// 宿主按预设执行本地重采样，插件不读取原图。
export default {
  pluginId: "community.resize",
  icon: "scale",
  title: "本地图片放大",
  version: "1.0.4-preview.1",
  author: { name: "quchenchen", url: "https://github.com/quchenchen/" },
  hostRange: "=0.8.5",
  actions: [
    {
      actionId: "enlarge",
      icon: "scale",
      label: "放大",
      nodeTypes: ["image"],
      permissions: ["image.resize"],
      controls: [
        { type: "select", id: "size", label: "目标长边（像素）", options: edges, initial: "2048" },
        { type: "select", id: "method", label: "插值方式", options: methods, initial: "平滑插值" },
      ],
      run({ source, values }) {
        if (source.kind !== "image") throw new Error("请选择一张图片");
        if (
          Object.keys(values).length !== 2 ||
          !Object.hasOwn(values, "size") ||
          !Object.hasOwn(values, "method") ||
          !edges.includes(values.size) ||
          !methods.includes(values.method)
        )
          throw new RangeError("请选择预设尺寸和插值方式");
        return {
          op: "image.resize",
          longEdge: Number(values.size),
          method: values.method === "像素保留" ? "pixel" : "smooth",
        };
      },
    },
  ],
};
