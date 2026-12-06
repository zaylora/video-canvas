import { useEffect, useRef, useState, type ComponentProps } from "react";
import { toast } from "sonner";

import { getStorageDeleteCheck } from "@/api/admin/storage";
import { retireBucket } from "@/api/admin/storage/operations";
import type { StorageDeleteCheck } from "@/api/admin/storage/type.d";
import { ConfirmDialog } from "@/components/admin-ui/confirm-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/admin-ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

import { BucketDependencies } from "./bucket-operations-values";

interface RetirementTarget {
  id: number;
  name: string;
  version: number;
}

export function BucketRetireDialog({
  target,
  onClose,
  onChanged,
  finalFocus,
}: {
  target: RetirementTarget | null;
  onClose: (committed?: boolean) => void;
  onChanged: () => void;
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
        <RetireContent
          key={target.id}
          {...{ target, onClose, onChanged, finalFocus, begin, end }}
        />
      )}
    </Dialog>
  );
}

function RetireContent({
  target,
  onClose,
  onChanged,
  finalFocus,
  begin,
  end,
}: {
  target: RetirementTarget;
  onClose: (committed?: boolean) => void;
  onChanged: () => void;
  finalFocus?: ComponentProps<typeof DialogContent>["finalFocus"];
  begin: () => boolean;
  end: () => void;
}) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<StorageDeleteCheck | "error" | null>(null);
  const [evidence, setEvidence] = useState("");
  const [busy, setBusy] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const check = state === "error" ? null : state;
  const canRetire = Boolean(check?.deletable && evidence.trim());

  useEffect(() => {
    let active = true;
    void getStorageDeleteCheck(target.id).then(
      (result) => active && setState(result),
      () => active && setState("error"),
    );
    return () => {
      active = false;
    };
  }, [target.id, attempt]);

  function refresh() {
    setState(null);
    setAttempt((value) => value + 1);
  }

  async function retire() {
    if (!canRetire || !begin()) return;
    setBusy(true);
    try {
      await retireBucket(target.id, target.version, evidence.trim());
      toast.success("存储已退役");
      onChanged();
      onClose(true);
    } catch {
      setReviewing(false);
      refresh();
      onChanged();
    } finally {
      end();
      setBusy(false);
    }
  }

  return (
    <DialogContent finalFocus={finalFocus} className="max-h-[85dvh] overflow-y-auto sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>退役检查 · {target.name}</DialogTitle>
        <DialogDescription>
          退役会停止此桶接收新对象，并保留配置、凭证和云端数据。
        </DialogDescription>
      </DialogHeader>
      {check?.dependencies && <BucketDependencies counts={check.dependencies} />}
      {!state && <p role="status">正在检查桶依赖…</p>}
      {state === "error" && <p role="status">依赖检查失败。</p>}
      {check?.reason && (
        <p role="status" className="text-muted-foreground">
          {check.reason}
        </p>
      )}
      {check?.deletable && (
        <label className="grid gap-1.5">
          备份恢复演练记录
          <Input
            value={evidence}
            onChange={(event) => setEvidence(event.target.value)}
            placeholder="粘贴记录链接，或填写简要说明"
            maxLength={160}
            disabled={busy}
          />
          <span className="text-muted-foreground text-xs">
            请注明演练日期和恢复结果，便于之后核查（最多 160 字）。
          </span>
        </label>
      )}
      <DialogFooter>
        <Button variant="ghost" disabled={busy} onClick={() => onClose()}>
          取消
        </Button>
        <Button variant="outline" disabled={busy || !state} onClick={refresh}>
          刷新检查
        </Button>
        <Button
          variant="destructive"
          disabled={busy || !canRetire}
          onClick={() => setReviewing(true)}
        >
          核对退役
        </Button>
      </DialogFooter>
      <ConfirmDialog
        open={reviewing}
        title={`确认退役 ${target.name}？`}
        description="退役后不能再将这个桶设为默认写入。系统会重新检查依赖，配置、凭证和云端对象仍会保留。"
        confirmLabel="确认退役"
        destructive
        busy={busy}
        confirmDisabled={!canRetire}
        onConfirm={() => void retire()}
        onCancel={() => setReviewing(false)}
      >
        <p className="bg-muted rounded-lg p-3 text-sm wrap-anywhere">
          备份恢复演练记录 · {evidence.trim()}
        </p>
      </ConfirmDialog>
    </DialogContent>
  );
}
