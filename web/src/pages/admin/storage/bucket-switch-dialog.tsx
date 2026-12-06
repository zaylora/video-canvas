import { useEffect, useRef, useState, type ComponentProps } from "react";
import { toast } from "sonner";

import { confirmStorageSwitch, previewStorageSwitch } from "@/api/admin/storage/operations";
import type { StorageSwitchPreview } from "@/api/admin/storage/operations.d";
import { ConfirmDialog } from "@/components/admin-ui/confirm-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/admin-ui/dialog";
import { StorageUsageValue } from "@/components/storage-usage-value";
import { Button } from "@/components/ui/button";

import { BucketDependencies, BucketProbeSteps } from "./bucket-operations-values";

export interface BucketSwitchTarget {
  id: number;
  name: string;
  /** 回切按钮读取的切换版本，普通换桶不传。 */
  observedRevision?: number;
}

export function BucketSwitchDialog({
  target,
  onClose,
  onChanged,
  onCommitted,
  finalFocus,
}: {
  target: BucketSwitchTarget | null;
  onClose: () => void;
  onChanged: () => void;
  onCommitted?: () => void;
  finalFocus?: ComponentProps<typeof DialogContent>["finalFocus"];
}) {
  const inFlight = useRef(false);
  function begin() {
    if (inFlight.current) return false;
    inFlight.current = true;
    return true;
  }
  function end() {
    inFlight.current = false;
  }
  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open, event) => {
        if (open) return;
        if (inFlight.current) event.cancel();
        else onClose();
      }}
    >
      {target && (
        <SwitchContent
          key={`${target.id}:${target.observedRevision}`}
          {...{ target, onClose, onChanged, onCommitted, finalFocus, begin, end }}
        />
      )}
    </Dialog>
  );
}

function SwitchContent({
  target,
  onClose,
  onChanged,
  onCommitted,
  finalFocus,
  begin,
  end,
}: {
  target: BucketSwitchTarget;
  onClose: () => void;
  onChanged: () => void;
  onCommitted?: () => void;
  finalFocus?: ComponentProps<typeof DialogContent>["finalFocus"];
  begin: () => boolean;
  end: () => void;
}) {
  const [preview, setPreview] = useState<StorageSwitchPreview>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [expired, setExpired] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const action = target.observedRevision === undefined ? "切换" : "回切";

  useEffect(() => {
    if (!preview) return;
    const remaining = new Date(preview.expires_at).getTime() - Date.now();
    const timer = window.setTimeout(() => setExpired(true), Math.max(0, remaining));
    return () => window.clearTimeout(timer);
  }, [preview]);

  async function check() {
    if (!begin()) return;
    setBusy(true);
    setPreview(undefined);
    setFailed(false);
    setExpired(false);
    try {
      setPreview(await previewStorageSwitch(target.id, target.observedRevision));
    } catch {
      setFailed(true);
    } finally {
      end();
      setBusy(false);
      onChanged();
    }
  }

  async function commit(token: string) {
    if (!preview?.allowed || (!failed && Date.parse(preview.expires_at) <= Date.now())) return;
    if (!begin()) return;
    setBusy(true);
    setFailed(false);
    try {
      const result = await confirmStorageSwitch(token);
      toast.success(`默认存储已更新 · 版本 ${result.revision}`);
      onChanged();
      onClose();
      onCommitted?.();
    } catch {
      setFailed(true);
      onChanged();
    } finally {
      end();
      setBusy(false);
    }
  }

  return (
    <DialogContent
      finalFocus={finalFocus}
      className="max-h-[85dvh] overflow-y-auto sm:max-w-xl"
      showCloseButton={!busy}
    >
      <DialogHeader>
        <DialogTitle>
          {action}默认存储 · {target.name}
        </DialogTitle>
        <DialogDescription>先检测目标桶，再核对并确认{action}。</DialogDescription>
      </DialogHeader>
      {preview && (
        <div className="grid gap-3">
          <div className="rounded-xl border p-3">
            <div className="font-medium">
              {preview.source_name} → {preview.target_name}
            </div>
            <div className="mt-1 text-muted-foreground">
              原桶已有 {preview.source_usage.asset_count} 件素材 ·{" "}
              <StorageUsageValue usage={preview.source_usage} />
            </div>
          </div>
          <BucketDependencies counts={preview.dependencies} />
          <BucketProbeSteps probe={preview.probe} />
        </div>
      )}
      {busy && (
        <p role="status" className="text-muted-foreground">
          {preview ? "正在确认切换…" : "正在检测目标桶…"}
        </p>
      )}
      {expired && (
        <p role="status" className="text-destructive">
          预检已过期，请重新检测。
        </p>
      )}
      {failed && !reviewing && (
        <p role="status" className="text-muted-foreground">
          {target.observedRevision !== undefined && !preview
            ? "回切预检未完成。若默认桶已变化，请关闭对话框后重新选择。"
            : "操作未确认。可重试确认或重新检测。"}
        </p>
      )}
      <DialogFooter>
        <Button variant="ghost" disabled={busy} onClick={onClose}>
          取消
        </Button>
        <Button variant="outline" disabled={busy} onClick={() => void check()}>
          {preview || failed ? "重新预检" : "运行预检"}
        </Button>
        {preview && (
          <Button
            disabled={busy || !preview.allowed || (expired && !failed)}
            onClick={() => setReviewing(true)}
          >
            核对{action}
          </Button>
        )}
      </DialogFooter>
      {preview && (
        <ConfirmDialog
          open={reviewing}
          title={`确认${action}默认写入桶？`}
          description="后续新增的写入使用目标桶。在途任务继续写入原先分配的桶，历史素材留在原桶并继续从原桶读取。此操作不会迁移素材。"
          confirmLabel={`确认${action}`}
          busy={busy}
          error={
            failed
              ? "操作未确认。可用本次预检结果重试，或取消后重新预检。"
              : expired
                ? "预检已过期，请取消并重新预检。"
                : undefined
          }
          confirmDisabled={!preview.allowed || (expired && !failed)}
          onConfirm={() => void commit(preview.token)}
          onCancel={() => setReviewing(false)}
        >
          <p className="bg-muted rounded-lg p-3 text-sm font-medium wrap-anywhere">
            {preview.source_name} → {preview.target_name}
          </p>
        </ConfirmDialog>
      )}
    </DialogContent>
  );
}
