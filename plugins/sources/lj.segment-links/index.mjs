const kinds = new Set(["board", "video", "character", "scene", "prop", "audio"]);
const temporaryRef = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

/** 宿主签发并消费单次引用。动作只回传点中的项，不能另选节点。 */
function run(input) {
  if (
    !input ||
    Object.keys(input).length !== 2 ||
    !Object.hasOwn(input, "kind") ||
    !Object.hasOwn(input, "ref") ||
    !kinds.has(input.kind) ||
    typeof input.ref !== "string" ||
    !temporaryRef.test(input.ref)
  )
    throw new TypeError("无效的片段关联点击");
  return { op: "locate", ref: input.ref };
}

export default {
  pluginId: "lj.segment-links",
  title: "片段关联",
  version: "1.0.3-preview.1",
  author: { name: "quchenchen", url: "https://github.com/quchenchen/" },
  hostRange: "=0.8.5",
  icon: "layers",
  surface: "drama.segment",
  actions: [
    {
      surface: "drama.segment",
      actionId: "relations",
      label: "查看本段关联",
      icon: "layers",
      nodeTypes: ["segment"],
      permissions: ["segment.relations", "segment.locate"],
      controls: [],
      run,
    },
  ],
};
