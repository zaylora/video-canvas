export default {
  pluginId: "lj.batch",
  icon: "clipboard",
  title: "分镜批次预检",
  version: "1.0.4-preview.1",
  author: { name: "quchenchen", url: "https://github.com/quchenchen/" },
  hostRange: "=0.8.5",
  actions: [
    {
      actionId: "failed-only",
      icon: "clipboard",
      label: "失败预检",
      nodeTypes: ["storyboard"],
      permissions: ["shots.scope", "batch.plan"],
      controls: [],
      run({ source }) {
        if (source.kind !== "storyboard") throw new Error("请选择分镜表");
        // 范围固定。宿主按当前状态筛选镜头，插件不接收列表或重试参数。
        return { op: "batch.plan", mode: "failed-only" };
      },
    },
  ],
};
