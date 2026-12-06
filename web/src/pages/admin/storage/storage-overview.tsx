import { useLayoutEffect, useRef, type ReactElement, type ReactNode } from "react";
import { Link } from "react-router";

import type { StorageOperationsOverview } from "@/api/admin/storage/operations.d";
import type { StoragePreset, StorageView } from "@/api/admin/storage/type.d";
import { listUsers } from "@/api/admin/users";
import type { UserStorageFilter } from "@/api/admin/users/type.d";
import { getLifecycleStats } from "@/api/storage-lifecycle";
import { Button } from "@/components/ui/button";

import { bucketTime } from "./bucket-operations-values";
import { DefaultStorageCard } from "./default-card";
import { StorageAttention } from "./storage-attention";
import { groupInstances } from "./storage-instances-panel";
import { useOverviewResource } from "./use-overview-resource";

async function countAccounts(filter: UserStorageFilter) {
  const { total } = await listUsers({ page: 1, page_size: 1, storage_filter: filter });
  return total;
}

const countOverLimit = () => countAccounts("over_limit");
const countExpanded = () => countAccounts("grant_active");
type NavigateFromOverview = (trigger: HTMLButtonElement) => void;

export function StorageOverview({
  active,
  revision,
  current,
  presets,
  currentLoading,
  currentFailed,
  metrics,
  refresh,
  openBucket,
  openBuckets,
  openSwitchProgress,
  openFailureQueue,
  openRules,
  openQuota,
  usersLink,
  returnAccount,
}: {
  active: boolean;
  revision: number;
  current: StorageView | null;
  presets: StoragePreset[];
  currentLoading: boolean;
  currentFailed: boolean;
  metrics: { overview?: StorageOperationsOverview; loading: boolean; failed: boolean };
  refresh: () => void;
  openBucket: (
    id: number,
    tab: "summary" | "health" | "alerts",
    trigger: HTMLButtonElement,
    storage?: StorageView,
  ) => void;
  openBuckets: () => void;
  openSwitchProgress: () => void;
  openFailureQueue: () => void;
  openRules: () => void;
  openQuota: () => void;
  usersLink: (filters: Record<string, string>) => string;
  returnAccount?: UserStorageFilter;
}) {
  const stats = useOverviewResource(active, revision, getLifecycleStats);
  const overLimit = useOverviewResource(active, revision, countOverLimit);
  const expanded = useOverviewResource(active, revision, countExpanded);
  const { overview } = metrics;
  const currentBucket =
    current && overview?.default_id === current.id
      ? overview.buckets.find(
          (bucket) => bucket.storage_id === current.id && bucket.version === current.version,
        )
      : undefined;
  const refreshing =
    currentLoading || metrics.loading || stats.loading || overLimit.loading || expanded.loading;
  const pendingServices =
    currentBucket && overview && !metrics.failed ? groupInstances(overview).pending.length : 0;
  const origin = useRef<HTMLButtonElement | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const overviewRoot = useRef<HTMLDivElement>(null);
  const lastReturnAccount = useRef<UserStorageFilter | undefined>(undefined);
  const pendingReturnFocus = useRef<UserStorageFilter | undefined>(undefined);
  const overLimitLink = useRef<HTMLAnchorElement>(null);
  const expandedLink = useRef<HTMLAnchorElement>(null);

  useLayoutEffect(() => {
    if (returnAccount && lastReturnAccount.current !== returnAccount) {
      pendingReturnFocus.current = returnAccount;
    }
    lastReturnAccount.current = returnAccount;
    if (!active) return;
    const trigger = origin.current;
    origin.current = null;
    if (trigger) {
      (trigger.isConnected ? trigger : heading.current)?.focus();
    } else if (pendingReturnFocus.current) {
      const filter = pendingReturnFocus.current;
      const link =
        (filter === "over_limit" ? overLimitLink : expandedLink).current ??
        overviewRoot.current?.querySelector<HTMLAnchorElement>(`[data-return-filter="${filter}"]`);
      if (!link?.isConnected) return;
      link?.focus();
      pendingReturnFocus.current = undefined;
    }
  }, [active, expanded.data, overLimit.data, returnAccount]);

  const remember =
    (open: () => void): NavigateFromOverview =>
    (trigger) => {
      origin.current = trigger;
      open();
    };

  return (
    <div
      ref={overviewRoot}
      className="min-w-0 space-y-4 motion-safe:animate-in motion-safe:fade-in motion-safe:duration-120 motion-safe:ease-[cubic-bezier(0.2,0,0,1)]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 ref={heading} tabIndex={-1} className="text-base font-semibold">
          存储概览
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-muted-foreground" role="status">
            {overview
              ? `${metrics.failed ? "桶状态上次采集于" : "桶状态采集于"} ${bucketTime(overview.checked_at)}`
              : metrics.failed
                ? "桶状态暂不可用"
                : "正在采集桶状态"}
          </span>
          <Button
            size="sm"
            variant="outline"
            onClick={refresh}
            disabled={refreshing}
            focusableWhenDisabled
            className="duration-120 ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:transition-none"
          >
            {refreshing ? "正在刷新…" : "刷新概览"}
          </Button>
        </div>
      </div>
      <DefaultStorageCard
        storage={current}
        presets={presets}
        loading={currentLoading}
        failed={currentFailed}
        bucket={currentBucket}
        metricsLoading={metrics.loading}
        metricsFailed={metrics.failed}
        report={
          pendingServices > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
              <p className="text-sm text-status-warning">还有 {pendingServices} 个服务未切换</p>
              <Button
                size="sm"
                variant="ghost"
                onClick={(event) => remember(openSwitchProgress)(event.currentTarget)}
              >
                查看切换进度
              </Button>
            </div>
          )
        }
      >
        {current && (
          <Button
            size="sm"
            variant="outline"
            onClick={(event) => openBucket(current.id, "summary", event.currentTarget, current)}
          >
            查看桶详情
          </Button>
        )}
      </DefaultStorageCard>
      <StorageAttention
        {...metrics}
        stats={stats.data}
        statsLoading={stats.loading}
        statsError={stats.failed}
        overLimit={overLimit}
        expanded={expanded}
        overLimitLink={overLimitLink}
        expandedLink={expandedLink}
        usersLink={usersLink}
        openSwitchProgress={remember(openSwitchProgress)}
        openFailureQueue={remember(openFailureQueue)}
        openBucket={openBucket}
      />
      <section aria-label="存储管理单元" className="divide-y rounded-xl border">
        <WorkspaceRow
          title="用户空间"
          action="管理用户空间"
          link={<Link to={usersLink({ sort: "storage_used" })} />}
          secondary={
            <Button
              size="sm"
              variant="ghost"
              onClick={(event) => remember(openQuota)(event.currentTarget)}
            >
              配额策略
            </Button>
          }
        >
          查用户用量、额度来源和临时扩容。
        </WorkspaceRow>
        <WorkspaceRow title="云空间" action="管理云空间" onOpen={remember(openBuckets)}>
          管理存储服务、默认写入位置与健康检查。
        </WorkspaceRow>
        <WorkspaceRow
          title="清理与释放"
          action="查看空间释放任务"
          onOpen={remember(openFailureQueue)}
          secondary={
            <Button
              size="sm"
              variant="ghost"
              onClick={(event) => remember(openRules)(event.currentTarget)}
            >
              清理规则
            </Button>
          }
        >
          查看失败原因、处理进度和实际结算。
        </WorkspaceRow>
      </section>
    </div>
  );
}

function WorkspaceRow({
  title,
  action,
  children,
  link,
  onOpen,
  secondary,
}: {
  title: string;
  action: string;
  children: ReactNode;
  secondary?: ReactNode;
} & ({ link: ReactElement; onOpen?: never } | { link?: never; onOpen: NavigateFromOverview })) {
  return (
    <section aria-label={title} className="flex min-w-0 flex-wrap items-center gap-3 px-4 py-3">
      <div className="min-w-0 flex-1 basis-44 wrap-anywhere">
        <h3 className="font-medium">{title}</h3>
        <div className="mt-1 text-sm text-muted-foreground">{children}</div>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-1">
        {secondary}
        {link ? (
          <Button size="sm" variant="outline" nativeButton={false} render={link}>
            {action}
          </Button>
        ) : (
          <Button size="sm" variant="outline" onClick={(event) => onOpen?.(event.currentTarget)}>
            {action}
          </Button>
        )}
      </div>
    </section>
  );
}
