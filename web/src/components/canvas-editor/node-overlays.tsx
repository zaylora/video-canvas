import { usePersonalPluginCanvas, useProductPluginCatalog } from "@/product-plugins/catalog";
import { useMediaInspection } from "@/product-plugins/media-inspection/panel";
import { pluginKey, pluginToolbarActions } from "@/product-plugins/actions";
import { PluginToolbar } from "@/product-plugins/toolbar";
import { useCallback, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import { NodeToolbar, Position, useStore } from "@xyflow/react";
import { toast } from "sonner";
import { ScanFace } from "lucide-react";
import { ChromeButton, ChromeTooltip } from "@/components/canvas/chrome/chrome";

import { FolderPickerDialog } from "@/components/assets/folder-picker-dialog";
import { NodeActionBar } from "@/components/canvas/node-action-bar";
import { DoodleOverlay } from "@/components/canvas/doodle-overlay";
import { GridSplitOverlay } from "@/components/canvas/grid-split-overlay";
import { OutpaintOverlay } from "@/components/canvas/outpaint-overlay";
import { FrameOverlay } from "@/components/canvas/frame-overlay";
import { TrimOverlay } from "@/components/canvas/trim-overlay";
import { VocalSeparationDialog } from "@/components/canvas/vocal-separation-dialog";
import {
  PANEL_OFFSET,
  useMarqueeSelecting,
  useNodeDragging,
  usePaneBusy,
  usePanelPlacement,
} from "@/components/canvas/hooks/use-panel-placement";
import { NODE_TOOLBAR, type NodeToolbarConfig, type ToolbarTail } from "@/constants/node-toolbar";
import { useFillUploadActions } from "@/hooks/use-fill-upload";
import { useFrameNodes } from "@/hooks/use-frame-nodes";
import { useRemoteModels } from "@/hooks/use-models";
import { DURATION, EASE_OUT } from "@/lib/motion";
import { useDoodleStore } from "@/store/doodle";
import { useFramePickStore } from "@/store/frame-pick";
import { useGridSplitStore } from "@/store/grid-split";
import { leaveImageEditModes } from "@/store/image-edit-mode";
import { useOutpaintStore } from "@/store/outpaint";
import { useStoryboardEditor } from "@/store/storyboard-editor";
import { useTrimStore } from "@/store/trim";
import type { CanvasNodeData } from "@/types";
import { useCanvasSessionLibrary } from "@/components/canvas-workbench/canvas-session";
import { personalCanvasLibrary } from "@/hooks/canvas-library-adapter";
import { downloadMedia, downloadName } from "@/utils/canvas/download";
import { canReplaceImage } from "@/utils/canvas/fill-upload";
import { canAddToLibrary } from "@/utils/canvas/library-entry";
import { toolbarGate } from "@/utils/canvas/node-toolbar-state";
import { outpaintModels } from "@/utils/canvas/outpaint-node";
import { activeSelectionMedia } from "@/utils/canvas/selection-media";
import { supportsTrim, UNSUPPORTED_TRIM_MESSAGE } from "@/utils/canvas/trim-engine";
import { IMAGE_FILING_SUMMARY_LABELS } from "@/utils/virtual-human/canvas-filing";

import { useCanvasFiling } from "./canvas-filing";
import { resolveToolbar, useNodeExtensions } from "./extensions";
import { useNodePreview } from "./preview-context";
import { CharacterEpisodeUsage } from "./character-episode-usage";
import { ImportedRelationDetails } from "./imported-relation-details";

/** 标题行（13px 字加 8px 间距）在画布 100% 时离卡片顶边的高度，随缩放一起缩 */
const TITLE_ROW_HEIGHT = 28;
/** 功能区离标题行的距离，不随缩放：100% 时合起来是 44，和原来的历史浮条一致 */
const TOOLBAR_GAP = 16;
/** 只显示页面追加内容的功能区（空节点）：没有加工类按钮，也没有查看类按钮 */
const EXTRA_ONLY_CONFIG: NodeToolbarConfig = { actions: [], tail: [] };
/** 功能区往上浮的距离：出现和退出都是这么多（设计稿 6.16 动效表） */
const TOOLBAR_RISE = 6;

/**
 * 节点浮层的出场容器：单选时靠 AnimatePresence 给淡出，多选和框选中则整个卸载、不留退出动画。
 * 框选时节点会先后被单独选中，浮层刚进场就被「多选」打断；退出动画一旦没走完，
 * AnimatePresence 就不会摘掉它，浮层会残留在选区工具条旁边（刷新才消失）。
 * 多选本来就由选区工具条接管；框选没松手时选区还在变，只框中一个也不该先弹出半透明的浮层，
 * 这两种情况都不需要淡出，直接卸载最稳，松手后若是单选再正常进场。
 * @param props.multiSelected 画布当前是否选中了多个节点
 * @param props.children 浮层本身，带 key，出现与否由调用方按选中状态决定
 */
export function NodeOverlaysPresence({
  multiSelected,
  children,
}: {
  multiSelected: boolean;
  children: ReactNode;
}) {
  const marquee = useMarqueeSelecting();
  if (multiSelected || marquee) return null;
  return <AnimatePresence>{children}</AnimatePresence>;
}

/**
 * 选中节点时浮出的两块：上方的功能区（设计稿 6.16，历史也在里面）、下方的生成面板。
 * 空节点没有可加工的素材，不出功能区；上传的素材不是模型生成的，不出生成面板；导演台不调模型，也不出生成面板。
 * 只在选中时挂载，所以摆法计算（订阅视口变化）只花在一个节点上。
 * 面板始终在节点下方、功能区始终在上方，位置不随视口里的空间变化；拖动画布或节点时两者淡下去。
 * 退出动画靠外层的 AnimatePresence：两块都带 exit，取消选中时一起淡出。
 */
export function NodeOverlays({
  id,
  data,
  onOpenText,
  children,
}: {
  id: string;
  data: CanvasNodeData;
  /** 文本节点「放大」按钮：打开节点自己持有的编辑弹窗；不是文本节点用不到 */
  onOpenText?: () => void;
  /** 生成面板，拿到算好的宽度；不给就不摆面板（文本节点只有手写内容，不调模型） */
  children?: (width: number) => ReactNode;
}) {
  const previewNode = useNodePreview();
  const library = useCanvasSessionLibrary(personalCanvasLibrary);
  const { toolbarExtra, toolbarVisible, readOnly } = useNodeExtensions();
  const plugins = useProductPluginCatalog();
  const [activePlugin, setActivePlugin] = useState<string | null>(null);
  const availablePlugins =
    (data.kind === "image" || data.kind === "video") &&
    data.src &&
    data.assetId &&
    !data.src.startsWith("blob:") &&
    data.uploadProgress === undefined &&
    data.status !== "running" &&
    (!data.mediaType || data.mediaType === data.kind)
      ? plugins.filter((item) => item.manifest.contributions[0]?.nodeTypes?.[0] === data.kind)
      : [];
  const plugin = availablePlugins.find((entry) => pluginKey(entry) === activePlugin);

  const { width, shift } = usePanelPlacement(id);
  const paneBusy = usePaneBusy();
  const nodeDragging = useNodeDragging(id);
  const zoom = useStore((state) => state.transform[2]);
  const outpainting = useOutpaintStore((state) => state.nodeId === id);
  const enterOutpaint = useOutpaintStore((state) => state.enter);
  const gridSplitting = useGridSplitStore((state) => state.nodeId === id);
  const enterGridSplit = useGridSplitStore((state) => state.enter);
  const doodling = useDoodleStore((state) => state.nodeId === id);
  const enterDoodle = useDoodleStore((state) => state.enter);
  const trimming = useTrimStore((state) => state.nodeId === id);
  const enterTrim = useTrimStore((state) => state.enter);
  const framePicking = useFramePickStore((state) => state.nodeId === id);
  const enterFramePick = useFramePickStore((state) => state.enter);
  const { captureQuick } = useFrameNodes();
  /** 不在画布编辑器里（节点组件单独渲染）时为 null，没有「从资产库替换」 */
  const fillActions = useFillUploadActions();
  /** 「加入资产库」的文件夹选择器是否打开 */
  const [pickingFolder, setPickingFolder] = useState(false);
  const [vocalSource, setVocalSource] = useState<string | null>(null);
  const filing = useCanvasFiling();
  const imageTools = data.kind === "image" || data.kind === "character";
  const characterImage = data.kind === "character" ? activeSelectionMedia(data) : undefined;
  const mediaData = characterImage
    ? {
        ...data,
        src: characterImage.src,
        assetId: characterImage.assetId,
        mediaType: characterImage.kind,
      }
    : data;
  const imageModels = useRemoteModels("image", imageTools);
  const filingImage = data.kind === "image" && data.status !== "running" ? data.assetId : undefined;
  const summaries = filing?.imageSummaries;
  const summary =
    filingImage && summaries !== "unavailable" ? summaries?.get(filingImage) : undefined;
  const filingStatus = summary ? IMAGE_FILING_SUMMARY_LABELS[summary] : "";

  const config = NODE_TOOLBAR[data.kind];
  const gate = toolbarGate(
    data.kind === "character" && !characterImage
      ? { ...data, src: undefined, outputs: undefined, importedOutputs: undefined }
      : mediaData,
  );
  const hasEpisodeUsage =
    data.kind === "character" && !!data.character?.episodeUsage?.available.length;
  const importedRelations = data.importedRelations?.length ? data.importedRelations : undefined;
  const toolbarMode = resolveToolbar(
    gate,
    data,
    hasEpisodeUsage || importedRelations ? () => true : toolbarVisible,
    readOnly,
  );
  const personal = usePersonalPluginCanvas();
  const inspection = useMediaInspection(id, data, personal && toolbarMode === "full");
  const pluginButtons = pluginToolbarActions(availablePlugins, (entry) => {
    leaveImageEditModes();
    setActivePlugin(pluginKey(entry));
  });
  const toolbarConfig =
    toolbarMode === "full"
      ? {
          ...config,
          actions: [
            ...config.actions,
            ...(inspection.action ? [inspection.action] : []),
            ...pluginButtons.actions,
          ],
        }
      : EXTRA_ONLY_CONFIG;
  /** 点「扩图」：只进入扩图模式、摆出框和面板，不生成任何图片；没有能做扩图的模型就不进 */
  const startOutpaint = useCallback(() => {
    if (imageModels.status !== "ready") {
      toast("正在加载模型清单，稍后再试");
      return;
    }
    if (outpaintModels(imageModels.models).length === 0) {
      toast("暂无支持图生图的模型");
      return;
    }
    // 扩图、宫格切分、涂鸦同一时刻只有一个：进来先退出别的
    leaveImageEditModes();
    enterOutpaint(id);
  }, [enterOutpaint, id, imageModels.models, imageModels.status]);
  /** 点「宫格切分」选好行列：进入切分模式，确认前不建任何节点 */
  const startGridSplit = useCallback(
    (rows: number, cols: number) => {
      leaveImageEditModes();
      enterGridSplit(id, rows, cols);
    },
    [enterGridSplit, id],
  );
  /** 点「图片编辑」：进入涂鸦模式 */
  const startDoodle = useCallback(() => {
    leaveImageEditModes();
    enterDoodle(id);
  }, [enterDoodle, id]);
  /** 点「视频修剪」：浏览器不支持 WebCodecs、别的视频正在编码时都不进，说明原因 */
  const startTrim = useCallback(() => {
    if (!supportsTrim()) {
      toast(UNSUPPORTED_TRIM_MESSAGE);
      return;
    }
    // 和选帧互斥：进修剪先退出选帧（暂存的帧丢弃）
    useFramePickStore.getState().leave();
    if (!enterTrim(id)) toast("另一段视频正在编码，请先等它完成");
  }, [enterTrim, id]);
  /** 点「截取帧 → 自定义」：不支持 WebCodecs、别的视频正在修剪编码时都不进，说明原因 */
  const startFramePick = useCallback(() => {
    if (!supportsTrim()) {
      toast(UNSUPPORTED_TRIM_MESSAGE);
      return;
    }
    if (!enterFramePick(id)) toast("另一段视频正在编码，请先等它完成");
  }, [enterFramePick, id]);
  const onAction = imageTools
    ? {
        edit: startDoodle,
        outpaint: startOutpaint,
        "grid-2x2": () => startGridSplit(2, 2),
        "grid-3x3": () => startGridSplit(3, 3),
        "grid-4x4": () => startGridSplit(4, 4),
        "grid-5x5": () => startGridSplit(5, 5),
      }
    : data.kind === "video"
      ? {
          trim: startTrim,
          "frame-first": () => void captureQuick(id, "first"),
          "frame-last": () => void captureQuick(id, "last"),
          "frame-custom": startFramePick,
        }
      : data.kind === "storyboard"
        ? { "edit-storyboard": () => useStoryboardEditor.getState().open(id) }
        : data.kind === "audio"
          ? {
              split: () => {
                if (data.assetId) setVocalSource(data.assetId);
                else toast("音频尚未上传完成");
              },
            }
          : undefined;

  const { src, text, label, fileName } = mediaData;
  const onTail: Partial<Record<ToolbarTail, () => void>> = {
    // 灯箱只认图片和视频；文本打开节点自己的编辑弹窗，音频的放大先当占位
    zoom:
      previewNode && (imageTools || data.kind === "video")
        ? () => previewNode(id)
        : data.kind === "script"
          ? onOpenText
          : undefined,
    download: src ? () => void downloadMedia(src, downloadName(label, src, fileName)) : undefined,
    copy: text
      ? () =>
          void navigator.clipboard.writeText(text).then(
            () => toast.success("已复制文本"),
            () => toast.error("复制失败，请手动选中复制"),
          )
      : undefined,
    // 只有素材已存到服务端的图片、视频、音频节点才有这个按钮，不限来源
    addToLibrary: library && canAddToLibrary(data) ? () => setPickingFolder(true) : undefined,
    // 只有已有主图、没在生成的图片节点能换；空节点走自己的「素材库」
    replaceFromLibrary:
      fillActions && canReplaceImage(data) ? () => fillActions.pickReplace(id) : undefined,
  };
  /** 选好文件夹后加入资产库；失败（请求层已弹提示）抛出，让选择器保持打开 */
  const confirmAddToLibrary = async (folderId: string | null, name?: string) => {
    if (!library) throw new Error("Canvas library is unavailable");
    await library.add(id, mediaData, folderId, name);
    toast.success("已加入资产库");
  };

  const fade = {
    opacity: paneBusy ? 0.35 : 1,
    pointerEvents: paneBusy ? ("none" as const) : undefined,
  };
  const exit = { opacity: 0, transition: { duration: DURATION.exit, ease: EASE_OUT } };

  // 只读预览：功能区、生成面板、扩图 / 切分 / 涂鸦 / 修剪 / 选帧这些入口一个都不摆
  if (readOnly) return null;

  // 拖着这个节点时两块都收起，松手后重新浮出来
  if (nodeDragging) return null;

  if (plugin && data.src && data.assetId) {
    return (
      <PluginToolbar
        key={pluginKey(plugin)}
        id={id}
        data={{ ...data, src: data.src, assetId: data.assetId }}
        entry={plugin}
        close={() => setActivePlugin(null)}
      />
    );
  }

  // 扩图模式：框 + 面板取代平时的功能区和生成面板
  if (outpainting) return <OutpaintOverlay id={id} data={mediaData} />;

  // 宫格切分、涂鸦模式：覆盖层取代平时的功能区和生成面板
  if (gridSplitting) return <GridSplitOverlay id={id} data={mediaData} />;
  if (doodling) return <DoodleOverlay id={id} data={mediaData} />;

  // 修剪模式：修剪面板取代平时的功能区和生成面板
  if (trimming) return <TrimOverlay id={id} data={data} />;

  // 选帧模式：选帧面板取代平时的功能区和生成面板
  if (framePicking) return <FrameOverlay id={id} data={data} />;

  return (
    <>
      {inspection.panel}
      {toolbarMode !== "hidden" && (
        <NodeToolbar
          isVisible
          position={Position.Top}
          offset={TITLE_ROW_HEIGHT * zoom + TOOLBAR_GAP}
        >
          <motion.div
            initial={{ opacity: 0, y: TOOLBAR_RISE }}
            animate={{ opacity: fade.opacity, y: 0 }}
            exit={{ ...exit, y: TOOLBAR_RISE }}
            transition={{ duration: DURATION.base, ease: EASE_OUT }}
            style={{ pointerEvents: fade.pointerEvents }}
          >
            <NodeActionBar
              config={toolbarConfig}
              label={label}
              gate={gate}
              onAction={{
                ...onAction,
                ...pluginButtons.handlers,
                ...(inspection.action ? { [inspection.action.id]: inspection.open } : {}),
              }}
              onTail={onTail}
              libraryDisabledReason={library?.disabledReason}
              onGridPick={startGridSplit}
              leading={
                toolbarExtra?.({ id, data }) ??
                (hasEpisodeUsage && data.character ? (
                  <CharacterEpisodeUsage id={id} character={data.character} />
                ) : null)
              }
              extra={
                filing && filingImage ? (
                  <>
                    <ChromeTooltip label={filingStatus ? "查看人像备案" : "备案虚拟人像"}>
                      <ChromeButton
                        aria-label={filingStatus ? `查看人像备案，${filingStatus}` : "备案虚拟人像"}
                        aria-haspopup="dialog"
                        onClick={() =>
                          filingStatus
                            ? filing.show(filingImage)
                            : filing.start({ ids: [filingImage] })
                        }
                      >
                        <ScanFace />
                        {filingStatus && (
                          <span
                            className={
                              summary === "active" ? "text-status-success text-xs" : "text-xs"
                            }
                          >
                            {filingStatus}
                          </span>
                        )}
                      </ChromeButton>
                    </ChromeTooltip>
                    {importedRelations && <ImportedRelationDetails relations={importedRelations} />}
                  </>
                ) : importedRelations ? (
                  <ImportedRelationDetails relations={importedRelations} />
                ) : undefined
              }
            />
          </motion.div>
        </NodeToolbar>
      )}
      {/* 选择器自己用 Portal 渲染，放在功能区外面，功能区淡出、卸载时不会带走它 */}
      <FolderPickerDialog
        open={pickingFolder}
        onOpenChange={setPickingFolder}
        title="加入资产库"
        confirmLabel="加入"
        assetName={data.fileName ?? ""}
        onConfirm={confirmAddToLibrary}
      />
      {vocalSource && (
        <VocalSeparationDialog
          id={id}
          data={data}
          source={vocalSource}
          onClose={() => setVocalSource(null)}
        />
      )}
      {/* 扩图出来的节点提示词是固定的，参考图只有合成图，没有可调的东西，不摆生成面板 */}
      {children && !data.uploaded && !data.outpaintFrom && data.kind !== "director" && (
        <NodeToolbar isVisible position={Position.Bottom} offset={PANEL_OFFSET}>
          <motion.div
            initial={{ opacity: 0, y: -6, scale: 0.985 }}
            animate={{ opacity: fade.opacity, y: 0, scale: 1 }}
            exit={exit}
            transition={{ duration: DURATION.base, ease: EASE_OUT }}
            style={{ translate: `${shift}px 0`, pointerEvents: fade.pointerEvents }}
          >
            {children(width)}
          </motion.div>
        </NodeToolbar>
      )}
    </>
  );
}
