import { useEffect, useRef, useState } from "react";
import { NodeToolbar, Position, useReactFlow } from "@xyflow/react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { uploadAsset } from "@/api/asset";
import type { PluginBundle } from "@/api/product-plugins/type";
import type { VideoEvent, VideoMetadata } from "@/api/product-plugins/video-type";
import { useCanvasEditor } from "@/components/canvas-editor/editor-api";
import { ChromePill, ChromeButton } from "@/components/canvas/chrome/chrome";
import { Button } from "@/components/ui/button";
import type { CanvasEdge, CanvasNode, FlowNode } from "@/types";
import { appendOutput } from "@/utils/canvas/outputs";
import { uploadRunner } from "@/utils/canvas/upload-runner";
import { canStageFrame } from "@/utils/canvas/frame";
import { TRIM_MIN_GAP } from "@/utils/canvas/trim";
import { CustomPluginDialog } from "./custom-dialog";
import { PluginEditorDialog } from "./dialog";
import { buildPluginImageFileOutput } from "./output";
import { prepareVideoOutput, probeVideo, readVideoResult, videoRequest } from "./video";

type Props = {
  bundle: PluginBundle;
  nodeId: string;
  assetId: string;
  label: string;
  signal: AbortSignal;
  open: boolean;
  close: () => void;
  closed: () => void;
  verify: (signal: AbortSignal) => Promise<CanvasNode>;
  load: (signal: AbortSignal) => Promise<Blob>;
  invoke: (event: VideoEvent) => Promise<unknown>;
};
type Source = { blob: Blob; url: string; meta: VideoMetadata };

export function VideoEditor(props: Props) {
  const { t } = useTranslation("canvas");
  const { signal } = props;
  const [source, setSource] = useState<Source>();
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useState(0);
  const loader = useRef(props.load);
  useEffect(() => {
    loader.current = props.load;
  }, [props.load]);
  useEffect(() => {
    const controller = new AbortController();
    const stop = () => controller.abort();
    signal.addEventListener("abort", stop);
    let url: string | undefined;
    void (async () => {
      try {
        const blob = await loader.current(controller.signal);
        const meta = await probeVideo(blob, controller.signal);
        controller.signal.throwIfAborted();
        url = URL.createObjectURL(blob);
        setSource({ blob, meta, url });
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    })();
    return () => {
      signal.removeEventListener("abort", stop);
      stop();
      if (url) URL.revokeObjectURL(url);
    };
  }, [signal, attempt]);
  if (source) return <VideoSession {...props} source={source} />;
  return (
    <NodeToolbar isVisible position={Position.Top} offset={44}>
      <ChromePill>
        <span role="status" className="px-3">
          {t(failed ? "productPlugins.failed" : "productPlugins.loading")}
        </span>
        {failed && (
          <ChromeButton
            onClick={() => {
              setFailed(false);
              retry(attempt + 1);
            }}
          >
            {t("productPlugins.video.retry")}
          </ChromeButton>
        )}
        <ChromeButton aria-label={t("productPlugins.close")} onClick={props.closed}>
          ×
        </ChromeButton>
      </ChromePill>
    </NodeToolbar>
  );
}

function VideoSession({
  source,
  bundle,
  signal,
  verify,
  invoke,
  open,
  close,
  closed,
  nodeId,
  assetId,
  label,
}: Props & { source: Source }) {
  const { t } = useTranslation("canvas");
  const editor = useCanvasEditor();
  const flow = useReactFlow<FlowNode, CanvasEdge>();
  const { permissions } = bundle.manifest;
  const { meta, url, blob } = source;
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<number>();
  const [start, setStart] = useState(0);
  const [end, setEnd] = useState(meta.duration);
  const [time, setTime] = useState(0);
  const [keepAudio, setKeepAudio] = useState(!!meta.hasAudio);
  const [times, setTimes] = useState<number[]>([]);
  const player = useRef<HTMLVideoElement>(null);
  const [thumbs, setThumbs] = useState<string[]>([]);
  const trim = permissions.includes("canvas.video.trim");
  const frames = permissions.includes("canvas.video.frame");
  const custom = bundle.panel.layout === "custom";
  const toolbar = bundle.panel.layout === "toolbar";
  const title = bundle.manifest.contributions[0].label;
  const thumbnails = permissions.includes("canvas.video.thumbnails");
  useEffect(() => {
    if (custom || !thumbnails) return;
    const controller = new AbortController();
    let urls: string[] = [];
    void videoRequest(
      "thumbnails",
      { count: 12 },
      blob,
      meta,
      permissions,
      controller.signal,
      () => {},
    )
      .then((value) => {
        if (Array.isArray(value) && !controller.signal.aborted) {
          urls = value.map((file) => URL.createObjectURL(file));
          setThumbs(urls);
        }
      })
      .catch(() => setThumbs([]));
    return () => {
      controller.abort();
      urls.forEach((src) => URL.revokeObjectURL(src));
    };
  }, [blob, meta, permissions, custom, thumbnails]);
  const request = async (method: string, input: unknown, report: (ratio: number) => void) => {
    await verify(signal);
    const value = await videoRequest(method, input, blob, meta, permissions, signal, report);
    await verify(signal);
    return value;
  };
  const commit = async (value: unknown) => {
    const results = readVideoResult(value, permissions);
    const first = results[0];
    const before = await verify(signal);
    if (first.type === "update-node") {
      editor.history.record();
      flow.updateNodeData(before.id, { label: first.label });
    } else if (first.type === "replace-node") {
      const { file, aspect } = await prepareVideoOutput(first, signal);
      await verify(signal);
      const asset = await uploadAsset(file, { signal });
      if (asset.kind !== "video") throw new Error("Invalid media");
      const node = await verify(signal);
      editor.history.record();
      flow.updateNodeData(node.id, {
        ...videoVersion(node, asset.id, asset.url),
        mediaAspect: aspect,
        status: "done",
        error: null,
        ...(first.label ? { label: first.label } : {}),
        ...(node.data.uploaded ? { fileName: file.name } : {}),
      });
    } else {
      const prepared = [];
      for (const intent of results) {
        if (intent.type !== "create-node") throw new Error("Invalid batch");
        prepared.push({ intent, ...(await prepareVideoOutput(intent, signal)) });
      }
      const current = await verify(signal);
      const taken = flow.getNodes();
      const plans = prepared.map(({ intent, aspect, file }) => {
        const plan = buildPluginImageFileOutput({
          source: current,
          nodes: taken,
          kind: intent.mediaType,
          aspect,
          fileName: file.name,
          intent,
        });
        taken.push(plan.node);
        return { ...plan, file };
      });
      editor.history.record();
      flow.setNodes((nodes) => [...nodes, ...plans.map((plan) => plan.node)]);
      flow.setEdges((edges) => [
        ...edges,
        ...plans.flatMap((plan) => (plan.edge ? [plan.edge] : [])),
      ]);
      for (const { node, file } of plans)
        void uploadRunner.prepare(
          node.id,
          async () => file,
          (id, patch) => flow.updateNodeData(id, patch),
        );
    }
    close();
  };
  if (custom)
    return (
      <CustomPluginDialog
        bundle={bundle}
        open={open}
        onClose={close}
        onClosed={closed}
        onCommit={commit}
        loadSource={async () => blob}
        onVideo={request}
        context={{
          mediaType: "video",
          readOnly: false,
          ...(permissions.includes("canvas.video.metadata") ? meta : {}),
          ...(permissions.includes("canvas.selection.read") ? { nodeId, assetId, label } : {}),
        }}
      />
    );

  function seek(next: number) {
    if (player.current) player.current.currentTime = next;
    setTime(next);
  }
  async function run(event: string, value?: string) {
    if (busy || signal.aborted) return;
    setBusy(true);
    player.current?.pause();
    try {
      const command = await invoke({
        event,
        value,
        video: meta,
        start,
        end,
        time,
        keepAudio,
        times,
      });
      signal.throwIfAborted();
      if (command === null || command === undefined) return;
      if (typeof command !== "object" || !("type" in command)) throw new Error("Invalid command");
      if (command.type === "update-node") {
        await commit(command);
        return;
      }
      if (command.type !== "trim" && command.type !== "frame") throw new Error("Invalid command");
      const args = command as Record<string, unknown>;
      const allowed = [
        "type",
        "label",
        "linkFromSource",
        ...(command.type === "trim" ? ["replace"] : []),
      ];
      if (
        Object.keys(args).some((key) => !allowed.includes(key)) ||
        (args.replace !== undefined && typeof args.replace !== "boolean") ||
        (args.replace && args.linkFromSource !== undefined)
      )
        throw new Error("Invalid command");
      const options = { label: args.label, linkFromSource: args.linkFromSource };
      if (command.type === "trim") {
        setProgress(0);
        const video = await request("trim", { start, end, keepAudio }, (ratio) =>
          setProgress(Math.round(100 * ratio)),
        );
        if (args.replace === true)
          await commit({ type: "replace-node", mediaType: "video", video, label: args.label });
        else await commit({ type: "create-node", mediaType: "video", video, ...options });
      } else {
        const operations = [];
        for (const at of times.length ? times : [time]) {
          const image = await request("frame", { time: at }, () => {});
          operations.push({ type: "create-node", mediaType: "image", image, ...options });
        }
        await commit({ type: "batch", operations });
      }
    } catch {
      if (!signal.aborted) toast.error(t("productPlugins.failed"));
    } finally {
      if (!signal.aborted) {
        setBusy(false);
        setProgress(undefined);
      }
    }
  }
  const controls = (
    <fieldset disabled={busy} className="grid min-w-0 gap-3 text-sm tabular-nums">
      {trim && (
        <>
          <label>
            {t("productPlugins.video.start")} · {start.toFixed(2)}s
            <input
              className="block w-full"
              type="range"
              min={0}
              max={Math.max(0, end - TRIM_MIN_GAP)}
              step=".01"
              value={start}
              onChange={(e) => {
                setStart(+e.target.value);
                seek(+e.target.value);
              }}
            />
          </label>
          <label>
            {t("productPlugins.video.end")} · {end.toFixed(2)}s
            <input
              className="block w-full"
              type="range"
              min={Math.min(meta.duration, start + TRIM_MIN_GAP)}
              max={meta.duration}
              step=".01"
              value={end}
              onChange={(e) => {
                setEnd(+e.target.value);
                seek(+e.target.value);
              }}
            />
          </label>
          <label>
            <input
              type="checkbox"
              checked={keepAudio}
              disabled={!meta.hasAudio}
              onChange={(e) => setKeepAudio(e.target.checked)}
            />{" "}
            {t("productPlugins.video.audio")}
          </label>
        </>
      )}
      {frames && (
        <>
          <Button
            variant="outline"
            onClick={() => {
              const at = player.current?.currentTime ?? time;
              if (
                canStageFrame(
                  times.map((time) => ({ time })),
                  at,
                ).ok
              )
                setTimes([...times, at]);
              else toast(t("productPlugins.video.limit"));
            }}
          >
            {t("productPlugins.video.stage")}
          </Button>
          <div className="flex flex-wrap gap-1">
            {times.map((at) => (
              <Button
                key={at}
                size="sm"
                variant="outline"
                title={t("productPlugins.video.remove")}
                onClick={() => setTimes(times.filter((v) => v !== at))}
              >
                {at.toFixed(2)}s ×
              </Button>
            ))}
          </div>
        </>
      )}
      {bundle.panel.controls.map((control) =>
        control.type === "select" ? (
          <label key={control.event}>
            {control.label}
            <select
              className="bg-background w-full"
              defaultValue={control.default}
              onChange={(e) => void run(control.event, e.target.value)}
            >
              {control.options.map((option) => (
                <option key={option}>{option}</option>
              ))}
            </select>
          </label>
        ) : null,
      )}
    </fieldset>
  );
  const preview = (
    <div className="flex size-full flex-col justify-center gap-3">
      <video
        ref={player}
        controls
        playsInline
        src={url}
        className="min-h-0 w-full flex-1 object-contain"
        onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
      />
      <div className="relative">
        <div className="flex overflow-hidden rounded-md">
          {thumbs.map((src) => (
            <img key={src} src={src} className="h-10 min-w-0 flex-1 object-cover" alt="" />
          ))}
        </div>
        <input
          type="range"
          aria-label={t("productPlugins.video.time")}
          min={0}
          max={meta.duration}
          step={1 / (meta.frameRate ?? 30)}
          value={time}
          className="w-full"
          disabled={busy}
          onChange={(e) => seek(+e.target.value)}
        />
      </div>
    </div>
  );
  const actions = (
    <>
      {busy && (
        <span role="status">
          {progress === undefined
            ? t("productPlugins.processing")
            : t("productPlugins.video.encoding") + " " + progress + "%"}
        </span>
      )}
      {bundle.panel.controls.map((control) =>
        control.type === "button" ? (
          <Button
            key={control.event}
            className={toolbar ? "" : "w-full"}
            variant={control.primary ? "default" : "outline"}
            disabled={busy}
            onClick={() => void run(control.event)}
          >
            {control.label}
          </Button>
        ) : null,
      )}
    </>
  );
  if (toolbar)
    return (
      <NodeToolbar isVisible position={Position.Top} offset={44}>
        <div className="nodrag nopan nowheel bg-chrome ring-chrome-border max-h-[60vh] w-[min(90vw,420px)] space-y-2 overflow-auto rounded-2xl p-3 ring-1">
          <div className="h-32">{preview}</div>
          {controls}
          <div className="flex gap-2">
            <ChromeButton onClick={close} aria-label={t("productPlugins.close")}>
              ×
            </ChromeButton>
            {actions}
          </div>
        </div>
      </NodeToolbar>
    );
  return (
    <PluginEditorDialog
      title={title}
      open={open}
      onClose={close}
      onClosed={closed}
      preview={preview}
      controls={controls}
      footer={actions}
    />
  );
}

/** 视频替换保留原来的候选版本。 */
function videoVersion(node: CanvasNode, id: string, src: string) {
  return appendOutput(
    { ...node.data, mediaType: "video" },
    { id, assetId: id, src, mediaType: "video", createdAt: Date.now() },
  );
}
