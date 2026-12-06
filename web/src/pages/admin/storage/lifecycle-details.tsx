import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { Link } from "react-router";

import {
  listLifecycleAudit,
  type LifecycleAudit,
  type LifecycleBatch,
  type LifecycleItem,
} from "@/api/storage-lifecycle";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/components/admin-ui/dialog";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/admin-ui/sheet";
import { DialogSession } from "@/components/dialog-session";
import { StorageBytes } from "@/components/storage-quota-values";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DURATION, EASE_OUT_CSS, ms } from "@/lib/motion";

import { useLifecycleAccount } from "./storage-picker";
import {
  assetLabel,
  batchLabels,
  lifecycleExplanation,
  lifecycleLabel,
  lifecycleTime,
} from "./lifecycle-values";

const sheetMotion = {
  "--lifecycle-enter": ms(DURATION.slow),
  "--lifecycle-exit": ms(DURATION.slowExit),
  "--lifecycle-ease": EASE_OUT_CSS,
} as CSSProperties;

const eventLabels: Record<string, string> = {
  notified: "发送到期通知",
  kept: "保留素材",
  keep: "保留素材",
  restore: "恢复素材",
  restored: "恢复素材",
  trashed: "移入回收站",
  trash: "移入回收站",
  protected: "重新检查后保留素材",
  delete: "已安排永久删除",
  deleting: "已安排永久删除",
  purge: "已安排永久删除",
  delete_started: "开始删除原文件",
  deleted: "确认删除并释放容量",
  delete_retry: "删除待重试",
  retry_requested: "已安排重试",
};

function LifecycleTimeline({ id }: { id: string }) {
  const [events, setEvents] = useState<LifecycleAudit[]>();
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    void listLifecycleAudit(id).then(
      (next) => {
        if (active) setEvents(next);
      },
      () => {
        if (active) setError(true);
      },
    );
    return () => {
      active = false;
    };
  }, [id, attempt]);
  return (
    <section className="grid gap-2">
      <h3 className="font-medium">清理进度</h3>
      {error ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <p role="alert" className="text-destructive">
            无法加载清理进度
          </p>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setError(false);
              setAttempt((value) => value + 1);
            }}
          >
            重新加载
          </Button>
        </div>
      ) : !events ? (
        <p role="status" className="text-muted-foreground">
          正在加载清理进度
        </p>
      ) : !events.length ? (
        <p className="text-muted-foreground">暂无清理进度</p>
      ) : (
        <ol className="border-border ml-1 grid gap-3 border-l pl-4">
          {events.map((event, index) => (
            <li key={`${event.created_at}-${index}`}>
              <p>{eventLabels[event.action] ?? "处理记录"}</p>
              <p className="text-muted-foreground text-xs tabular-nums">
                <time dateTime={event.created_at}>{lifecycleTime(event.created_at)}</time> ·{" "}
                {event.actor_id === "0" ? "系统" : `用户 #${event.actor_id}`}
              </p>
              {event.detail && (
                <details className="text-muted-foreground mt-1 text-xs wrap-anywhere">
                  <summary className="cursor-pointer">原始记录</summary>
                  {event.action} · {event.detail}
                </details>
              )}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

export function LifecycleDetails({
  open,
  onOpenChange,
  detail,
  writable,
  busy,
  storageName,
  error,
  action,
  onPrepare,
  userLink,
  userLinkState,
  openBucket,
  finalFocus,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  detail?: { item: LifecycleItem; preview: boolean };
  writable: boolean;
  busy: boolean;
  storageName: (id: string) => string;
  error: string;
  action?: LifecycleBatch["kind"];
  onPrepare: (
    kind: LifecycleBatch["kind"],
    scope: LifecycleItem[],
    trigger: HTMLButtonElement,
  ) => void;
  finalFocus: () => HTMLElement | null;
  userLink?: (id: string) => string;
  userLinkState?: unknown;
  openBucket?: (id: number) => void;
  children?: ReactNode;
}) {
  const item = detail?.item;
  const account = useLifecycleAccount(open ? item?.user_id : undefined);
  const preview = Boolean(detail?.preview);
  const deadline = item?.state === "trashed" ? item.purge_at : item?.expires_at;
  const storageId = Number(item?.storage_id);
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        finalFocus={finalFocus}
        style={sheetMotion}
        className="duration-(--lifecycle-enter) ease-(--lifecycle-ease) data-ending-style:duration-(--lifecycle-exit) data-[side=right]:max-sm:inset-y-0 data-[side=right]:max-sm:right-0 data-[side=right]:max-sm:w-full data-[side=right]:max-sm:rounded-none data-[side=right]:motion-reduce:data-ending-style:translate-x-0 data-[side=right]:motion-reduce:data-starting-style:translate-x-0"
      >
        <SheetHeader className="pr-14">
          <SheetTitle>{preview ? "清理检查详情" : "素材清理详情"}</SheetTitle>
          {item && (
            <SheetDescription>
              {account?.label ?? "所属账号"} · {storageName(item.storage_id)}
            </SheetDescription>
          )}
        </SheetHeader>
        <DialogSession open={open}>
          {item && (
            <div className="grid min-h-0 gap-5 overflow-y-auto px-4 pb-5">
              <section className="bg-muted/50 grid gap-2 rounded-xl p-4">
                <Badge variant="secondary">{lifecycleLabel(item, preview)}</Badge>
                <p>{lifecycleExplanation(item, preview)}</p>
                <p className="text-muted-foreground text-xs tabular-nums">
                  <StorageBytes bytes={item.byte_size} /> ·{" "}
                  {item.state === "deleted" ? "容量已释放" : "仍计入用量"}
                </p>
                {deadline && (item.state !== "trashed" || preview || item.can_purge) && (
                  <p className="text-muted-foreground text-xs">
                    {item.state === "trashed" ? "回收站保留至" : "到期时间"}{" "}
                    <time dateTime={deadline}>{lifecycleTime(deadline)}</time>
                  </p>
                )}
              </section>
              <div className="flex flex-wrap gap-2">
                {action && (
                  <Button
                    size="sm"
                    variant={action === "delete" ? "destructive" : "outline"}
                    disabled={busy}
                    onClick={(event) => onPrepare(action, [item], event.currentTarget)}
                  >
                    {batchLabels[action].action}
                  </Button>
                )}
                {userLink &&
                  /^[1-9][0-9]*$/.test(item.user_id) &&
                  Number.isSafeInteger(Number(item.user_id)) && (
                    <Button
                      nativeButton={false}
                      size="sm"
                      variant="outline"
                      render={<Link to={userLink(item.user_id)} state={userLinkState} />}
                    >
                      查看所属账号
                    </Button>
                  )}
                {openBucket && storageId > 0 && Number.isSafeInteger(storageId) && (
                  <Button size="sm" variant="outline" onClick={() => openBucket(storageId)}>
                    检查原桶
                  </Button>
                )}
              </div>
              {error && (
                <p role="alert" className="text-destructive">
                  {error}
                </p>
              )}
              {!preview && writable && <LifecycleTimeline key={item.asset_id} id={item.asset_id} />}
              <details className="rounded-lg border p-3">
                <summary className="cursor-pointer font-medium">排查信息</summary>
                <dl className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs wrap-anywhere">
                  <dt>素材编号</dt>
                  <dd>{item.asset_id}</dd>
                  <dt>用户编号</dt>
                  <dd>{item.user_id}</dd>
                  <dt>存储桶编号</dt>
                  <dd>{item.storage_id}</dd>
                  {item.reference_source && (
                    <>
                      <dt>使用记录来源</dt>
                      <dd>{item.reference_source}</dd>
                    </>
                  )}
                  {item.last_error && (
                    <>
                      <dt>原始错误码</dt>
                      <dd>{item.last_error}</dd>
                      <dt>尝试次数</dt>
                      <dd>{item.attempts}</dd>
                    </>
                  )}
                </dl>
              </details>
            </div>
          )}
        </DialogSession>
      </SheetContent>
      {children}
    </Sheet>
  );
}

export function LifecycleBatchReview({
  open,
  onOpenChange,
  batch,
  busy,
  invalid,
  error,
  onConfirm,
  storageName,
  finalFocus,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  batch?: LifecycleBatch;
  busy: boolean;
  invalid: boolean;
  error: string;
  onConfirm: () => void;
  storageName: (id: string) => string;
  finalFocus: () => HTMLElement | null;
}) {
  const labels = batch && batchLabels[batch.kind];
  const bytes = batch?.items.reduce((total, item) => total + BigInt(item.byte_size), 0n).toString();
  const cancel = () => onOpenChange(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) onOpenChange(next);
      }}
    >
      <DialogContent finalFocus={finalFocus} className="flex max-h-[85svh] flex-col sm:max-w-lg">
        <DialogTitle className="pr-8">{labels?.title}</DialogTitle>
        <DialogDescription>{labels?.consequence}</DialogDescription>
        <div className="min-h-0 space-y-3 overflow-y-auto">
          {batch && (
            <>
              <div className="bg-muted grid gap-1 rounded-lg p-3">
                <p className="font-medium tabular-nums">
                  {batch.items.length} 项 · <StorageBytes bytes={bytes ?? null} />
                </p>
                <p className="text-muted-foreground text-xs">
                  请在 <time dateTime={batch.expires_at}>{lifecycleTime(batch.expires_at)}</time>{" "}
                  前确认
                </p>
              </div>
              <details className="rounded-lg border p-3">
                <summary className="cursor-pointer">查看本次素材</summary>
                <ul className="divide-border mt-2 divide-y">
                  {batch.items.map((item) => (
                    <li key={item.asset_id} className="py-2 text-xs wrap-anywhere">
                      <p>
                        {assetLabel(item)} · 用户 #{item.user_id} · {storageName(item.storage_id)} ·{" "}
                        <StorageBytes bytes={item.byte_size} />
                      </p>
                      <p className="text-muted-foreground">素材 #{item.asset_id}</p>
                    </li>
                  ))}
                </ul>
              </details>
            </>
          )}
          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={cancel}>
            取消
          </Button>
          <Button
            variant={batch?.kind === "delete" ? "destructive" : "default"}
            disabled={busy || invalid || !batch?.items.length}
            onClick={onConfirm}
          >
            {labels?.confirm}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
