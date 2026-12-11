import { useEffect, useState } from "react";
import { toast } from "sonner";
import type { AssetDto } from "@/api/asset/type";
import {
  actOnFilingBatch,
  exportFilingBatch,
  getFilingBatch,
  listFilingBatches,
  type FilingBatch,
  type FilingBatchAction,
  type FilingBatchItem,
  type FilingBatchPage,
} from "@/api/virtual-human/filing-batch";
import { DialogSession } from "@/components/dialog-session";
import { AssetCover } from "@/components/assets/asset-card";
import { Button } from "@/components/ui/button";
import { HumanDetailDialog } from "@/components/virtual-human/human-detail-dialog";
import type { useVirtualHumans } from "@/hooks/use-virtual-humans";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  filingBatchSummary,
  filingItemLabel,
  filingItemReason,
  formatFilingDuration,
  type FilingBatchFilter,
} from "@/utils/virtual-human/filing-batch";

type FilingRecordsProps = {
  open: boolean;
  seed?: FilingBatch | null;
  onClose: () => void;
  onHuman?: (id: string, replaceImageId?: string) => void;
  humans?: ReturnType<typeof useVirtualHumans>;
  /** 按素材 ID 查找批次图片的缩略图。 */
  previewAssets?: ReadonlyMap<string, AssetDto>;
  onImageReplaced?: (previous: AssetDto, next: AssetDto) => void;
};

const filters: { id: FilingBatchFilter; label: string }[] = [
  { id: "all", label: "全部" },
  { id: "running", label: "进行中" },
  { id: "attention", label: "需处理" },
  { id: "finished", label: "已完成" },
];

export function FilingRecords({
  open,
  onClose,
  onHuman,
  humans,
  seed,
  previewAssets,
  onImageReplaced,
}: FilingRecordsProps) {
  const [destination, setDestination] = useState<{ id: string; imageId?: string } | null>(null);
  const list = humans?.humans ?? [];
  const openHuman = humans
    ? (id: string, imageId?: string) => {
        setDestination({ id, imageId });
        humans.reload();
        onClose();
      }
    : onHuman;
  return (
    <>
      <Sheet open={open} onOpenChange={(next) => !next && onClose()}>
        <SheetContent className="w-full max-w-full sm:w-[33rem] sm:max-w-[33rem]">
          <DialogSession open={open}>
            <FilingRecordsBody
              seed={seed}
              onHuman={openHuman}
              open={open}
              previewAssets={previewAssets}
            />
          </DialogSession>
        </SheetContent>
      </Sheet>
      {humans && (
        <HumanDetailDialog
          human={list.find((human) => human.id === destination?.id) ?? null}
          humans={list}
          filingReady={humans.filingReady}
          channels={humans.filingChannels}
          replaceImageId={destination?.imageId}
          onClose={() => setDestination(null)}
          onChange={humans.upsert}
          onImageReplaced={
            onImageReplaced &&
            ((previous, next) => {
              setDestination(null);
              onImageReplaced(previous, next);
            })
          }
          onRemoved={(id) => {
            setDestination(null);
            humans.drop(id);
          }}
        />
      )}
    </>
  );
}

export function FilingRecordsBody({
  open,
  seed,
  onHuman,
  previewAssets,
  assetIds,
  onStatusChanged,
  embedded,
}: Omit<FilingRecordsProps, "onClose"> & {
  assetIds?: ReadonlySet<string>;
  onStatusChanged?: (assetIds: ReadonlySet<string>) => void;
  embedded?: boolean;
}) {
  const [batch, setBatch] = useState(seed ?? null);
  const [page, setPage] = useState<FilingBatchPage | null>(null);
  const [filter, setFilter] = useState<FilingBatchFilter>("all");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const id = batch?.id;
  const summary = batch && filingBatchSummary(batch.items);
  const visibleBatches = page?.items.filter(
    (item) => !assetIds || item.items.some((row) => assetIds.has(row.asset_id)),
  );
  const running =
    summary &&
    (summary.running - summary.processingAwaitingRefresh > (batch.paused ? summary.queued : 0) ||
      summary.uncertain + summary.processingAwaitingRefresh > summary.refresh);

  useEffect(() => {
    if (!open || !seed) return;
    let active = true;
    getFilingBatch(seed.id, true)
      .then((next) => {
        if (active) setBatch((current) => (current === seed ? next : current));
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [open, seed]);

  useEffect(() => {
    if (!open || id) return;
    let active = true;
    listFilingBatches(filter)
      .then((next) => {
        if (active) {
          setPage(next);
          setFailed(false);
        }
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [open, id, refresh, filter]);

  useEffect(() => {
    if (!open || !id || !running || busy) return;
    let active = true;
    const timer = setTimeout(() => {
      if (document.hidden) {
        if (active) setRefresh((value) => value + 1);
        return;
      }
      getFilingBatch(id, true)
        .then((next) => {
          if (active) {
            setBatch(next);
            setFailed(false);
          }
        })
        .catch(() => {
          if (active) {
            setFailed(true);
            setRefresh((value) => value + 1);
          }
        });
    }, 5000);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [open, id, running, busy, batch, refresh]);

  const run = async (operation: () => Promise<void>) => {
    setBusy(true);
    setFailed(false);
    try {
      await operation();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  const openBatch = (id: string) => run(async () => setBatch(await getFilingBatch(id)));
  const action = (value: FilingBatchAction) =>
    id &&
    run(async () => {
      try {
        const next = await actOnFilingBatch(id, value);
        setBatch(next);
        if (value !== "pause") {
          onStatusChanged?.(
            new Set(
              next.items.flatMap((item) =>
                item.current_asset_id ? [item.asset_id, item.current_asset_id] : [item.asset_id],
              ),
            ),
          );
        }
      } catch (error) {
        const current = await getFilingBatch(id, true).catch(() => null);
        if (current) setBatch(current);
        throw error;
      }
    });
  const loadMore = () =>
    run(async () => {
      const next = await listFilingBatches(filter, page?.before);
      setPage({ items: [...(page?.items ?? []), ...next.items], before: next.before });
    });

  return (
    <>
      {!embedded && (
        <SheetHeader>
          <SheetTitle>备案记录</SheetTitle>
          <SheetDescription>
            {batch
              ? `提交于 ${formatTime(batch.created_at)}`
              : "查看已提交的批次和需要处理的图片。"}
          </SheetDescription>
        </SheetHeader>
      )}
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto px-4 pb-4">
        {failed && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              if (id) void openBatch(id);
              else {
                setFailed(false);
                setRefresh((value) => value + 1);
              }
            }}
          >
            重新加载
          </Button>
        )}
        {batch && summary ? (
          <>
            <div className="flex flex-wrap gap-1.5">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setPage(null);
                  setBatch(null);
                }}
              >
                返回记录
              </Button>
              <Button variant="outline" size="sm" onClick={() => void copyFilingText(batch.id)}>
                复制批次编号
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => void openBatch(batch.id)}
              >
                刷新进度
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={
                  busy ||
                  summary.failed +
                    summary.uncertain +
                    summary.skipped +
                    summary.processingAwaitingRefresh ===
                    0
                }
                onClick={() =>
                  void run(async () =>
                    downloadFailures(batch.id, await exportFilingBatch(batch.id)),
                  )
                }
              >
                导出失败清单
              </Button>
            </div>
            <p className="text-sm tabular-nums" aria-live="polite">
              {summaryText(batch)}
            </p>
            <div className="flex flex-wrap gap-1.5">
              {summary.retry > 0 && (
                <Button size="sm" disabled={busy} onClick={() => void action("retry")}>
                  重试 {summary.retry} 项
                </Button>
              )}
              {summary.refresh > 0 && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => void action("refresh")}
                >
                  再次查询 {summary.refresh} 项
                </Button>
              )}
              {(batch.paused || summary.queued > 0) && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => void action(batch.paused ? "resume" : "pause")}
                >
                  {batch.paused ? "继续提交" : "暂停待提交项"}
                </Button>
              )}
            </div>
            <FilingResultRows batch={batch} onHuman={onHuman} previewAssets={previewAssets} />
          </>
        ) : (
          <>
            <div className="flex flex-wrap gap-1" aria-label="按状态筛选">
              {filters.map(({ id, label }) => (
                <Button
                  key={id}
                  size="sm"
                  variant={filter === id ? "secondary" : "ghost"}
                  aria-pressed={filter === id}
                  disabled={busy}
                  onClick={() => {
                    if (id === filter) return;
                    setPage(null);
                    setFailed(false);
                    setFilter(id);
                  }}
                >
                  {label}
                </Button>
              ))}
            </div>
            {!page && !failed && <p className="text-muted-foreground text-sm">正在加载记录…</p>}
            {visibleBatches?.length === 0 && (
              <p className="text-muted-foreground text-sm">没有符合条件的记录。</p>
            )}
            <ul className="divide-y">
              {visibleBatches?.map((row) => (
                <li key={row.id}>
                  <button
                    className="hover:bg-muted focus-visible:ring-ring w-full rounded p-2 text-left text-sm focus-visible:ring-2"
                    onClick={() => void openBatch(row.id)}
                    disabled={busy}
                  >
                    <span className="block">{formatTime(row.created_at)}</span>
                    <span className="text-muted-foreground tabular-nums">{summaryText(row)}</span>
                  </button>
                </li>
              ))}
            </ul>
            {!!page?.before && (
              <Button variant="outline" size="sm" disabled={busy} onClick={() => void loadMore()}>
                加载更多
              </Button>
            )}
          </>
        )}
      </div>
    </>
  );
}

export function FilingResultRows({
  batch,
  onHuman,
  previewAssets,
}: {
  batch: FilingBatch;
  onHuman?: (id: string, replaceImageId?: string) => void;
  /** 素材缩略图，可从当前角色形象或真人库取得。 */
  previewAssets?: ReadonlyMap<string, AssetDto>;
}) {
  const [only, setOnly] = useState<"all" | "attention" | "running">("all");
  const rows = batch.items
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => {
      if (only === "all") return true;
      const needsAttention =
        item.can_refresh || ["failed", "skipped", "confirmation_pending"].includes(item.state);
      if (only === "attention") return needsAttention;
      return !needsAttention && !["removed", "active"].includes(item.state);
    });
  return (
    <>
      <div className="flex flex-wrap gap-1" aria-label="筛选图片">
        {(
          [
            { id: "all", label: "全部图片" },
            { id: "attention", label: "需处理" },
            { id: "running", label: "处理中" },
          ] as const
        ).map(({ id, label }) => (
          <Button
            key={id}
            size="sm"
            variant={only === id ? "secondary" : "ghost"}
            aria-pressed={only === id}
            onClick={() => setOnly(id)}
          >
            {label}
          </Button>
        ))}
      </div>
      {rows.length === 0 && <p className="text-muted-foreground text-sm">没有符合条件的图片。</p>}
      <ul className="divide-y text-sm">
        {rows.map(({ item, index }) => {
          const asset = previewAssets?.get(item.current_asset_id ?? item.asset_id);
          return (
            <li key={`${item.asset_id}-${index}`} className="space-y-1.5 py-2.5">
              <div className="flex flex-wrap items-center gap-2">
                {asset && (
                  <div
                    aria-hidden="true"
                    className="bg-muted relative size-10 shrink-0 overflow-hidden rounded"
                  >
                    <AssetCover asset={asset} />
                  </div>
                )}
                <span className="font-medium">
                  {item.name || item.asset_id}
                  {item.channel ? ` · ${item.channel}` : ""}
                  {item.current_asset_id && (
                    <span className="text-muted-foreground text-xs">
                      {" "}
                      · 已换图（原素材 {item.asset_id}）
                    </span>
                  )}
                </span>
                <span className="ml-auto">
                  {filingItemLabel(
                    item.state === "failed" ? (item.phase ?? item.state) : item.state,
                  )}
                </span>
              </div>
              {(item.state !== "active" || !previewAssets) && <FilingResultDetail item={item} />}
              {item.human_id && item.state !== "removed" && onHuman && (
                <Button variant="ghost" size="sm" onClick={() => onHuman(item.human_id!)}>
                  查看真人
                </Button>
              )}
              {onHuman &&
                item.human_id &&
                item.image_id &&
                item.state === "failed" &&
                item.can_replace === true &&
                !item.can_retry && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => onHuman(item.human_id!, item.image_id)}
                  >
                    换图
                  </Button>
                )}
            </li>
          );
        })}
      </ul>
    </>
  );
}

function FilingResultDetail({ item }: { item: FilingBatchItem }) {
  return (
    <>
      {item.reason && <p className="text-muted-foreground">{filingItemReason(item.reason)}</p>}
      {item.diagnostic?.message && (
        <p className="text-muted-foreground">{item.diagnostic.message}</p>
      )}
      {item.next_at && (
        <p className="text-muted-foreground text-xs">
          {item.state === "retrying" ? "下次重试" : "下次查询"} {formatTime(item.next_at)}
        </p>
      )}
      {item.updated_at && (
        <p className="text-muted-foreground text-xs tabular-nums">
          更新于 {formatTime(item.updated_at)}
          {item.elapsed_ms !== undefined && ` · 用时 ${formatFilingDuration(item.elapsed_ms)}`}
        </p>
      )}
      {!!(item.events?.length || item.diagnostic?.reference_id) && (
        <details className="text-muted-foreground text-xs">
          <summary className="cursor-pointer">尝试记录和诊断</summary>
          {item.diagnostic?.reference_id && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void copyFilingText(item.diagnostic!.reference_id!)}
            >
              复制诊断编号
            </Button>
          )}
          <ul className="mt-1 space-y-1">
            {item.events?.map((event, index) => (
              <li key={`${event.created_at}-${index}`} className="break-all">
                {formatTime(event.created_at)} · {event.action ?? filingItemLabel(event.phase)}
                {event.duration_ms !== undefined
                  ? ` · ${formatFilingDuration(event.duration_ms)}`
                  : ""}
                {event.http_status ? ` · HTTP ${event.http_status}` : ""}
                {event.attempt > 0 ? ` · 第 ${event.attempt} 次` : ""}
                {event.code ? ` · ${event.code}` : ""}
                {event.request_id ? ` · ${event.request_id}` : ""}
                {event.next_at && event.phase !== "sending"
                  ? ` · 下次处理 ${formatTime(event.next_at)}`
                  : ""}
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

function summaryText(batch: FilingBatch) {
  const summary = filingBatchSummary(batch.items);
  const counts = [
    [summary.active, "可用"],
    [summary.running, "处理中"],
    [summary.failed, "需处理"],
    [summary.uncertain, "结果待确认"],
    [summary.skipped, "已跳过"],
    [summary.removed, "已移除"],
  ] as const;
  return [
    `${batch.items.length} 项备案`,
    ...counts.filter(([count]) => count > 0).map(([count, label]) => `${count} 项${label}`),
  ].join(" · ");
}

function formatTime(value: string) {
  return new Date(value).toLocaleString(undefined, {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

async function copyFilingText(value: string) {
  try {
    await navigator.clipboard.writeText(value);
    toast.success("已复制");
  } catch {
    toast.error("无法访问剪贴板");
  }
}

function downloadFailures(id: string, text: string) {
  const url = URL.createObjectURL(
    new Blob(["\uFEFF", text], { type: "text/tab-separated-values;charset=utf-8" }),
  );
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `备案失败-${id}.tsv`;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
