import { useCallback, useEffect, useState } from "react";
import { Trash2 } from "lucide-react";

import {
  actOnPersonalLifecycle,
  getPersonalLifecycleStats,
  listPersonalLifecycle,
  type LifecycleItem,
  type LifecycleStats,
} from "@/api/storage-lifecycle";
import { LifecycleItemSummary } from "@/components/storage-lifecycle-item";
import { StorageBytes } from "@/components/storage-quota-values";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";

import { StorageDisclosure } from "./storage-disclosure";

export function PersonalStorageLifecycle({
  revision,
  onStorageChanged,
  remindersOnly = false,
}: {
  revision: number;
  onStorageChanged?: () => void;
  remindersOnly?: boolean;
}) {
  const [items, setItems] = useState<LifecycleItem[]>();
  const [stats, setStats] = useState<LifecycleStats>();
  const [hasMore, setHasMore] = useState(false);
  const [failure, setFailure] = useState(false);
  const [busy, setBusy] = useState(false);
  const [purgeTarget, setPurgeTarget] = useState<LifecycleItem | null>(null);

  const load = useCallback(
    async (before?: string) => {
      setBusy(true);
      setFailure(false);
      try {
        const [page, totals] = await Promise.all([
          listPersonalLifecycle(before),
          remindersOnly ? undefined : getPersonalLifecycleStats(),
        ]);
        setStats(totals);
        setItems((current) => (before ? [...(current ?? []), ...page] : page));
        setHasMore(page.length === 100);
      } catch {
        setFailure(true);
      } finally {
        setBusy(false);
      }
    },
    [remindersOnly],
  );

  useEffect(() => {
    void load();
  }, [load, revision]);

  const mutate = async (item: LifecycleItem, action: "keep" | "restore" | "purge") => {
    setBusy(true);
    setFailure(false);
    try {
      await actOnPersonalLifecycle(item.asset_id, action);
      await load();
      if (action === "purge") onStorageChanged?.();
    } catch {
      setFailure(true);
      setBusy(false);
    }
  };

  const visible =
    items?.filter((item) =>
      remindersOnly ? item.state === "notified" : item.state !== "deleted",
    ) ?? [];
  const reminders = visible.filter((item) => item.state === "notified").length;

  if (remindersOnly && !failure && reminders === 0 && !hasMore) return null;

  return (
    <StorageDisclosure
      icon={Trash2}
      title={remindersOnly ? "到期提醒" : "到期提醒与回收站"}
      description={
        reminders > 0
          ? `${reminders} 项素材即将到期`
          : stats?.pending_count
            ? `${stats.pending_count} 项素材待释放空间`
            : remindersOnly
              ? "查看即将到期的素材"
              : "恢复或清理回收站中的素材"
      }
      open={reminders > 0 || undefined}
    >
      {!remindersOnly && (
        <p className="text-muted-foreground mt-2 text-xs">
          回收站和待确认删除的素材仍计入已用空间。
        </p>
      )}
      {stats && stats.pending_count > 0 && (
        <p className="text-muted-foreground text-xs tabular-nums">
          待释放 {stats.pending_count} 项 · <StorageBytes bytes={stats.pending_bytes} />
        </p>
      )}
      {failure && (
        <p role="alert" className="text-destructive text-xs">
          {remindersOnly ? "暂时无法更新到期提醒。" : "暂时无法更新回收站。"}
          <Button variant="link" size="sm" onClick={() => void load()}>
            重试加载
          </Button>
        </p>
      )}
      {busy && !items && (
        <p role="status" className="text-muted-foreground mt-2 text-xs">
          {remindersOnly ? "正在加载到期提醒" : "正在加载回收站"}
        </p>
      )}
      {items && visible.length === 0 && !hasMore && (
        <p className="text-muted-foreground mt-2 text-xs">
          {remindersOnly ? "暂无即将到期的素材" : "暂无待处理素材"}
        </p>
      )}
      <ul className="divide-border divide-y" aria-busy={busy}>
        {visible.map((item) => (
          <li
            className="flex flex-wrap items-center justify-between gap-2 py-2"
            key={item.asset_id}
          >
            <LifecycleItemSummary item={item} />
            {item.state === "notified" && (
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => void mutate(item, "keep")}
              >
                保留
              </Button>
            )}
            {item.state === "trashed" && (
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => void mutate(item, "restore")}
                >
                  恢复
                </Button>
                {item.can_purge && (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={() => setPurgeTarget(item)}
                  >
                    永久删除
                  </Button>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
      {hasMore && (
        <Button
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={() => void load(items?.at(-1)?.asset_id)}
        >
          加载更多
        </Button>
      )}
      <AlertDialog
        open={purgeTarget !== null}
        onOpenChange={(open) => !open && setPurgeTarget(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>永久删除这项素材？</AlertDialogTitle>
            <AlertDialogDescription>
              提交后无法恢复。确认对象已删除后释放{" "}
              <StorageBytes bytes={purgeTarget?.byte_size ?? "0"} /> 空间。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={busy}
              onClick={() => {
                if (purgeTarget) void mutate(purgeTarget, "purge");
                setPurgeTarget(null);
              }}
            >
              确认永久删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </StorageDisclosure>
  );
}
