import { remoteKindOf } from "@/constants/canvas";
import { useModelsStore } from "@/store/models";
import type { CanvasNodeData } from "@/types";
import type { Capabilities, GenerationOp } from "@/api/model/type";
import { characterRefsOfNode } from "@/utils/characters/node-character";
import {
  acceptsSourceKind,
  currentOp,
  opToAcceptSource,
  readParams,
  referenceIdHint,
  resolveBindings,
  refPanelOp,
  unsafeReferenceId,
} from "@/utils/tasks/capabilities";

import { canConnectKinds } from "./canvas";
import { currentAudioId } from "./outputs";
import { isUploading } from "./upload-state";

/** 判断连线只要节点的这几项 */
export type LinkEnd = Pick<
  CanvasNodeData,
  | "kind"
  | "model"
  | "params"
  | "prompt"
  | "status"
  | "uploadProgress"
  | "uploaded"
  | "assetId"
  | "activeOutputId"
  | "outputs"
  | "importedOutputs"
  | "outputSelection"
  | "character"
  | "voiceTaskId"
  | "src"
>;

/** 下游节点当前模型的能力：节点没选模型就按清单第一条，清单还没到或不接模型返回 undefined */
function capabilitiesOf(node: LinkEnd) {
  const remote = remoteKindOf(node.kind);
  const models = (remote && useModelsStore.getState().byKind[remote]?.models) || [];
  const model = models.find((item) => item.key === node.model) ?? models[0];
  return model?.capabilities;
}

/** 拖动时只判断可连性，松手或确认选择时再展示具体原因。 */
type LinkDecision = { allowed: boolean; reason?: string };

/** 角色的声音只在目标实际接收音频时校验。没有形象的卡片可先接线。 */
function referenceIssue(
  source: LinkEnd,
  target: LinkEnd,
  caps: Capabilities | undefined,
  op: GenerationOp | undefined,
) {
  if (source.kind === "character") {
    const refs = characterRefsOfNode("", source);
    if (!refs) return;
    if (!caps) return unsafeReferenceId(refs.avatarAssetId) ? referenceIdHint("image") : undefined;
    /** 补充图可能被容量限制跳过，声音也可能不参与生成。只在发现异常时展开实际绑定。 */
    if (![refs.avatarAssetId, ...refs.extraAssetIds, refs.voiceAssetId].some(unsafeReferenceId))
      return;
    const bindings = resolveBindings(
      caps,
      refPanelOp(caps, op),
      [
        {
          sourceKind: "character",
          character: refs,
          edgeId: "",
          sourceId: "",
          sourceLabel: refs.name,
          targetHandle: null,
        },
      ],
      readParams(target),
    );
    if (bindings.images.some((item) => unsafeReferenceId(item.assetId)))
      return referenceIdHint("image");
    if (bindings.audios.some((item) => unsafeReferenceId(item.assetId)))
      return referenceIdHint("audio");
    return;
  }
  if (source.status === "running" || source.kind === "script") return;
  const kind = source.kind === "cut" ? "video" : source.kind;
  if (kind !== "image" && kind !== "video" && kind !== "audio") return;
  if (unsafeReferenceId(currentAudioId(source) ?? source.assetId)) return referenceIdHint(kind);
}

/** 保留原有种类和模型规则，再按连线自动切换后的方式检查引用。来源线与剪辑不提交数字编号。 */
function linkDecision(source: LinkEnd, target: LinkEnd): LinkDecision {
  if (isUploading(source) || target.uploaded) return { allowed: false };
  if (source.kind === "cut" && (!source.assetId || !source.src)) return { allowed: false };
  if (!canConnectKinds(source.kind, "source", target.kind)) return { allowed: false };
  if (source.kind === "storyboard" || target.kind === "cut") return { allowed: true };
  const caps = capabilitiesOf(target);
  const op = currentOp(caps, readParams(target));
  const next = opToAcceptSource(caps, op, source.kind);
  if (!next && !acceptsSourceKind(caps, op, source.kind)) return { allowed: false };
  const reason = referenceIssue(source, target, caps, next ?? op);
  return reason ? { allowed: false, reason } : { allowed: true };
}

/** 连接点、节点本体、批量引用和 @ 候选统一使用此规则。 */
export function canLinkNodes(source: LinkEnd, target: LinkEnd): boolean {
  return linkDecision(source, target).allowed;
}

/**
 * 连上这根线时，下游要切到哪种生成方式才收得下上游（比如文生视频 → 全能参考）。
 * 不用切（本来就收、接不上）返回 undefined。
 */
export function opForLink(source: LinkEnd, target: LinkEnd): GenerationOp | undefined {
  if (!canConnectKinds(source.kind, "source", target.kind)) return undefined;
  const caps = capabilitiesOf(target);
  return opToAcceptSource(caps, currentOp(caps, readParams(target)), source.kind);
}

/** 从 from 节点的某一端拉线，落到 other 节点上能不能接：source 端拉出时 other 是下游 */
export function canLinkFrom(
  from: LinkEnd,
  handleType: "source" | "target",
  other: LinkEnd,
): boolean {
  return linkDecisionFrom(from, handleType, other).allowed;
}

/** 从输入端反拖时以落点为素材来源，提示仍指向真正的上游素材。 */
export function linkDecisionFrom(
  from: LinkEnd,
  handleType: "source" | "target",
  other: LinkEnd,
): LinkDecision {
  return handleType === "source" ? linkDecision(from, other) : linkDecision(other, from);
}

/**
 * 多个节点一起引用到一个新节点上：按 canLinkNodes 把能接的和接不上的分开。
 * 多选拉出新节点时，接不上的节点不接线，只告诉用户有几个被跳过。
 */
export function partitionLinkable<T extends LinkEnd>(sources: T[], target: LinkEnd) {
  const linkable: T[] = [];
  const skipped: T[] = [];
  for (const source of sources) (canLinkNodes(source, target) ? linkable : skipped).push(source);
  return { linkable, skipped };
}

/** 判断能不能被引用要看的字段 */
export type MaterialEnd = LinkEnd &
  Pick<CanvasNodeData, "text" | "src" | "assetId" | "status" | "character">;

/**
 * 节点手里有没有能被引用的东西：文本要有正文，图片 / 视频 / 音频要有已经入库的素材，
 * 角色卡只要有角色数据就算（缺角色数据的是异常数据）：空节点也可以连线、可以 @，
 * 只是还没有形象图时下游不会带入任何参考，补上图之后自然生效。还在生成的不算，产物还没定。
 */
export function hasMaterial(
  data: Pick<MaterialEnd, "kind" | "text" | "src" | "assetId" | "status" | "character">,
) {
  if (data.kind === "character") return !!data.character;
  if (data.status === "running") return false;
  return data.kind === "script" ? !!data.text?.trim() : !!data.src && !!data.assetId;
}

/** 从 start 顺着连线往下能走到的所有节点（不含 start） */
function downstreamOf(start: string, edges: readonly { source: string; target: string }[]) {
  const seen = new Set<string>();
  const stack = [start];
  while (stack.length > 0) {
    const current = stack.pop() as string;
    for (const edge of edges) {
      if (edge.source !== current || seen.has(edge.target) || edge.target === start) continue;
      seen.add(edge.target);
      stack.push(edge.target);
    }
  }
  return seen;
}

/**
 * 提示词里 @ 能列出的素材（设计稿 6.7）：已经连上的放 linked，画布里还没连、选了会自动连线的放 canvas。
 * 两组都只收：不是自己、有素材、canLinkNodes 接得上、不在自己下游（连回来会成环）。
 * 接不上的一律不返回，菜单里也就不显示。
 */
export function mentionableNodes<T extends { id: string; data: MaterialEnd }>(
  targetId: string,
  nodes: readonly T[],
  edges: readonly { source: string; target: string }[],
) {
  const target = nodes.find((node) => node.id === targetId);
  if (!target) return { linked: [] as T[], canvas: [] as T[] };
  const ok = (node: T) =>
    node.id !== targetId && hasMaterial(node.data) && canLinkNodes(node.data, target.data);
  const linkedIds = new Set(
    edges.filter((edge) => edge.target === targetId).map((edge) => edge.source),
  );
  const below = downstreamOf(targetId, edges);
  const byId = new Map(nodes.map((node) => [node.id, node]));
  return {
    linked: [...linkedIds].flatMap((id) => {
      const node = byId.get(id);
      return node && ok(node) ? [node] : [];
    }),
    canvas: nodes.filter((node) => ok(node) && !linkedIds.has(node.id) && !below.has(node.id)),
  };
}

/**
 * 断开某个上游连到 targetId 的线（引用条上点 ×）。同一对节点有几根就都删；
 * 一根都没有时返回原数组，免得多记一步撤销、多存一次。
 */
export function unlinkSource<T extends { source: string; target: string }>(
  edges: T[],
  sourceId: string,
  targetId: string,
): T[] {
  const kept = edges.filter((edge) => edge.source !== sourceId || edge.target !== targetId);
  return kept.length === edges.length ? edges : kept;
}
