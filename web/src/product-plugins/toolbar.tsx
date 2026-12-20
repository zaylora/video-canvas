import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { NodeToolbar, Position, useReactFlow, useStore } from "@xyflow/react";
import { ChevronDown, LoaderCircle, Puzzle, Undo2, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { uploadAsset } from "@/api/asset";
import { getPluginBundle, listPluginContributions } from "@/api/product-plugins";
import type { PluginBundle, PluginContribution, PluginControl } from "@/api/product-plugins/type";
import { ChromeButton, ChromePill } from "@/components/canvas/chrome/chrome";
import { useCanvasEditor } from "@/components/canvas-editor/editor-api";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useImageSize } from "@/hooks/use-image-size";
import type { CanvasEdge, CanvasNodeData, FlowNode } from "@/types";
import { canReplaceImage, isImageAsset, replaceImagePatch } from "@/utils/canvas/fill-upload";
import { isGroupNode } from "@/utils/canvas/group";
import { uploadRunner } from "@/utils/canvas/upload-runner";
import { ApiError } from "@/utils/requests/request";
import { renderPluginImage } from "./image";
import { buildPluginImageOutput } from "./output";
import { FULL_CROP, readPluginResult, type Crop, type ImageTransform } from "./result";
import { createPluginRuntime } from "./runtime";
import { PluginSelection } from "./selection";

export const pluginKey = (item: PluginContribution) =>
  `${item.manifest.pluginId}/${item.digest}/${item.revision}`;

export function PluginMenu({
  entries,
  onPick,
}: {
  entries: PluginContribution[];
  onPick: (item: PluginContribution) => void;
}) {
  const { t } = useTranslation("canvas");
  if (!entries.length) return null;
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger render={<ChromeButton aria-label={t("productPlugins.menu")} />}>
        <Puzzle />
        <span className="max-md:hidden">{t("productPlugins.menu")}</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent sideOffset={8}>
        {entries.map((item) => {
          const action = item.manifest.contributions[0];
          return (
            <DropdownMenuItem key={pluginKey(item)} onClick={() => onPick(item)}>
              {action?.label}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function PluginControlButton({
  control,
  disabled,
  running,
  invoke,
}: {
  control: PluginControl;
  disabled: boolean;
  running: boolean;
  invoke: (event: string, value?: string) => void;
}) {
  const { t } = useTranslation("canvas");
  const label = running ? t("productPlugins.processing") : control.label;
  if (control.type === "button") {
    return (
      <ChromeButton
        variant={control.primary ? "primary" : "ghost"}
        className="w-auto px-2.5 text-xs"
        disabled={disabled}
        onClick={() => invoke(control.event)}
      >
        {running && <LoaderCircle className="animate-spin" aria-hidden />}
        <span role={running ? "status" : undefined}>{label}</span>
      </ChromeButton>
    );
  }
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger disabled={disabled} render={<ChromeButton className="text-xs" />}>
        <span role={running ? "status" : undefined}>{label}</span>
        {running ? (
          <LoaderCircle className="animate-spin" aria-hidden />
        ) : (
          <ChevronDown className="size-3 opacity-60" />
        )}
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
  const natural = useImageSize(data.src);
  const zoom = useStore((state) => state.transform[2]);
  const [bundle, setBundle] = useState<PluginBundle | null>(null);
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
        const worker = createPluginRuntime(loaded);
        runtime.current = worker;
        await worker.invoke();
        controller.signal.throwIfAborted();
        setBundle(loaded);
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
    const onEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeRef.current();
    };
    document.addEventListener("keydown", onEscape);
    return () => document.removeEventListener("keydown", onEscape);
  }, []);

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
      !canReplaceImage(node.data)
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
      closeRef.current();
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
          className="canvas-overlay-interactive max-w-[min(92vw,800px)] overflow-x-auto"
          aria-busy={busy || !bundle}
        >
          {!bundle && (
            <span className="px-2 text-xs" role="status">
              {t("productPlugins.loading")}
            </span>
          )}
          {bundle?.panel.controls.map((control) => (
            <PluginControlButton
              key={control.event}
              control={control}
              disabled={busy || !natural}
              running={activeEvent === control.event}
              invoke={(event, value) => void invoke(event, value)}
            />
          ))}
          {bundle?.panel.selection && (
            <ChromeButton
              aria-label={t("productPlugins.undo")}
              disabled={!undo.length || busy}
              onClick={() => {
                setDraft(undo[undo.length - 1]);
                setUndo(undo.slice(0, -1));
              }}
            >
              <Undo2 />
            </ChromeButton>
          )}
          <ChromeButton aria-label={t("productPlugins.close")} onClick={close}>
            <X />
          </ChromeButton>
        </ChromePill>
      </NodeToolbar>
    </>
  );
}
