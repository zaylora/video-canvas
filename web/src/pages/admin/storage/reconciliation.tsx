import { useEffect, useState } from "react";
import { toast } from "sonner";

import {
  listReconciliation,
  reviewReconciliation,
  scanReconciliation,
  removeStorageHold,
  setStorageHold,
  type ReconciliationDirection,
  type ReconciliationFinding,
} from "@/api/storage-reconciliation";
import { StorageBytes } from "@/components/storage-quota-values";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/admin-ui/dialog";
import { Input } from "@/components/ui/input";
import { ApiError } from "@/utils/requests/request";
import { storageUsageLabel } from "@/utils/storage/usage";

const kinds: Record<string, string> = {
  orphan: "云端独有",
  missing: "远端缺失",
  size_mismatch: "大小不一致",
  versioning: "历史版本风险",
  visibility_unknown: "无法核验",
};
const versionLabels: Record<string, string> = {
  enabled: "已启用版本控制",
  suspended: "版本控制已暂停，历史版本可能仍保留",
  unknown: "无法核实版本控制",
};
const selectClass = "border-input bg-background h-9 min-w-32 rounded-md border px-2 text-sm";

export function StorageReconciliation({
  storages,
  writable,
  userID,
  onTask,
}: {
  storages: { id: number; name: string }[];
  writable: boolean;
  userID?: string;
  onTask: (asset: string, user: string) => void;
}) {
  const [storageId, setStorageId] = useState(0);
  const [kind, setKind] = useState("");
  const [pages, setPages] = useState<string[]>([]);
  const [rows, setRows] = useState<ReconciliationFinding[]>([]);
  const [revision, setRevision] = useState(0);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [scan, setScan] = useState<{
    direction: ReconciliationDirection;
    next: string;
    checked: number;
  }>();
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState<ReconciliationFinding>();
  const [holdOpen, setHoldOpen] = useState(false);
  const before = pages.at(-1);

  useEffect(() => {
    let active = true;
    setStatus("loading");
    void listReconciliation({
      storage_id: storageId || undefined,
      user_id: userID,
      kind: kind || undefined,
      before,
    }).then(
      (result) => {
        if (active) {
          setRows(result);
          setStatus("ready");
        }
      },
      () => {
        if (active) setStatus("error");
      },
    );
    return () => {
      active = false;
    };
  }, [storageId, userID, kind, before, revision]);

  const reload = () => setRevision((value) => value + 1);

  const run = async (direction: ReconciliationDirection, cursor = "") => {
    setBusy(true);
    try {
      const result = await scanReconciliation(storageId, direction, cursor);
      setScan({
        direction,
        next: result.next_cursor,
        checked: (cursor ? (scan?.checked ?? 0) : 0) + result.checked,
      });
      setPages([]);
      reload();
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      className="border-border bg-card space-y-4 rounded-xl border p-4"
      aria-label="对账与异常"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold">云存储对账</h2>
          <p className="text-muted-foreground mt-1 text-sm">
            核对云端对象与已登记素材，保留扫描记录和复查结论。
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {writable && (
            <Button size="sm" variant="outline" onClick={() => setHoldOpen(true)}>
              素材保护
            </Button>
          )}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label="云存储实例"
          className={selectClass}
          value={storageId}
          disabled={busy}
          onChange={(event) => {
            setStorageId(Number(event.target.value));
            setScan(undefined);
            setPages([]);
          }}
        >
          <option value={0}>全部云存储</option>
          {storages.map((storage) => (
            <option value={storage.id} key={storage.id}>
              {storage.name}
            </option>
          ))}
        </select>
        <select
          aria-label="异常类型"
          className={selectClass}
          value={kind}
          onChange={(event) => {
            setKind(event.target.value);
            setPages([]);
          }}
        >
          <option value="">全部异常</option>
          {Object.entries(kinds).map(([value, label]) => (
            <option value={value} key={value}>
              {label}
            </option>
          ))}
        </select>
        {userID && <span className="text-muted-foreground text-sm">已筛选账号 {userID}</span>}
      </div>
      {writable && (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="secondary"
            disabled={busy || !storageId}
            onClick={() => void run("remote").catch(() => {})}
          >
            扫描云端对象
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={busy || !storageId}
            onClick={() => void run("registered").catch(() => {})}
          >
            核对已登记素材
          </Button>
          {scan?.next && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void run(scan.direction, scan.next).catch(() => {})}
            >
              继续扫描
            </Button>
          )}
          <span className="text-muted-foreground text-sm" role="status">
            {busy
              ? "正在对账…"
              : scan
                ? `已核对 ${scan.checked} 项${scan.next ? "，还有未扫描的对象" : "，本轮结束"}`
                : "选择云存储后可发起扫描"}
          </span>
        </div>
      )}
      {status === "loading" && (
        <p role="status" className="text-muted-foreground text-sm">
          正在读取对账结果…
        </p>
      )}
      {status === "error" && (
        <Button variant="outline" size="sm" onClick={reload}>
          加载失败，重试
        </Button>
      )}
      {status === "ready" && rows.length === 0 && (
        <p className="text-muted-foreground py-8 text-center text-sm">当前没有符合条件的异常</p>
      )}
      {status === "ready" &&
        rows.map((row) => (
          <article
            key={row.id}
            className="border-border flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3 text-sm"
          >
            <div className="min-w-0 flex-1">
              <p className="font-medium">
                {kinds[row.kind] ?? "存储异常"} ·{" "}
                {row.resolved_at ? "已消除" : row.reviewed_at ? "已复查" : "待复查"}
              </p>
              <p className="text-muted-foreground break-all">
                {row.object_key || versionLabels[row.detail] || "桶级异常"}
              </p>
              <p className="text-muted-foreground text-xs">
                {storages.find((storage) => storage.id === row.storage_id)?.name ??
                  `存储 ${row.storage_id}`}{" "}
                · {new Date(row.seen_at).toLocaleString()} · 发现 {row.sightings} 次
                {row.byte_size !== "0" && (
                  <>
                    {" "}
                    · <StorageBytes bytes={row.byte_size} />
                  </>
                )}
              </p>
              {row.review_note && <p className="mt-1 whitespace-pre-wrap">{row.review_note}</p>}
            </div>
            {row.asset_id && row.asset_id !== "0" && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => onTask(row.asset_id, row.user_id === "0" ? "" : row.user_id)}
              >
                定位删除任务
              </Button>
            )}
            {writable && !row.resolved_at && (
              <Button variant="outline" size="sm" onClick={() => setReview(row)}>
                记录复查
              </Button>
            )}
          </article>
        ))}
      {status === "ready" && (pages.length > 0 || rows.length >= 30) && (
        <div className="flex justify-end gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={pages.length === 0}
            onClick={() => setPages((value) => value.slice(0, -1))}
          >
            上一页
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={rows.length < 30}
            onClick={() => setPages((value) => [...value, rows[rows.length - 1].id])}
          >
            下一页
          </Button>
        </div>
      )}
      {review && (
        <ReviewDialog
          finding={review}
          storageName={
            storages.find((storage) => storage.id === review.storage_id)?.name ??
            `存储 ${review.storage_id}`
          }
          close={() => setReview(undefined)}
          reload={reload}
        />
      )}
      {holdOpen && <HoldDialog close={() => setHoldOpen(false)} />}
    </section>
  );
}

const exactBytes = (bytes: string) =>
  storageUsageLabel({ used_bytes: bytes, asset_count: 0, unknown_size_count: 0 }).exact ?? "—";

function ReviewDialog({
  finding,
  storageName,
  close,
  reload,
}: {
  finding: ReconciliationFinding;
  storageName: string;
  close: () => void;
  reload: () => void;
}) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [stale, setStale] = useState(false);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>记录复查结论</DialogTitle>
          <DialogDescription>结论将关联当前扫描记录。</DialogDescription>
        </DialogHeader>
        <div className="text-muted-foreground space-y-1 text-sm">
          <p>
            {storageName} · {kinds[finding.kind] ?? "存储异常"}
          </p>
          <p className="break-all">
            {finding.object_key || versionLabels[finding.detail] || "桶级异常"}
          </p>
          {finding.kind === "size_mismatch" && (
            <p className="tabular-nums">
              登记大小 {exactBytes(finding.byte_size)} · 云端大小 {exactBytes(finding.detail)}
            </p>
          )}
        </div>
        {stale && (
          <p className="text-destructive text-sm" role="alert">
            扫描证据已变化，请关闭后重新核对最新记录。
          </p>
        )}
        <label className="grid gap-2 text-sm">
          复查说明
          <Input value={note} onChange={(event) => setNote(event.target.value)} maxLength={300} />
        </label>
        <DialogFooter>
          <Button
            disabled={busy || stale || !note.trim()}
            onClick={() => {
              setBusy(true);
              void reviewReconciliation(finding, note).then(
                () => {
                  reload();
                  close();
                },
                (error: unknown) => {
                  if (error instanceof ApiError && error.code === 40022) {
                    setStale(true);
                    reload();
                  }
                  setBusy(false);
                },
              );
            }}
          >
            保存结论
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function HoldDialog({ close }: { close: () => void }) {
  const [assetId, setAssetId] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const valid = /^[1-9][0-9]{0,18}$/.test(assetId);
  const submit = (remove: boolean) => {
    setBusy(true);
    const request = remove ? removeStorageHold(assetId) : setStorageHold(assetId, reason);
    void request.then(
      () => {
        toast.success(remove ? "已解除保护" : "已保护素材");
        close();
      },
      () => setBusy(false),
    );
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>素材保护</DialogTitle>
          <DialogDescription>
            使用素材清单中显示的素材编号。设置保护时，用户会看到填写的原因。
          </DialogDescription>
        </DialogHeader>
        <label className="grid gap-2 text-sm">
          素材编号
          <Input
            inputMode="numeric"
            value={assetId}
            onChange={(event) => setAssetId(event.target.value.trim())}
          />
        </label>
        <label className="grid gap-2 text-sm">
          保护原因
          <Input
            value={reason}
            maxLength={200}
            onChange={(event) => setReason(event.target.value)}
          />
        </label>
        <DialogFooter>
          <Button variant="outline" disabled={!valid || busy} onClick={() => submit(true)}>
            解除保护
          </Button>
          <Button disabled={!valid || busy || !reason.trim()} onClick={() => submit(false)}>
            设置保护
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
