import { useCallback, useEffect, useState } from "react";
import { ScanFace } from "lucide-react";

import { checkGenerationFiling } from "@/api/generation-task";
import { Button } from "@/components/ui/button";
import { filingChannelLabel } from "@/components/virtual-human/filing-channel-picker";
import { HumanPickerDialog } from "@/components/virtual-human/human-picker-dialog";
import type { TaskNodeModel } from "@/hooks/use-task-node";
import { isCanvasFilingRequired } from "@/utils/virtual-human/canvas-filing";
import { useCanvasFiling } from "./canvas-filing";

const labels: Record<string, string> = {
  checking: "检查中…",
  missing: "当前渠道未备案",
  pending: "备案中",
  failed: "备案失败",
  unavailable: "图片不可备案",
  target_changed: "备案目标已变更",
};

/** 核对当前引用和渠道，忽略上一组引用返回的备案状态。 */
export function useVideoFiling(
  modelKey: string | undefined,
  images: TaskNodeModel["filingImages"],
  required: string[],
) {
  const canvasFiling = useCanvasFiling();
  const ids = [...new Set(images.map((image) => image.id))].join(",");
  const [version, setVersion] = useState(0);
  const [result, setResult] = useState<{
    key: string;
    check?: Awaited<ReturnType<typeof checkGenerationFiling>>;
  }>();
  const key = JSON.stringify([modelKey, ids, version]);
  const reload = useCallback(() => setVersion((value) => value + 1), []);
  useEffect(() => {
    if (!canvasFiling || !ids) return;
    const referenced = new Set(ids.split(","));
    return canvasFiling.subscribeStatusChanged((changed) => {
      if ([...changed].some((id) => referenced.has(id))) reload();
    });
  }, [canvasFiling, ids, reload]);
  useEffect(() => {
    if (!modelKey) return;
    let active = true;
    let timer: number | undefined;
    const check = async () => {
      try {
        const data = await checkGenerationFiling(modelKey, ids ? ids.split(",") : []);
        if (!active) return;
        setResult({ key, check: data });
        if (data.images.some((image) => image.state === "pending"))
          timer = window.setTimeout(() => void check(), 3000);
      } catch {
        if (active) setResult({ key });
      }
    };
    void check();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [ids, key, modelKey]);

  const loaded = result?.key === key;
  const check = loaded ? result.check : undefined;
  const blocking = images.find(
    (image) =>
      isCanvasFilingRequired(image, required) &&
      check?.images.find((item) => item.asset_id === image.id)?.state !== "active",
  );
  const reason =
    blocking &&
    (!loaded
      ? "正在检查参考图备案"
      : !check
        ? "无法检查备案状态"
        : !check.supported
          ? "当前模型渠道不支持备案引用"
          : `${blocking.label ?? "参考图"}尚未在当前渠道备案可用`);
  return { check, reason, reload, checkFailed: loaded && !check };
}

export function VideoFiling({
  vm,
  required,
  filing,
  disabled,
}: {
  vm: TaskNodeModel;
  required: string[];
  filing: ReturnType<typeof useVideoFiling>;
  disabled: boolean;
}) {
  const [picker, setPicker] = useState(false);
  const canvasFiling = useCanvasFiling();
  const check = filing.check;
  if (!check?.supported && !filing.reason && !filing.checkFailed) return null;

  return (
    <div className="nodrag nopan space-y-1 text-xs" aria-label="参考图备案">
      {check?.supported && (
        <div className="text-muted-foreground flex flex-wrap items-center justify-between gap-1">
          <span>{filingChannelLabel(check.site, check.channel)}</span>
          <Button size="xs" variant="ghost" disabled={disabled} onClick={() => setPicker(true)}>
            <ScanFace /> 从真人库选择
          </Button>
        </div>
      )}
      {vm.filingImages.map((image, index) => {
        const state = check?.images.find((item) => item.asset_id === image.id)?.state;
        const isRequired = isCanvasFilingRequired(image, required);
        if (!check?.supported && !isRequired) return null;
        return (
          <div
            key={`${image.key}:${image.id}`}
            className="flex min-h-8 flex-wrap items-center gap-x-2"
          >
            <span className="max-w-40 truncate" title={image.label}>
              {image.label ?? `参考图 ${index + 1}`}
            </span>
            <span
              role="status"
              className={state === "active" ? "text-status-success" : "text-muted-foreground"}
            >
              {state === "active"
                ? "已备案"
                : isRequired || state !== "missing"
                  ? labels[state ?? "checking"]
                  : "普通参考图"}
            </span>
            <Button
              size="xs"
              variant="ghost"
              aria-pressed={isRequired}
              disabled={disabled}
              onClick={() => vm.setFilingRequired(image, !isRequired)}
            >
              {isRequired ? "已要求备案" : "要求备案"}
            </Button>
            {canvasFiling && check?.supported && state === "missing" && (
              <Button
                size="xs"
                variant="ghost"
                disabled={disabled}
                onClick={() =>
                  canvasFiling.start({
                    ids: [image.id],
                    channel: check.channel,
                    modelKey: vm.modelKey,
                    onAccepted: () => {
                      vm.setFilingRequired(image, true);
                      filing.reload();
                    },
                  })
                }
              >
                去备案
              </Button>
            )}
            {canvasFiling &&
              (state === "pending" || state === "failed" || state === "target_changed") && (
                <Button size="xs" variant="ghost" onClick={() => canvasFiling.show(image.id)}>
                  备案记录
                </Button>
              )}
          </div>
        );
      })}
      {filing.checkFailed && (
        <Button size="xs" variant="ghost" onClick={filing.reload}>
          重新检查
        </Button>
      )}
      <HumanPickerDialog
        open={picker && !!check?.supported}
        channel={check?.channel}
        pickImage
        onOpenChange={setPicker}
        onConfirm={(assets) => {
          const asset = assets[0];
          if (!asset) return;
          if (vm.op !== "omni" && vm.caps?.ops?.includes("omni")) vm.setOp("omni");
          vm.addRef(
            "images",
            asset.id,
            { url: asset.url, fileName: asset.fileName ?? "真人图片", mediaType: "image" },
            true,
          );
        }}
      />
    </div>
  );
}
