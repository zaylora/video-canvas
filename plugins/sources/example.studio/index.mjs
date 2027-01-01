const renameTargets = ["script", "image", "video"];
const layouts = ["2×3", "3×2", "3×3"];
const positions = ["首帧", "尾帧", "手动选帧"];

function readField(values, id) {
  if (
    Object.keys(values).length !== 1 ||
    !Object.hasOwn(values, id) ||
    typeof values[id] !== "string"
  )
    throw new RangeError("请核对当前工具的输入");
  return values[id];
}

export default {
  pluginId: "example.studio",
  icon: "clapperboard",
  title: "片场工具",
  version: "1.0.3-preview.1",
  author: { name: "quchenchen", url: "https://github.com/quchenchen/" },
  hostRange: "=0.8.5",
  actions: [
    {
      actionId: "prefix",
      icon: "hash",
      label: "加集号",
      nodeTypes: renameTargets,
      permissions: ["node.rename"],
      controls: [{ type: "input", id: "episode", label: "集号", initial: "EP01" }],
      run({ source, values }) {
        if (!renameTargets.includes(source.kind) || typeof source.label !== "string")
          throw new Error("请选择可重命名的节点");
        const episode = readField(values, "episode").trim();
        if (!episode || [...episode].length > 256) throw new RangeError("请检查集号长度");
        const label = (episode + " " + source.label).replace(/\s+/g, " ").trim();
        return { op: "node.rename", label: [...label].slice(0, 40).join("") };
      },
    },
    {
      actionId: "clean",
      icon: "align",
      label: "整理空行",
      nodeTypes: ["script"],
      permissions: ["script.read", "script.create"],
      controls: [],
      run({ source, values }) {
        if (source.kind !== "script" || typeof source.text !== "string")
          throw new Error("请选择有正文的文本节点");
        if (Object.keys(values).length) throw new RangeError("整理空行无需输入");
        const text = source.text
          .trim()
          .replace(/\r\n?/g, "\n")
          .replace(/\n{3,}/g, "\n\n");
        if (!text || [...text].length > 20000) throw new RangeError("请检查正文长度");
        return { op: "script.create", text };
      },
    },
    {
      actionId: "split",
      icon: "panels",
      label: "分镜切图",
      nodeTypes: ["image"],
      permissions: ["image.grid"],
      controls: [
        { type: "select", id: "layout", label: "分镜布局", options: layouts, initial: "2×3" },
      ],
      run({ source, values }) {
        if (source.kind !== "image") throw new Error("请选择一张图片");
        const layout = readField(values, "layout");
        if (!layouts.includes(layout)) throw new RangeError("请选择分镜布局");
        const [rows, cols] = layout.split("×").map(Number);
        return { op: "image.grid", rows, cols };
      },
    },
    {
      actionId: "frame",
      icon: "frame",
      label: "取帧",
      nodeTypes: ["video"],
      permissions: ["video.frame"],
      controls: [
        { type: "select", id: "position", label: "位置", options: positions, initial: "首帧" },
      ],
      run({ source, values }) {
        if (source.kind !== "video") throw new Error("请选择一个视频");
        const position = readField(values, "position");
        if (!positions.includes(position)) throw new RangeError("请选择取帧位置");
        return {
          op: "video.frame",
          position: position === "首帧" ? "first" : position === "尾帧" ? "last" : "custom",
        };
      },
    },
  ],
};
