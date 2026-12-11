import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ScanFace } from "lucide-react";

import type { FilingBatch } from "@/api/virtual-human/filing-batch";
import { ChromeButton, ChromeTooltip } from "@/components/canvas/chrome/chrome";
import { AssetCover } from "@/components/assets/asset-card";
import { GLASS_POPUP } from "@/components/admin-ui/glass";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { filingChannelLabel } from "@/components/virtual-human/filing-channel-picker";
import { FilingRecordsBody } from "@/components/virtual-human/filing-records";
import { FilingStatus } from "@/components/virtual-human/filing-status";
import { HumanDetailDialog } from "@/components/virtual-human/human-detail-dialog";
import { useVirtualHumans } from "@/hooks/use-virtual-humans";
import { cn } from "@/lib/utils";
import type { FlowNode } from "@/types";
import { filingUnconfigured } from "@/utils/virtual-human/virtual-human";
import {
  canvasFilingRows,
  canvasImageFilingSummaries,
  type CanvasFilingRow,
  type ImageFilingSummary,
} from "@/utils/virtual-human/canvas-filing";

import { CanvasFilingDialog, type CanvasFilingRequest } from "./canvas-filing-dialog";

type FilingView = "progress" | "active" | "batches";

type CanvasFilingActions = {
  start: (request: CanvasFilingRequest) => void;
  show: (assetId?: string) => void;
  imageSummaries: ReadonlyMap<string, ImageFilingSummary> | "unavailable" | null;
  notifyStatusChanged: (assetIds: ReadonlySet<string>) => void;
  subscribeStatusChanged: (listener: (assetIds: ReadonlySet<string>) => void) => () => void;
};

const CanvasFilingContext = createContext<CanvasFilingActions | null>(null);

export function useCanvasFiling() {
  return useContext(CanvasFilingContext);
}

export function CanvasFilingEntry() {
  const filing = useCanvasFiling();
  if (!filing) return null;
  return (
    <ChromeTooltip label="人像备案" side="right">
      <ChromeButton
        size="lg"
        aria-label="人像备案"
        aria-haspopup="dialog"
        onClick={() => filing.show()}
      >
        <ScanFace />
      </ChromeButton>
    </ChromeTooltip>
  );
}

export function CanvasFilingProvider({
  children,
  nodes,
  locate,
}: {
  children: ReactNode;
  nodes: FlowNode[];
  locate: (nodeId: string) => boolean;
}) {
  const [request, setRequest] = useState<CanvasFilingRequest | null>(null);
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<FilingView>("progress");
  const [focus, setFocus] = useState<string>();
  const [recentBatch, setRecentBatch] = useState<FilingBatch>();
  const [batchSeed, setBatchSeed] = useState<FilingBatch>();
  const [batchAsset, setBatchAsset] = useState<string>();
  const [detail, setDetail] = useState<{ id: string; replaceImageId?: string } | null>(null);
  const statusListeners = useRef(new Set<(assetIds: ReadonlySet<string>) => void>());
  const humans = useVirtualHumans();
  const drawerNodes = open ? nodes : null;
  const rows = useMemo(
    () => canvasFilingRows(drawerNodes ?? [], humans.humans ?? []),
    [drawerNodes, humans.humans],
  );
  const imageSummaries = useMemo<CanvasFilingActions["imageSummaries"]>(() => {
    if (humans.humans) return canvasImageFilingSummaries(humans.humans);
    return humans.error ? "unavailable" : null;
  }, [humans.humans, humans.error]);
  const assetIds = useMemo(() => new Set(rows.map((row) => row.asset.id)), [rows]);
  const closeRequest = useCallback(() => setRequest(null), []);
  const { reload } = humans;
  const subscribeStatusChanged = useCallback(
    (listener: (assetIds: ReadonlySet<string>) => void) => {
      statusListeners.current.add(listener);
      return () => statusListeners.current.delete(listener);
    },
    [],
  );
  const notifyStatusChanged = useCallback((assetIds: ReadonlySet<string>) => {
    for (const listener of statusListeners.current) listener(assetIds);
  }, []);
  const show = useCallback(
    (assetId?: string) => {
      setFocus(assetId);
      if (assetId || focus || batchAsset) {
        setView("progress");
        setBatchAsset(undefined);
      }
      setOpen(true);
      reload();
    },
    [batchAsset, focus, reload],
  );
  /** 读到了真人库、但管理员还没配可用渠道：不出徽标、入口和按钮，免得点了只弹「没有可用渠道」 */
  const unconfigured = filingUnconfigured(humans);
  const context = useMemo<CanvasFilingActions | null>(
    () =>
      unconfigured
        ? null
        : {
            start: setRequest,
            show,
            imageSummaries,
            notifyStatusChanged,
            subscribeStatusChanged,
          },
    [unconfigured, show, imageSummaries, notifyStatusChanged, subscribeStatusChanged],
  );
  const showBatch = (batch?: FilingBatch, assetId?: string) => {
    setBatchSeed(batch);
    setBatchAsset(assetId);
    setView("batches");
    setOpen(true);
  };
  /** 关掉选图弹窗，转到抽屉里看这个批次 */
  const openProgress = (batch: FilingBatch) => {
    closeRequest();
    reload();
    setFocus(undefined);
    setRecentBatch(batch);
    showBatch(batch);
  };
  /** 有图片真正入队：通知发起方，再看进度 */
  const accept = (batch: FilingBatch) => {
    request?.onAccepted?.();
    openProgress(batch);
  };
  const openHuman = (id: string, replaceImageId?: string) => setDetail({ id, replaceImageId });
  const count = rows.filter((row) =>
    row.filings.some((filing) => filing.status === "active"),
  ).length;
  const visibleRows =
    view === "active" || !focus ? rows : rows.filter((row) => row.asset.id === focus);

  return (
    <CanvasFilingContext.Provider value={context}>
      {children}
      <Sheet
        open={open && !request}
        modal={false}
        disablePointerDismissal
        onOpenChange={(next) => !next && setOpen(false)}
      >
        <SheetContent
          side="left"
          showOverlay={false}
          className={cn(GLASS_POPUP, "border-chrome-border w-96 gap-0 sm:max-w-96")}
        >
          <SheetHeader>
            <SheetTitle>人像备案</SheetTitle>
            <SheetDescription>当前画布 · 当前账号</SheetDescription>
          </SheetHeader>
          <div className="flex flex-wrap items-center gap-1 px-4" aria-label="备案视图">
            <Button
              size="sm"
              variant={view === "progress" ? "secondary" : "ghost"}
              aria-pressed={view === "progress"}
              onClick={() => setView("progress")}
            >
              进度
            </Button>
            <Button
              size="sm"
              variant={view === "active" ? "secondary" : "ghost"}
              aria-pressed={view === "active"}
              onClick={() => setView("active")}
            >
              已备案 {count}
            </Button>
            <Button
              className="ml-auto"
              size="sm"
              variant={view === "batches" ? "secondary" : "ghost"}
              aria-pressed={view === "batches"}
              onClick={() => showBatch()}
            >
              批次记录
            </Button>
          </div>
          {view === "batches" ? (
            <FilingRecordsBody
              key={batchSeed?.id ?? batchAsset ?? "history"}
              open={open}
              seed={batchSeed}
              onHuman={openHuman}
              assetIds={batchAsset ? new Set([batchAsset]) : assetIds}
              onStatusChanged={notifyStatusChanged}
              embedded
            />
          ) : (
            <div className="min-h-0 flex-1 overflow-auto px-4 pb-4">
              {view === "progress" && (focus || recentBatch) && (
                <div className="mb-2 flex flex-wrap justify-end gap-1">
                  {focus && (
                    <Button size="sm" variant="ghost" onClick={() => setFocus(undefined)}>
                      查看整个画布
                    </Button>
                  )}
                  {recentBatch && (
                    <Button size="sm" variant="ghost" onClick={() => showBatch(recentBatch)}>
                      查看本次提交
                    </Button>
                  )}
                </div>
              )}
              {humans.loading && (
                <p role="status" className="text-muted-foreground text-sm">
                  正在读取备案状态…
                </p>
              )}
              {humans.error && (
                <Button size="sm" variant="outline" onClick={reload}>
                  加载失败，重试
                </Button>
              )}
              {humans.humans && (
                <CanvasFilingList
                  rows={visibleRows}
                  view={view}
                  onHuman={openHuman}
                  onHandle={(assetId) =>
                    showBatch(
                      recentBatch?.items.some((item) => item.asset_id === assetId)
                        ? recentBatch
                        : undefined,
                      assetId,
                    )
                  }
                  onLocate={locate}
                />
              )}
            </div>
          )}
        </SheetContent>
      </Sheet>
      <CanvasFilingDialog
        request={request}
        humans={humans}
        onClose={closeRequest}
        onAccepted={accept}
        onDone={openProgress}
      />
      <HumanDetailDialog
        human={humans.humans?.find((human) => human.id === detail?.id) ?? null}
        humans={humans.humans ?? []}
        filingReady={humans.filingReady}
        channels={humans.filingChannels}
        replaceImageId={detail?.replaceImageId}
        onClose={() => setDetail(null)}
        onChange={humans.upsert}
        onRemoved={(id) => {
          humans.drop(id);
          setDetail(null);
        }}
      />
    </CanvasFilingContext.Provider>
  );
}

function CanvasFilingList({
  rows,
  view,
  onHuman,
  onHandle,
  onLocate,
}: {
  rows: CanvasFilingRow[];
  view: "progress" | "active";
  onHuman: (id: string) => void;
  onHandle: (assetId: string) => void;
  onLocate: (id: string) => void;
}) {
  const items =
    view === "active"
      ? rows.filter(({ filings }) => filings.some(({ status }) => status === "active"))
      : rows;
  if (!items.length)
    return (
      <p className="text-muted-foreground py-3 text-sm">
        {view === "active" ? "当前画布还没有已备案图片" : "暂无备案记录"}
      </p>
    );
  return (
    <ul className="divide-y">
      {items.map(({ asset, nodeId, human, filings }) => (
        <li key={asset.id} className="flex items-start gap-3 py-3">
          <button
            type="button"
            aria-label={`定位 ${human.name} 的图片`}
            onClick={() => onLocate(nodeId)}
            className="bg-muted focus-visible:ring-ring relative size-12 shrink-0 overflow-hidden rounded-lg focus-visible:ring-2"
          >
            <AssetCover asset={asset} />
          </button>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium" title={human.name}>
              {human.name}
            </p>
            {view === "active" ? (
              <p className="text-muted-foreground truncate text-xs" title={activeChannels(filings)}>
                {activeChannels(filings)}
              </p>
            ) : (
              filings.map((filing) => (
                <div key={filing.channel} className="mt-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-x-2 text-xs">
                    <span className="text-muted-foreground break-all">
                      {filingChannelLabel(filing.site, filing.channel)}
                    </span>
                    <FilingStatus status={filing.status} phase={filing.phase} />
                  </div>
                  {filing.status === "failed" && (
                    <p className="text-muted-foreground line-clamp-2 text-xs break-words">
                      {filing.diagnostic?.message || filing.error || "打开详情查看可用操作"}
                    </p>
                  )}
                </div>
              ))
            )}
          </div>
          <div className="flex shrink-0 gap-1">
            {view === "progress" &&
              filings.some((filing) => filing.status === "failed" || filing.canRefresh) && (
                <Button size="xs" variant="secondary" onClick={() => onHandle(asset.id)}>
                  处理
                </Button>
              )}
            <Button size="xs" variant="ghost" onClick={() => onHuman(human.id)}>
              详情
            </Button>
          </div>
        </li>
      ))}
    </ul>
  );
}

function activeChannels(filings: CanvasFilingRow["filings"]) {
  return filings
    .filter(({ status }) => status === "active")
    .map(({ site, channel }) => filingChannelLabel(site, channel))
    .join(" · ");
}
