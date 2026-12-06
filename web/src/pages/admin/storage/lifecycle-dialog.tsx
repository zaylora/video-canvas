import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronRightIcon, RotateCwIcon } from "lucide-react";

import {
  confirmLifecycleBatch,
  getLifecyclePolicy,
  getLifecycleStats,
  listLifecycleItems,
  prepareLifecycleBatch,
  previewLifecycle,
  saveLifecyclePolicy,
  type LifecycleBatch,
  type LifecycleItem,
  type LifecyclePolicy,
  type LifecycleStats,
} from "@/api/storage-lifecycle";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/components/admin-ui/dialog";
import { StorageBytes } from "@/components/storage-quota-values";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsTrigger } from "@/components/ui/tabs";
import { ApiError } from "@/utils/requests/request";

import { CursorPage, useCursorPage } from "./cursor-page";
import { LifecycleBatchReview, LifecycleDetails } from "./lifecycle-details";
import { LifecycleBucketPicker, StorageAccountPicker, useLifecycleAccount } from "./storage-picker";
import { LifecyclePolicyForm } from "./lifecycle-policy-form";
import {
  assetLabel,
  batchLabels,
  checkReasons,
  lifecycleAction,
  lifecycleExplanation,
  lifecycleLabel,
  lifecycleModes,
  lifecyclePausedLabel,
  lifecycleStates,
  lifecycleTime,
} from "./lifecycle-values";
import { StorageTabsList } from "./storage-tabs-list";

type Panel = "preview" | "items" | "rules";
type BatchKind = LifecycleBatch["kind"];
type PreviewQuery = Omit<NonNullable<Parameters<typeof previewLifecycle>[0]>, "before" | "limit">;
/** 从账号配额返回时恢复的只读列表位置。 */
export interface LifecyclePosition {
  /** 来源视图 */
  view: "preview" | "items";
  /** 已生效的清理检查条件 */
  query: PreviewQuery;
  /** 本页请求大小 */
  size: number;
  /** 从第一页到当前页的游标，不包含已选素材 */
  cursors: (string | undefined)[];
}
const selectClass =
  "border-input bg-background focus-visible:ring-ring h-9 max-w-full min-w-0 rounded-lg border px-2 text-sm focus-visible:ring-2";

export function LifecycleDialog({
  open,
  writable,
  initialPanel = "items",
  view,
  onViewChange,
  storages = [],
  queueFilter,
  onQueueFilterChange,
  onOpenFailures,
  userLink,
  openBucket,
  restoredPosition,
}: {
  open: boolean;
  writable: boolean;
  initialPanel?: "preview" | "items";
  view?: Panel;
  onViewChange?: (value: Panel) => void;
  storages?: { id: number; name: string; bucket?: string }[];
  queueFilter?: string;
  onQueueFilterChange?: (state: string) => void;
  onOpenFailures?: () => void;
  userLink?: (id: string) => string;
  openBucket?: (id: number) => void;
  restoredPosition?: LifecyclePosition;
}) {
  const [localPanel, setPanel] = useState<Panel>(initialPanel);
  const panel = view ?? localPanel;
  const preview = panel === "preview";
  const [policy, setPolicy] = useState<LifecyclePolicy>();
  const [stats, setStats] = useState<LifecycleStats>();
  const [summaryError, setSummaryError] = useState(false);
  const [rulesAvailable, setRulesAvailable] = useState(false);
  const [refreshing, setRefreshing] = useState(open);
  const [checkedAt, setCheckedAt] = useState(0);
  const request = useRef(0);
  const mutating = useRef(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [result, setResult] = useState("");
  const [pause, setPause] = useState(false);
  const [pauseError, setPauseError] = useState("");
  const [localQueueState, setLocalQueueState] = useState("");
  const queueState = queueFilter ?? localQueueState;
  const setQueueState = onQueueFilterChange ?? setLocalQueueState;
  const [previewSize, setPreviewSize] = useState(() =>
    restoredPosition?.view === "preview" ? restoredPosition.size : 20,
  );
  const [queueSize, setQueueSize] = useState(() =>
    restoredPosition?.view === "items" ? restoredPosition.size : 20,
  );
  const [draftQuery, setDraftQuery] = useState<PreviewQuery>(() => restoredPosition?.query ?? {});
  const [pickedAccount, setPickedAccount] = useState<Parameters<typeof useLifecycleAccount>[1]>();
  const account = useLifecycleAccount(draftQuery.user_id, pickedAccount);
  const [query, setQuery] = useState<PreviewQuery>(() => restoredPosition?.query ?? {});
  const [selected, setSelected] = useState<string[]>([]);
  const [detail, setDetail] = useState<{ item: LifecycleItem; preview: boolean }>();
  const [detailOpen, setDetailOpen] = useState(false);
  const [batch, setBatch] = useState<LifecycleBatch>();
  const [batchOpen, setBatchOpen] = useState(false);
  const [reviewFromDetail, setReviewFromDetail] = useState(false);
  const [batchError, setBatchError] = useState("");
  const [batchInvalid, setBatchInvalid] = useState(false);
  const detailTrigger = useRef<HTMLButtonElement>(null);
  const batchTrigger = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  const loadPreview = useCallback(
    (before?: string) =>
      open ? previewLifecycle({ ...query, before, limit: previewSize }) : Promise.resolve([]),
    [open, query, previewSize],
  );
  const loadQueue = useCallback(
    (before?: string) =>
      open ? listLifecycleItems(before, queueState || undefined, queueSize) : Promise.resolve([]),
    [open, queueState, queueSize],
  );
  const previewPage = useCursorPage(
    loadPreview,
    (item) => item.asset_id,
    previewSize,
    0,
    restoredPosition?.view === "preview" ? restoredPosition.cursors : undefined,
  );
  const queuePage = useCursorPage(
    loadQueue,
    (item) => item.asset_id,
    queueSize,
    0,
    restoredPosition?.view === "items" ? restoredPosition.cursors : undefined,
  );
  const page = preview ? previewPage : queuePage;

  const loadSummary = useCallback(() => {
    const token = ++request.current;
    return Promise.allSettled([getLifecyclePolicy(), getLifecycleStats()]).then(
      ([rules, counts]) => {
        if (token !== request.current) return;
        if (rules.status === "fulfilled") setPolicy(rules.value);
        if (counts.status === "fulfilled") setStats(counts.value);
        setRulesAvailable(rules.status === "fulfilled");
        setSummaryError(rules.status === "rejected" || counts.status === "rejected");
        setCheckedAt(Date.now());
        setRefreshing(false);
      },
    );
  }, []);

  useEffect(() => {
    if (open) void loadSummary();
    return () => {
      request.current += 1;
    };
  }, [open, loadSummary]);

  async function refreshSummary() {
    setRefreshing(true);
    await loadSummary();
  }

  function clearSelection() {
    setSelected([]);
  }

  function changePanel(next: Panel) {
    if (busy) return;
    clearSelection();
    if (onViewChange) onViewChange(next);
    else setPanel(next);
  }

  function refresh() {
    clearSelection();
    void refreshSummary();
    if (panel !== "rules") page.refresh();
  }

  async function run(operation: () => Promise<void>) {
    if (mutating.current) return;
    mutating.current = true;
    setBusy(true);
    try {
      await operation();
    } finally {
      mutating.current = false;
      setBusy(false);
    }
  }

  async function save(draft: LifecyclePolicy) {
    if (!writable || !rulesAvailable || mutating.current) return false;
    let saved = false;
    await run(async () => {
      await saveLifecyclePolicy(draft);
      saved = true;
      clearSelection();
      await refreshSummary();
      previewPage.refresh();
      queuePage.refresh();
    });
    return saved;
  }

  function getAction(item: LifecycleItem, fromPreview: boolean) {
    return writable && rulesAvailable && !refreshing
      ? lifecycleAction(item, policy, fromPreview, checkedAt)
      : undefined;
  }

  function prepare(kind: BatchKind, scope: LifecycleItem[], trigger: HTMLButtonElement) {
    const items = scope.filter((item) => getAction(item, preview) === kind);
    if (!items.length || page.busy || page.error) return;
    void run(async () => {
      setMessage("");
      setResult("");
      try {
        const next = await prepareLifecycleBatch(
          kind,
          items.map((item) => item.asset_id),
        );
        batchTrigger.current = trigger;
        setReviewFromDetail(detailOpen);
        setBatch(next);
        setBatchError("");
        setBatchInvalid(false);
        setBatchOpen(true);
      } catch {
        setMessage("无法核对当前素材。请刷新列表后再试。");
      }
    });
  }

  function confirm() {
    if (!batch || !writable || batchInvalid) return;
    void run(async () => {
      setBatchError("");
      try {
        const confirmation = await confirmLifecycleBatch(batch.id);
        setResult(
          `${batchLabels[batch.kind].outcome} ${confirmation.applied} 项 · 跳过 ${batch.items.length - confirmation.applied} 项`,
        );
        setBatchOpen(false);
        setDetailOpen(false);
        clearSelection();
        await refreshSummary();
        previewPage.refresh();
        queuePage.refresh();
      } catch (error) {
        const changed = error instanceof ApiError && (error.status === 409 || error.status === 410);
        setBatchInvalid(changed);
        if (!changed) setBatchError("未收到处理结果。可再次确认以获取结果。");
        else if (Date.parse(batch.expires_at) <= Date.now())
          setBatchError("确认时间已过，请返回列表重新核对。");
        else setBatchError("规则或素材状态已变化，请返回列表重新核对。");
      }
    });
  }

  function openDetail(item: LifecycleItem, trigger: HTMLButtonElement) {
    detailTrigger.current = trigger;
    setMessage("");
    setDetail({ item, preview });
    setDetailOpen(true);
  }

  function storageName(id: string) {
    return storages.find((storage) => String(storage.id) === id)?.name || "未知存储";
  }

  function movePage(action?: () => void) {
    return action
      ? () => {
          clearSelection();
          action();
        }
      : undefined;
  }

  const selectedItems = page.rows.filter((item) => selected.includes(item.asset_id));
  const selectedGroups = (Object.keys(batchLabels) as BatchKind[])
    .map((kind) => ({
      kind,
      items: selectedItems.filter((item) => getAction(item, preview) === kind),
    }))
    .filter(({ items }) => items.length);
  const hasFilter = preview ? Object.values(query).some(Boolean) : Boolean(queueState);
  const showQueueFailures = () => {
    if (busy) return;
    clearSelection();
    if (queueState === "failed") queuePage.refresh();
    if (onOpenFailures) {
      onOpenFailures();
      return;
    }
    setQueueState("failed");
    changePanel("items");
  };
  const batchReview = (
    <LifecycleBatchReview
      open={batchOpen}
      onOpenChange={setBatchOpen}
      batch={batch}
      busy={busy}
      error={batchError}
      invalid={batchInvalid || !writable}
      onConfirm={confirm}
      storageName={storageName}
      finalFocus={() =>
        batchTrigger.current?.isConnected ? batchTrigger.current : heading.current
      }
    />
  );

  return (
    <Tabs
      value={panel}
      onValueChange={(value) => {
        if (value === "preview" || value === "items" || value === "rules") changePanel(value);
      }}
      className="min-w-0 gap-4 sm:gap-6"
    >
      <header className="grid gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            <h2 ref={heading} tabIndex={-1} className="text-lg font-semibold">
              素材清理
            </h2>
            {policy?.mode && (
              <Badge variant="secondary">
                {policy.mode === "observe"
                  ? lifecyclePausedLabel
                  : lifecycleModes[policy.mode].label}
              </Badge>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="ghost" disabled={busy || refreshing} onClick={refresh}>
              <RotateCwIcon /> 刷新
            </Button>
            {writable && policy?.mode && policy.mode !== "observe" && (
              <Button
                size="sm"
                variant="outline"
                disabled={!rulesAvailable || busy || refreshing}
                onClick={() => {
                  setPauseError("");
                  setPause(true);
                }}
              >
                暂停按规则清理
              </Button>
            )}
          </div>
        </div>
        {policy?.mode === "observe" && (
          <p className="text-muted-foreground text-sm">{lifecycleModes.observe.description}</p>
        )}
        {stats && (
          <div className="bg-muted/45 grid gap-x-6 gap-y-3 rounded-xl border px-4 py-3 text-sm tabular-nums sm:grid-cols-3">
            <div className="flex flex-wrap items-center gap-x-2">
              <span>
                <strong className="font-semibold">{stats.failed_count}</strong> 项删除待重试
              </span>
              {stats.failed_count > 0 && (
                <Button size="xs" variant="link" disabled={busy} onClick={showQueueFailures}>
                  查看待重试的删除
                </Button>
              )}
            </div>
            <div>
              <strong className="font-semibold">
                <StorageBytes bytes={stats.pending_bytes} />
              </strong>{" "}
              回收中的素材仍占空间
              <p className="text-muted-foreground text-xs">{stats.pending_count} 项仍计入用量</p>
            </div>
            <div>
              <strong className="font-semibold">
                <StorageBytes bytes={stats.released_bytes} />
              </strong>{" "}
              累计释放空间
            </div>
          </div>
        )}
        {summaryError && (
          <p role="alert" className="text-destructive text-sm">
            规则或用量刷新失败。已显示的数据为上次读取结果。
          </p>
        )}
        {refreshing && !policy && !stats && (
          <div aria-label="正在加载清理概况" className="bg-muted h-16 rounded-xl" />
        )}
      </header>
      <StorageTabsList aria-label="素材清理视图">
        <TabsTrigger value="items" disabled={busy}>
          清理记录
        </TabsTrigger>
        <TabsTrigger value="preview" disabled={busy}>
          清理检查
        </TabsTrigger>
        <TabsTrigger value="rules" disabled={busy}>
          保留与清理规则
        </TabsTrigger>
      </StorageTabsList>
      <TabsContent value="rules" keepMounted>
        {policy?.mode && (
          <LifecyclePolicyForm
            policy={policy}
            writable={writable}
            busy={busy || refreshing}
            available={rulesAvailable}
            save={save}
            reload={refreshSummary}
          />
        )}
      </TabsContent>
      {result && (
        <p role="status" className="text-sm">
          {result}
        </p>
      )}
      {message && (
        <p role="alert" className="text-destructive text-sm">
          {message}
        </p>
      )}
      {panel !== "rules" && (
        <TabsContent value={panel} className="grid min-w-0 gap-3">
          {preview ? (
            <>
              <p className="bg-muted/45 rounded-lg px-4 py-3 text-sm">
                查看结果不会更改素材。纳入旧素材前，需要另行核对并确认。
              </p>
              <form
                className="grid min-w-0 items-end gap-3 @min-[620px]/storage:grid-cols-3"
                onSubmit={(event) => {
                  event.preventDefault();
                  clearSelection();
                  setQuery({ ...draftQuery });
                }}
              >
                <label className="grid min-w-0 gap-1 text-sm">
                  检查结果
                  <select
                    aria-label="检查结果"
                    className={selectClass}
                    value={draftQuery.reason ?? ""}
                    disabled={busy}
                    onChange={(event) =>
                      setDraftQuery({ ...draftQuery, reason: event.target.value || undefined })
                    }
                  >
                    <option value="">全部结果</option>
                    {Object.entries(checkReasons).map(([key, label]) => (
                      <option key={key} value={key}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                <StorageAccountPicker
                  label="所属用户"
                  id={draftQuery.user_id}
                  account={account}
                  disabled={busy}
                  onChange={(option) => {
                    setPickedAccount(option);
                    setDraftQuery((draft) => ({ ...draft, user_id: option?.value }));
                  }}
                />
                <LifecycleBucketPicker
                  storages={storages}
                  value={draftQuery.storage_id}
                  disabled={busy}
                  onChange={(id) => setDraftQuery((draft) => ({ ...draft, storage_id: id }))}
                />
                <div className="col-span-full flex flex-wrap gap-2">
                  <Button type="submit" variant="outline" disabled={busy}>
                    应用筛选
                  </Button>
                  {(hasFilter || Object.values(draftQuery).some(Boolean)) && (
                    <Button
                      type="button"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => {
                        clearSelection();
                        setDraftQuery({});
                        setQuery({});
                      }}
                    >
                      清除筛选
                    </Button>
                  )}
                </div>
              </form>
            </>
          ) : (
            <label className="flex flex-wrap items-center gap-2 text-sm">
              处理状态
              <select
                aria-label="处理状态"
                className={selectClass}
                value={queueState}
                disabled={busy}
                onChange={(event) => {
                  clearSelection();
                  setQueueState(event.target.value);
                }}
              >
                <option value="">全部记录</option>
                {Object.entries(lifecycleStates).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          )}
          <section className="min-w-0 rounded-xl border">
            <CursorPage
              {...page}
              previous={movePage(page.previous)}
              next={movePage(page.next)}
              busy={page.busy || busy}
              rowCount={page.rows.length}
              top
            >
              <select
                aria-label="每页条数"
                className={selectClass}
                value={preview ? previewSize : queueSize}
                disabled={busy}
                onChange={(event) => {
                  clearSelection();
                  (preview ? setPreviewSize : setQueueSize)(Number(event.target.value));
                }}
              >
                {[20, 50, 100].map((size) => (
                  <option key={size} value={size}>
                    每页 {size} 条
                  </option>
                ))}
              </select>
            </CursorPage>
            {!page.rows.length && (
              <div
                className="grid justify-items-center gap-2 px-4 py-10 text-center text-sm"
                role="status"
              >
                {page.busy ? (
                  <div className="bg-muted h-8 w-full rounded-md" aria-label="正在加载记录" />
                ) : page.error ? (
                  "无法加载记录"
                ) : hasFilter ? (
                  "没有符合筛选条件的素材"
                ) : preview ? (
                  "暂无清理检查结果"
                ) : (
                  "还没有清理记录"
                )}
                {!preview && !hasFilter && !page.error && !page.busy && (
                  <Button size="sm" variant="outline" onClick={() => changePanel("preview")}>
                    查看清理检查
                  </Button>
                )}
              </div>
            )}
            <ul
              className="divide-border divide-y"
              aria-label={preview ? "清理检查结果" : "素材清理记录"}
              aria-busy={page.busy}
            >
              {page.rows.map((item) => {
                const action = getAction(item, preview);
                const failure = !preview && item.state === "deleting" && Boolean(item.last_error);
                const deadline = item.state === "trashed" ? item.purge_at : item.expires_at;
                return (
                  <li
                    key={item.asset_id}
                    className="grid min-h-16 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-3 py-3 text-sm sm:grid-cols-[auto_minmax(0,1fr)_minmax(0,0.8fr)_auto] sm:gap-x-4 sm:px-4"
                  >
                    <span className="col-start-1 row-start-1">
                      {action && (
                        <input
                          type="checkbox"
                          aria-label={`选择素材 ${item.asset_id}`}
                          checked={selected.includes(item.asset_id)}
                          className="accent-primary size-4"
                          disabled={busy || page.busy || page.error}
                          onChange={(event) => {
                            const checked = event.target.checked;
                            setSelected((previous) =>
                              checked
                                ? [...previous, item.asset_id]
                                : previous.filter((id) => id !== item.asset_id),
                            );
                          }}
                        />
                      )}
                    </span>
                    <div className="col-start-2 row-start-1 min-w-0">
                      <p className="font-medium">{assetLabel(item)}</p>
                      <p className="text-muted-foreground text-xs wrap-anywhere">
                        {account?.value === item.user_id && `${account.label} · `}
                        {storageName(item.storage_id)} · <StorageBytes bytes={item.byte_size} />
                      </p>
                    </div>
                    <div className="col-start-2 row-start-2 min-w-0 sm:col-start-3 sm:row-start-1">
                      <Badge variant={failure ? "destructive" : "secondary"}>
                        {lifecycleLabel(item, preview)}
                      </Badge>
                      <p className="text-muted-foreground mt-1 text-xs">
                        {deadline && item.state === "trashed" && (preview || item.can_purge)
                          ? `回收站保留至 ${lifecycleTime(deadline)}`
                          : lifecycleExplanation(item, preview)}
                      </p>
                    </div>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="col-start-3 row-start-1 row-span-2 sm:col-start-4 sm:row-span-1"
                      onClick={(event) => openDetail(item, event.currentTarget)}
                    >
                      {preview ? "查看原因" : failure && action ? "查看并处理" : "查看详情"}
                      <ChevronRightIcon />
                    </Button>
                  </li>
                );
              })}
            </ul>
          </section>
          {!!selectedGroups.length && (
            <div className="bg-background sticky bottom-0 z-20 flex flex-wrap items-center justify-between gap-2 rounded-xl border p-3">
              <span className="text-sm">
                已选 {selectedGroups.reduce((count, group) => count + group.items.length, 0)} 项 ·
                当前页
              </span>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="ghost" onClick={clearSelection}>
                  清除选择
                </Button>
                {selectedGroups.map(({ kind, items }) => (
                  <Button
                    key={kind}
                    size="sm"
                    variant={kind === "delete" ? "destructive" : "outline"}
                    disabled={busy || page.busy || page.error}
                    onClick={(event) => prepare(kind, items, event.currentTarget)}
                  >
                    {batchLabels[kind].action}
                  </Button>
                ))}
              </div>
            </div>
          )}
        </TabsContent>
      )}
      <LifecycleDetails
        open={detailOpen}
        onOpenChange={setDetailOpen}
        detail={detail}
        writable={writable}
        busy={busy || page.busy || page.error}
        storageName={storageName}
        error={message}
        action={detail && getAction(detail.item, detail.preview)}
        onPrepare={prepare}
        userLink={userLink}
        userLinkState={{
          storagePosition: {
            view: preview ? "preview" : "items",
            query,
            size: preview ? previewSize : queueSize,
            cursors: page.cursors,
          } satisfies LifecyclePosition,
        }}
        openBucket={
          openBucket &&
          ((id) => {
            setDetailOpen(false);
            openBucket(id);
          })
        }
        finalFocus={() =>
          detailTrigger.current?.isConnected ? detailTrigger.current : heading.current
        }
      >
        {reviewFromDetail && batchReview}
      </LifecycleDetails>
      {!reviewFromDetail && batchReview}
      <Dialog
        open={pause}
        onOpenChange={(next) => {
          if (!busy) setPause(next);
        }}
      >
        <DialogContent>
          <DialogTitle>暂停按规则清理</DialogTitle>
          <DialogDescription>
            暂停后，规则不再触发新的到期通知、移入回收站或永久删除。你仍可查看清理检查结果。用户自行发起的清理以及已经开始的删除可能继续。
          </DialogDescription>
          {pauseError && (
            <p role="alert" className="text-destructive">
              {pauseError}
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => setPause(false)}>
              取消
            </Button>
            <Button
              variant="destructive"
              disabled={busy || !rulesAvailable || !policy}
              onClick={async () => {
                if (!policy) return;
                try {
                  if (await save({ ...policy, mode: "observe" })) {
                    setPause(false);
                    setResult("已暂停按规则清理，仍可查看清理检查。");
                  }
                } catch {
                  setPauseError("暂停失败，请刷新规则后重试。");
                }
              }}
            >
              确认暂停
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Tabs>
  );
}
