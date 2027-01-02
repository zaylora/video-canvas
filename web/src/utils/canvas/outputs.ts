import type { CanvasNodeData, NodeKind, NodeOutput } from "@/types";

/** 每个节点最多留几版，超出丢最旧的（只丢引用，素材本身不删） */
export const MAX_NODE_OUTPUTS = 50;

/** 计算主结果所需的素材字段，渲染节点和持久化节点共用。 */
type OutputData = Pick<
  CanvasNodeData,
  | "outputs"
  | "importedOutputs"
  | "outputSelection"
  | "activeOutputId"
  | "src"
  | "assetId"
  | "mediaType"
  | "taskId"
  | "model"
>;

/**
 * 节点的历次产物。旧画布没有 outputs，但有一份已经存下来的素材时，就把它当成唯一的一版；
 * 本地还没传完的 blob、没有 assetId 的素材不算。
 */
export function readOutputs(data: OutputData): NodeOutput[] {
  const generated = readGeneratedOutputs(data);
  return data.importedOutputs?.length ? [...data.importedOutputs, ...generated] : generated;
}

export function readGeneratedOutputs(data: OutputData): NodeOutput[] {
  if (data.outputs?.length) return data.outputs;
  if (data.importedOutputs?.length) return [];
  if (!data.src || !data.assetId || data.src.startsWith("blob:")) return [];
  return [
    {
      id: data.assetId,
      src: data.src,
      mediaType: data.mediaType ?? "image",
      assetId: data.assetId,
      taskId: data.taskId,
      model: data.model,
      createdAt: 0,
    },
  ];
}

/** 把一版产物挂成当前版本；同一素材已经在列里就只切过去，不重复入列 */
export function appendOutput(
  data: CanvasNodeData,
  output: NodeOutput,
): Pick<
  CanvasNodeData,
  "outputs" | "activeOutputId" | "src" | "mediaType" | "assetId" | "outputSelection"
> {
  const current = readGeneratedOutputs(data);
  const outputs = readOutputs(data).some((item) => item.id === output.id)
    ? current
    : [...current, output].slice(-MAX_NODE_OUTPUTS);
  return {
    outputs,
    activeOutputId: output.id,
    outputSelection: undefined,
    src: output.src,
    mediaType: output.mediaType,
    assetId: output.assetId,
  };
}

/**
 * 一次追加多版（一个任务返回多张，或一批任务陆续到达）。
 * activeIsFirst 为真：第一版设为当前版本并刷新镜像字段；为假：当前版本和镜像字段都不动，
 * 只在当前版本被上限挤掉时改成最新一版。追加前的当前版本会显式记下来，
 * 免得旧画布（没有 activeOutputId）被「认最后一版」的规则顶掉。同一素材不重复入列。
 */
export function appendOutputs(
  data: CanvasNodeData,
  list: NodeOutput[],
  { activeIsFirst }: { activeIsFirst: boolean },
): Partial<
  Pick<
    CanvasNodeData,
    "outputs" | "activeOutputId" | "src" | "mediaType" | "assetId" | "outputSelection"
  >
> {
  const current = readGeneratedOutputs(data);
  const before = activeOutputIdOf(data);
  const known = new Set(readOutputs(data).map((item) => item.id));
  const added = list.filter(
    (item, index) =>
      !known.has(item.id) && list.findIndex((other) => other.id === item.id) === index,
  );
  const outputs = [...current, ...added].slice(-MAX_NODE_OUTPUTS);
  const target = activeIsFirst ? list[0]?.id : before;
  const active =
    data.importedOutputs?.find((item) => item.id === target) ??
    outputs.find((item) => item.id === target) ??
    (!activeIsFirst && data.outputSelection === "none" ? undefined : outputs.at(-1));
  if (!active) return { outputs, outputSelection: data.outputSelection };
  if (!activeIsFirst && active.id === before) return { outputs, activeOutputId: active.id };
  return {
    outputs,
    activeOutputId: active.id,
    outputSelection: undefined,
    src: active.src,
    mediaType: active.mediaType,
    assetId: active.assetId,
  };
}

/** 节点是否还有任务在跑：占位中（running），或第一张已出、其余任务还没结清 */
export function isGenerating(data: Pick<CanvasNodeData, "status" | "pendingTaskIds">): boolean {
  return data.status === "running" || (data.pendingTaskIds?.length ?? 0) > 0;
}

/** 切到某一版：只改当前指向和镜像字段，找不到这一版时返回 null */
export function selectOutput(
  data: OutputData,
  outputId: string,
): Pick<
  CanvasNodeData,
  "outputs" | "activeOutputId" | "src" | "mediaType" | "assetId" | "outputSelection"
> | null {
  const outputs = readOutputs(data);
  const output = outputs.find((item) => item.id === outputId);
  if (!output) return null;
  return {
    outputs: readGeneratedOutputs(data),
    activeOutputId: output.id,
    outputSelection: undefined,
    src: output.src,
    mediaType: output.mediaType,
    assetId: output.assetId,
  };
}

/** 当前那一版的 id：没记的时候认最后一版 */
export function activeOutputIdOf(data: OutputData): string | undefined {
  const outputs = readOutputs(data);
  if (data.activeOutputId && outputs.some((item) => item.id === data.activeOutputId))
    return data.activeOutputId;
  if (data.outputSelection === "none") return undefined;
  return outputs.at(-1)?.id;
}

/** 一版素材拖出来建节点时该建成哪种节点 */
export const MEDIA_KIND_OF = {
  image: "image",
  video: "video",
  audio: "audio",
} as const satisfies Record<NodeOutput["mediaType"], NodeKind>;

/** 音频参考跟随当前采用的产物，旧节点仍可直接读取 assetId。 */
export function currentAudioId(
  data: OutputData & Pick<CanvasNodeData, "kind">,
): string | undefined {
  if (data.kind !== "audio") return undefined;
  const active = activeOutputIdOf(data);
  return readOutputs(data).find((output) => output.id === active)?.assetId ?? data.assetId;
}
