import { createElement, useEffect, useLayoutEffect, useRef, useState } from "react";
import { NodeToolbar, Position, useReactFlow, useStore } from "@xyflow/react";
import { ChevronDown, LoaderCircle, Undo2, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { readAssetBlob, uploadAsset } from "@/api/asset";
import { getPluginBundle, listPluginContributions } from "@/api/product-plugins";
import type { PluginBundle, PluginContribution, PluginControl } from "@/api/product-plugins/type";
import {
  ChromeButton,
  ChromePill,
  ChromeSeparator,
  IMAGE_EDIT_PRIMARY_CLASS,
  IMAGE_EDIT_TOOL_CLASS,
  IMAGE_EDIT_TOOLBAR_CLASS,
} from "@/components/canvas/chrome/chrome";
import { useCanvasEditor } from "@/components/canvas-editor/editor-api";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useImageSize } from "@/hooks/use-image-size";
import { cn } from "@/lib/utils";
import type { CanvasEdge, CanvasNodeData, FlowNode } from "@/types";
import { canReplaceImage, isImageAsset, replaceImagePatch } from "@/utils/canvas/fill-upload";
import { isGroupNode } from "@/utils/canvas/group";
import { uploadRunner } from "@/utils/canvas/upload-runner";
import { ApiError } from "@/utils/requests/request";
import { pluginIcon, pluginKey } from "./actions";
import { CustomPluginDialog } from "./custom-dialog";
import { prepareCustomImage, readCustomImageResult } from "./custom-result";
import { PluginDialogPreview, PluginEditorDialog } from "./dialog";
import { renderPluginImage } from "./image";
import { buildPluginImageFileOutput, buildPluginImageOutput } from "./output";
import { FULL_CROP, readPluginResult, type Crop, type ImageTransform } from "./result";
import { createPluginRuntime } from "./runtime";
import { VideoEditor } from "./video-editor";
import { PluginSelection } from "./selection";

function PluginControlButton({
  control,
  disabled,
  running,
  dialog = false,
  invoke,
}: {
  control: PluginControl;
  disabled: boolean;
  running: boolean;
  dialog?: boolean;
  invoke: (event: string, value?: string) => void;
}) {
  const { t } = useTranslation("canvas");
  const label = running ? t("productPlugins.processing") : control.label;
  const Icon = pluginIcon(control.icon);
  const primary = isPrimaryControl(control);
  const content = (
    <>
      {running ? (
        <LoaderCircle className="animate-spin" aria-hidden />
      ) : (
        Icon && createElement(Icon)
      )}
      <span
        className={Icon && !primary && !running && !dialog ? "max-md:hidden" : undefined}
        role={running ? "status" : undefined}
      >
        {label}
      </span>
    </>
  );
  if (control.type === "button") {
    return (
      <ChromeButton
        aria-label={label}
        title={control.label}
        className={cn(
          primary ? IMAGE_EDIT_PRIMARY_CLASS : IMAGE_EDIT_TOOL_CLASS,
          dialog && "h-10 w-full rounded-lg",
          dialog && !primary && "bg-chrome-hover justify-start",
        )}
        disabled={disabled}
        onClick={() => invoke(control.event)}
      >
        {content}
      </ChromeButton>
    );
  }
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger
        disabled={disabled}
        render={
          <ChromeButton
            aria-label={label}
            title={control.label}
            className={cn(
              IMAGE_EDIT_TOOL_CLASS,
              dialog && "bg-chrome-hover h-10 w-full justify-start rounded-lg",
            )}
          />
        }
      >
        {content}
        {!running && <ChevronDown className="size-3.5! opacity-60" />}
      </DropdownMenuTrigger>
      <DropdownMenuContent sideOffset={8}>
        {control.options.map((option) => (
          <DropdownMenuItem key={option} onClick={() => invoke(control.event, option)}>
            {option}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function isPrimaryControl(control: PluginControl) {
  return control.type === "button" && control.primary === true;
}

export function PluginToolbar({
  id,
  data,
  entry,
  close,
}: {
  id: string;
  data: CanvasNodeData & { src: string; assetId: string };
  entry: PluginContribution;
  close: () => void;
}) {
  const { t } = useTranslation("canvas");
  const editor = useCanvasEditor();
  const flow = useReactFlow<FlowNode, CanvasEdge>();
  const natural = useImageSize(data.kind === "image" ? data.src : null);
  const zoom = useStore((state) => state.transform[2]);
  const [loadedSession, setLoadedSession] = useState<{
    bundle: PluginBundle;
    signal: AbortSignal;
  }>();
  const bundle = loadedSession?.bundle;
  const [dialogOpen, setDialogOpen] = useState(true);
  const customMode = bundle?.panel.layout === "custom";
  const dialogMode = bundle?.panel.layout === "dialog" || customMode;
  const runtime = useRef<ReturnType<typeof createPluginRuntime> | null>(null);
  const session = useRef<AbortController | null>(null);
  const [source] = useState(() => ({ src: data.src, assetId: data.assetId }));
  const [activeEvent, setActiveEvent] = useState<string | null>(null);
  const invoking = useRef(false);
  const busy = activeEvent !== null;
  const [draft, setDraft] = useState<ImageTransform>({ crop: FULL_CROP, rotation: 0 });
  const [undo, setUndo] = useState<ImageTransform[]>([]);
  const closeRef = useRef(close);
  useLayoutEffect(() => {
    closeRef.current = close;
  }, [close]);
  const { pluginId, version, permissions } = entry.manifest;

  useLayoutEffect(() => {
    const controller = new AbortController();
    session.current = controller;
    void (async () => {
      try {
        const loaded = await getPluginBundle(pluginId, version);
        controller.signal.throwIfAborted();
        if (loaded.digest !== entry.digest) throw new Error("Plugin version changed");
        if (loaded.panel.layout !== "custom") {
          const worker = createPluginRuntime(loaded);
          runtime.current = worker;
          await worker.invoke();
        }
        controller.signal.throwIfAborted();
        setLoadedSession({ bundle: loaded, signal: controller.signal });
      } catch {
        if (!controller.signal.aborted) {
          toast.error(t("productPlugins.failed"));
          closeRef.current();
        }
      }
    })();
    return () => {
      controller.abort();
      runtime.current?.close();
      runtime.current = null;
    };
  }, [entry.digest, pluginId, version, t]);

  useEffect(() => {
    if (dialogMode) return;
    const onEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeRef.current();
    };
    document.addEventListener("keydown", onEscape);
    return () => document.removeEventListener("keydown", onEscape);
  }, [dialogMode]);

  const closeEditor = () => {
    if (dialogMode) {
      session.current?.abort();
      setDialogOpen(false);
    } else {
      closeRef.current();
    }
  };

  const remember = () => setUndo((past) => [...past.slice(-29), draft]);

  const liveSource = (signal: AbortSignal) => {
    signal.throwIfAborted();
    const node = flow.getNode(id);
    if (
      editor.readOnly ||
      !node ||
      isGroupNode(node) ||
      !node.selected ||
      node.data.src !== source.src ||
      node.data.assetId !== source.assetId ||
      (data.kind === "video"
        ? node.data.kind !== "video" ||
          node.data.status === "running" ||
          node.data.uploadProgress !== undefined
        : !canReplaceImage(node.data))
    )
      throw new Error(t("productPlugins.sourceChanged"));
    return node;
  };
  const verify = async (signal: AbortSignal) => {
    liveSource(signal);
    const active = await listPluginContributions().catch(() => {
      throw new Error(t("productPlugins.verifyFailed"));
    });
    if (!active.some((item) => pluginKey(item) === pluginKey(entry)))
      throw new Error(t("productPlugins.sourceChanged"));
    return liveSource(signal);
  };

  /** 插件 UI 只能读取本次选中的素材。 */
  const loadCustomSource = async (signal: AbortSignal) => {
    await verify(signal);
    const blob = await readAssetBlob(source.assetId, signal);
    await verify(signal);
    return blob;
  };

  /** 自定义 UI 交给宿主的是已编码的图片与操作意图。 */
  const commitCustomResult = async (value: unknown) => {
    const signal = session.current?.signal;
    if (!signal || signal.aborted || invoking.current) throw new Error(t("productPlugins.failed"));
    invoking.current = true;
    try {
      const result = readCustomImageResult(value, permissions);
      const before = await verify(signal);
      if (result.type === "update-node") {
        editor.history.record();
        flow.updateNodeData(before.id, { label: result.label });
      } else {
        const { file, aspect } = await prepareCustomImage(result.image, signal);
        const node = await verify(signal);
        if (result.type === "create-node") {
          const plan = buildPluginImageFileOutput({
            source: node,
            nodes: flow.getNodes(),
            aspect,
            fileName: file.name,
            intent: result,
          });
          editor.history.record();
          flow.setNodes((nodes) => [...nodes, plan.node]);
          const edge = plan.edge;
          if (edge) flow.setEdges((edges) => [...edges, edge]);
          void uploadRunner.prepare(
            plan.node.id,
            async () => file,
            (nodeId, patch) => flow.updateNodeData(nodeId, patch),
          );
        } else {
          const asset = await uploadAsset(file, { signal });
          if (!isImageAsset(asset)) throw new Error(t("productPlugins.failed"));
          const current = await verify(signal);
          editor.history.record();
          flow.updateNodeData(current.id, {
            ...replaceImagePatch(current.data, asset),
            ...(result.label ? { label: result.label } : {}),
          });
        }
      }
      closeEditor();
    } catch {
      throw new Error(t("productPlugins.failed"));
    } finally {
      invoking.current = false;
    }
  };

  const invoke = async (event: string, value?: string) => {
    const signal = session.current?.signal;
    if (!signal || !runtime.current || !natural || invoking.current) return;
    invoking.current = true;
    setActiveEvent(event);
    try {
      const result = readPluginResult(
        await runtime.current.invoke({
          event,
          value,
          ...draft,
          image: { width: natural.w, height: natural.h },
        }),
        permissions,
      );
      if (!result) return;
      if (result.type === "preview") {
        signal.throwIfAborted();
        remember();
        setDraft(result);
        return;
      }
      const before = await verify(signal);
      if (result.type === "update-node") {
        editor.history.record();
        flow.updateNodeData(before.id, { label: result.label });
      } else if (result.type === "create-node") {
        const { node, edge } = buildPluginImageOutput({
          source: before,
          nodes: flow.getNodes(),
          intent: result,
          image: { width: natural.w, height: natural.h },
        });
        editor.history.record();
        flow.setNodes((nodes) => [...nodes, node]);
        if (edge) flow.setEdges((edges) => [...edges, edge]);
        void uploadRunner.prepare(
          node.id,
          (uploadSignal) => renderPluginImage(source.src, result, uploadSignal),
          (nodeId, patch) => flow.updateNodeData(nodeId, patch),
        );
      } else {
        const output = await renderPluginImage(source.src, result, signal);
        await verify(signal);
        const asset = await uploadAsset(output, { signal });
        if (!isImageAsset(asset)) throw new Error("Unexpected uploaded asset type");
        const node = await verify(signal);
        editor.history.record();
        flow.updateNodeData(id, {
          ...replaceImagePatch(node.data, asset),
          ...(result.label ? { label: result.label } : {}),
        });
      }
      closeEditor();
    } catch (error) {
      if (signal.aborted) return;
      if (!(error instanceof ApiError)) {
        const knownMessages = [t("productPlugins.sourceChanged"), t("productPlugins.verifyFailed")];
        toast.error(
          error instanceof Error && knownMessages.includes(error.message)
            ? error.message
            : t("productPlugins.failed"),
        );
      }
    } finally {
      invoking.current = false;
      if (!signal.aborted) setActiveEvent(null);
    }
  };

  function changeCrop(crop: Crop) {
    setDraft((current) => ({ ...current, crop }));
  }

  const title = entry.manifest.contributions[0]?.label ?? entry.manifest.title;
  const controls = bundle?.panel.controls ?? [];
  const tools = controls.filter((control) => !isPrimaryControl(control));
  const primaryControls = controls.filter(isPrimaryControl);
  const renderControl = (control: PluginControl) => (
    <PluginControlButton
      key={control.event}
      control={control}
      disabled={busy || !natural}
      running={activeEvent === control.event}
      dialog={dialogMode}
      invoke={(event, value) => void invoke(event, value)}
    />
  );
  const undoLast = () => {
    setDraft(undo[undo.length - 1]);
    setUndo(undo.slice(0, -1));
  };

  if (bundle && data.kind === "video" && loadedSession) {
    return (
      <VideoEditor
        bundle={bundle}
        nodeId={id}
        assetId={source.assetId}
        label={data.label}
        signal={loadedSession.signal}
        open={dialogOpen}
        close={closeEditor}
        closed={close}
        verify={verify}
        load={loadCustomSource}
        invoke={(event) => runtime.current!.invoke(event)}
      />
    );
  }
  if (customMode && bundle) {
    return (
      <CustomPluginDialog
        bundle={bundle}
        open={dialogOpen}
        loadSource={loadCustomSource}
        onCommit={commitCustomResult}
        onClose={closeEditor}
        onClosed={close}
      />
    );
  }

  if (dialogMode) {
    return (
      <PluginEditorDialog
        title={title}
        open={dialogOpen}
        onClose={closeEditor}
        onClosed={close}
        preview={
          natural ? (
            <PluginDialogPreview
              src={source.src}
              natural={natural}
              draft={draft}
              selection={!!bundle?.panel.selection}
              busy={busy}
              onStart={remember}
              onChange={changeCrop}
            />
          ) : (
            <img src={source.src} alt="" className="size-full object-contain" />
          )
        }
        controls={
          <>
            {tools.map(renderControl)}
            {bundle?.panel.selection && (
              <ChromeButton
                aria-label={t("productPlugins.undo")}
                disabled={!undo.length || busy}
                onClick={undoLast}
                className="h-10 w-full justify-start rounded-lg"
              >
                <Undo2 />
                {t("productPlugins.undo")}
              </ChromeButton>
            )}
          </>
        }
        footer={primaryControls.map(renderControl)}
      />
    );
  }

  return (
    <>
      {bundle?.panel.selection && (
        <PluginSelection
          id={id}
          draft={draft}
          src={source.src}
          disabled={busy}
          onStart={remember}
          onChange={changeCrop}
        />
      )}
      <NodeToolbar isVisible position={Position.Top} offset={28 * zoom + 16}>
        <ChromePill
          role="toolbar"
          aria-label={title}
          className={cn(
            IMAGE_EDIT_TOOLBAR_CLASS,
            "canvas-overlay-interactive overflow-x-auto [scrollbar-width:none]",
          )}
          aria-busy={busy || !bundle}
        >
          <ChromeButton
            aria-label={t("productPlugins.close")}
            title={t("productPlugins.close")}
            onClick={close}
            className={IMAGE_EDIT_TOOL_CLASS}
          >
            <X />
            <span className="max-w-36 truncate max-md:hidden">{title}</span>
          </ChromeButton>
          <ChromeSeparator />
          {!bundle && (
            <span className="px-2 whitespace-nowrap" role="status">
              {t("productPlugins.loading")}
            </span>
          )}
          {tools.map(renderControl)}
          {bundle?.panel.selection && (
            <>
              {tools.length > 0 && <ChromeSeparator />}
              <ChromeButton
                aria-label={t("productPlugins.undo")}
                title={t("productPlugins.undo")}
                disabled={!undo.length || busy}
                onClick={undoLast}
              >
                <Undo2 />
              </ChromeButton>
            </>
          )}
          {primaryControls.length > 0 && (tools.length > 0 || bundle?.panel.selection) && (
            <ChromeSeparator />
          )}
          {primaryControls.map(renderControl)}
        </ChromePill>
      </NodeToolbar>
    </>
  );
}
