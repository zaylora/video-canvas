import { useRef, useState, type RefObject } from "react";
import { Link } from "react-router";

import type { BucketOperations, StorageOperationsOverview } from "@/api/admin/storage/operations.d";
import type { LifecycleStats } from "@/api/storage-lifecycle";
import { Button, buttonVariants } from "@/components/ui/button";

import { alertLabels } from "./bucket-operations-panel";
import { groupInstances } from "./storage-instances-panel";
import type { OverviewResource } from "./use-overview-resource";

const pageSize = 6;

function bucketPriority(bucket: BucketOperations) {
  if (bucket.alerts.includes("failed")) return bucket.purpose === "default" ? 0 : 2;
  if (bucket.alerts.includes("capacity") || bucket.alerts.includes("growth")) return 5;
  return 6;
}

export function StorageAttention({
  overview,
  loading,
  failed,
  stats,
  statsLoading,
  statsError,
  overLimit,
  expanded,
  overLimitLink,
  expandedLink,
  usersLink,
  openSwitchProgress,
  openFailureQueue,
  openBucket,
}: {
  overview?: StorageOperationsOverview;
  loading: boolean;
  failed: boolean;
  stats?: LifecycleStats;
  statsLoading: boolean;
  statsError: boolean;
  overLimit: OverviewResource<number>;
  expanded: OverviewResource<number>;
  overLimitLink: RefObject<HTMLAnchorElement | null>;
  expandedLink: RefObject<HTMLAnchorElement | null>;
  usersLink: (filters: Record<string, string>) => string;
  openSwitchProgress: (trigger: HTMLButtonElement) => void;
  openFailureQueue: (trigger: HTMLButtonElement) => void;
  openBucket: (id: number, tab: "health" | "alerts", trigger: HTMLButtonElement) => void;
}) {
  const [requestedPage, setRequestedPage] = useState(0);
  const pageIndicator = useRef<HTMLSpanElement>(null);
  const pending = overview ? groupInstances(overview).pending.length : 0;
  const retries = stats?.failed_count ?? 0;
  const buckets = (overview?.buckets ?? []).filter(
    (bucket) => bucket.purpose !== "retired" && bucket.alerts.length > 0,
  );
  const tasks: {
    key: string;
    priority: number;
    title: string;
    description: string;
    label: string;
    open?: (trigger: HTMLButtonElement) => void;
    to?: string;
    ref?: RefObject<HTMLAnchorElement | null>;
  }[] = buckets.map((bucket) => {
    const priority = bucketPriority(bucket);
    const tab = priority === 5 ? "alerts" : "health";
    return {
      key: `bucket:${bucket.storage_id}`,
      priority,
      title: bucket.name,
      description: bucket.alerts.map((alert) => alertLabels[alert]).join(" · "),
      label: tab === "health" ? "查看检测" : "查看告警",
      open: (trigger: HTMLButtonElement) => openBucket(bucket.storage_id, tab, trigger),
    };
  });
  if (pending) {
    tasks.push({
      key: "sync",
      priority: 1,
      title: "写入切换待同步",
      description: `${pending} 个近期上报的服务仍观察到旧配置`,
      label: "查看切换进度",
      open: openSwitchProgress,
    });
  }
  if (retries) {
    tasks.push({
      key: "retry",
      priority: 2,
      title: "删除待重试",
      description: `${retries} 项素材仍占用空间`,
      label: "查看待重试的删除",
      open: openFailureQueue,
    });
  }
  if (overLimit.data) {
    tasks.push({
      key: "over-limit",
      priority: 3,
      title: `用户超额 · ${overLimit.data} 个账号`,
      description: "核对额度来源和在途预留",
      label: "查看超额账号",
      to: usersLink({ storage_filter: "over_limit" }),
      ref: overLimitLink,
    });
  }
  if (expanded.data) {
    tasks.push({
      key: "expanded",
      priority: 4,
      title: `临时扩容 · ${expanded.data} 个账号`,
      description: "查看到期时间和到期后额度",
      label: "查看临时扩容账号",
      to: usersLink({ storage_filter: "grant_active", sort: "grant_expiry" }),
      ref: expandedLink,
    });
  }
  tasks.sort((first, second) => first.priority - second.priority);
  const pageCount = Math.max(1, Math.ceil(tasks.length / pageSize));
  const page = Math.min(requestedPage, pageCount - 1);
  const refreshing = loading || statsLoading || overLimit.loading || expanded.loading;
  const accountStatsError = overLimit.failed || expanded.failed;
  const noTasks = !tasks.length && !failed && !statsError;
  function changePage(next: number) {
    setRequestedPage(next);
    pageIndicator.current?.focus({ preventScroll: true });
  }

  return (
    <section className="min-w-0 space-y-3 rounded-xl border px-4 py-3" aria-label="需要处理">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h3 className="font-medium">待处理</h3>
        {noTasks && (
          <p role="status" className="text-sm text-muted-foreground">
            {refreshing
              ? "正在读取存储状态…"
              : accountStatsError
                ? "部分用户额度待办暂不可用，请刷新后重试。"
                : !stats || !overview?.checked_at || !overview.buckets.length
                  ? "存储状态尚未采集完整。"
                  : "暂无待处理事项。"}
          </p>
        )}
        {tasks.length > 0 && (
          <span className="ml-auto text-xs text-muted-foreground">{tasks.length} 项</span>
        )}
      </div>
      {failed && (
        <p role="status" className="text-sm text-destructive">
          {overview ? "桶状态刷新失败，显示上次采集结果。" : "无法读取桶状态。"}
        </p>
      )}
      {statsError && (
        <p role="status" className="text-sm text-destructive">
          {stats ? "回收统计刷新失败，显示上次结果。" : "无法读取回收统计。"}
        </p>
      )}
      {accountStatsError && tasks.length > 0 && (
        <p role="status" className="text-sm text-destructive">
          部分用户额度待办刷新失败，显示上次结果。
        </p>
      )}
      {tasks.length > 0 && (
        <ul className="divide-y border-t text-sm">
          {tasks.slice(page * pageSize, (page + 1) * pageSize).map((task) => (
            <li
              key={task.key}
              className="flex min-h-11 flex-wrap items-center justify-between gap-2 py-2"
            >
              <div className="min-w-0 flex-1 wrap-anywhere">
                <p className="font-medium">{task.title}</p>
                <p className="text-muted-foreground">{task.description}</p>
              </div>
              {task.to ? (
                <Link
                  ref={task.ref}
                  className={buttonVariants({ size: "sm", variant: "ghost" })}
                  to={task.to}
                  data-return-filter={task.key === "over-limit" ? "over_limit" : "grant_active"}
                  state={{
                    overviewReturnAccount:
                      task.key === "over-limit" ? "over_limit" : "grant_active",
                  }}
                >
                  {task.label}
                </Link>
              ) : (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={(event) => task.open?.(event.currentTarget)}
                >
                  {task.label}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {pageCount > 1 && (
        <div className="flex flex-wrap items-center justify-end gap-2">
          <span
            ref={pageIndicator}
            role="status"
            tabIndex={-1}
            className="text-xs text-muted-foreground"
          >
            第 {page + 1} / {pageCount} 页
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={page === 0}
            onClick={() => changePage(page - 1)}
          >
            上一页
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={page + 1 === pageCount}
            onClick={() => changePage(page + 1)}
          >
            下一页
          </Button>
        </div>
      )}
    </section>
  );
}
