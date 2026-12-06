import { ChevronDown } from "lucide-react";
import { useId, useState } from "react";

import type {
  StorageInstanceObservation,
  StorageOperationsOverview,
} from "@/api/admin/storage/operations.d";
import { Tag } from "@/components/admin-ui/tag";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { bucketTime } from "./bucket-operations-values";

const instanceStates = {
  synced: { label: "已同步", tone: "success" },
  pending: { label: "待同步", tone: "warning" },
  expired: { label: "暂无法确认", tone: "neutral" },
} as const;

type InstanceState = keyof typeof instanceStates;
const instancePageSize = 10;
const reportTime = new Intl.DateTimeFormat("zh-CN", {
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

export function groupInstances(overview: StorageOperationsOverview) {
  const sampledAt = Date.parse(overview.checked_at);
  const groups: Record<InstanceState, StorageInstanceObservation[]> = {
    synced: [],
    pending: [],
    expired: [],
  };
  for (const instance of overview.instances) {
    const fresh = sampledAt - Date.parse(instance.observed_at) <= 30_000;
    const matches =
      instance.storage_id === overview.default_id && instance.revision === overview.revision;
    groups[!fresh ? "expired" : matches ? "synced" : "pending"].push(instance);
  }
  return groups;
}

export function StorageInstancesPanel({
  overview,
  loading,
  failed,
  initiallyOpen = false,
}: {
  overview?: StorageOperationsOverview;
  loading: boolean;
  failed: boolean;
  initiallyOpen?: boolean;
}) {
  const [expanded, setExpanded] = useState(initiallyOpen);
  const reportId = useId();
  const groups = overview && groupInstances(overview);
  const pending = groups?.pending.length ?? 0;
  const message =
    failed && !loading
      ? overview
        ? "服务报告刷新失败，显示上次采集结果。"
        : "服务报告暂不可用，请刷新重试。"
      : overview && !groups?.synced.length && !pending
        ? "近期暂无服务上报。"
        : undefined;
  if (!expanded && !initiallyOpen && !pending && !message) return null;

  return (
    <section aria-label="切换进度" className="space-y-2 border-t pt-3">
      {message && (
        <p className="text-sm text-muted-foreground" role="status">
          {message}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        {pending > 0 && !failed && (
          <p className="text-sm font-medium text-status-warning">还有 {pending} 个服务未切换</p>
        )}
        <Button
          size="sm"
          variant="ghost"
          aria-expanded={expanded}
          aria-controls={expanded ? reportId : undefined}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? "收起服务报告" : pending && !failed ? "查看切换进度" : "查看服务报告"}
          <ChevronDown aria-hidden="true" className={cn(expanded && "rotate-180")} />
        </Button>
      </div>
      {expanded && (
        <div
          id={reportId}
          className="rounded-lg bg-muted/50 px-3 py-2 animate-in fade-in duration-180 motion-reduce:animate-none"
        >
          {loading && (
            <p className="text-sm text-muted-foreground" role="status">
              {overview ? "正在刷新服务报告…" : "正在读取服务报告…"}
            </p>
          )}
          {!overview && !loading && !failed && (
            <p className="text-sm text-muted-foreground">等待当前写入位置的服务报告。</p>
          )}
          {overview && groups && <InstanceSnapshot overview={overview} groups={groups} />}
        </div>
      )}
    </section>
  );
}

function InstanceSnapshot({
  overview,
  groups,
}: {
  overview: StorageOperationsOverview;
  groups: ReturnType<typeof groupInstances>;
}) {
  const [showExpired, setShowExpired] = useState(false);
  const listLabel = showExpired ? "暂无法确认的记录" : "近期有更新的服务";
  const bucketNames = new Map(overview.buckets.map((bucket) => [bucket.storage_id, bucket.name]));
  const { synced, pending, expired } = groups;
  const rows = showExpired
    ? expired.map((instance) => ({ instance, state: "expired" as const }))
    : [
        ...pending.map((instance) => ({ instance, state: "pending" as const })),
        ...synced.map((instance) => ({ instance, state: "synced" as const })),
      ];
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs tabular-nums text-muted-foreground">
          采集于 <time dateTime={overview.checked_at}>{bucketTime(overview.checked_at)}</time>
        </p>
        {(showExpired || expired.length > 0) && (
          <Button size="sm" variant="ghost" onClick={() => setShowExpired(!showExpired)}>
            {showExpired ? "返回服务状态" : `查看历史记录（${expired.length}）`}
          </Button>
        )}
      </div>
      {showExpired && expired.length > 0 && (
        <p className="pb-2 text-xs text-muted-foreground">
          这些记录超过 30 秒未更新。这里只保留最近 24 小时的报告，可能包含服务重启前的记录。
        </p>
      )}
      <InstanceList
        key={showExpired ? "expired" : "recent"}
        label={listLabel}
        emptyMessage={showExpired ? "暂无这类记录。" : "暂无近期报告。"}
        rows={rows}
        bucketNames={bucketNames}
        targetRevision={overview.revision}
      />
    </>
  );
}

function InstanceList({
  label,
  emptyMessage,
  rows,
  bucketNames,
  targetRevision,
}: {
  label: string;
  emptyMessage: string;
  rows: { instance: StorageInstanceObservation; state: InstanceState }[];
  bucketNames: Map<number, string>;
  targetRevision: number;
}) {
  const [requestedPage, setRequestedPage] = useState(1);
  const [expandedId, setExpandedId] = useState<string>();
  const pageCount = Math.max(1, Math.ceil(rows.length / instancePageSize));
  const page = Math.min(requestedPage, pageCount);
  const first = (page - 1) * instancePageSize;
  function changePage(next: number) {
    setRequestedPage(next);
    setExpandedId(undefined);
  }

  if (rows.length === 0)
    return <p className="py-3 text-sm text-muted-foreground">{emptyMessage}</p>;
  return (
    <>
      <ul aria-label={label} className="divide-y divide-chrome-border">
        {rows.slice(first, first + instancePageSize).map(({ instance, state }) => (
          <InstanceRow
            key={instance.id}
            instance={instance}
            state={state}
            bucketName={bucketNames.get(instance.storage_id)}
            targetRevision={targetRevision}
            expanded={expandedId === instance.id}
            toggle={() => setExpandedId(expandedId === instance.id ? undefined : instance.id)}
          />
        ))}
      </ul>
      {pageCount > 1 && (
        <nav
          aria-label={`${label}分页`}
          className="flex flex-wrap items-center justify-between gap-2 border-t border-chrome-border pt-3"
        >
          <p role="status" className="text-xs tabular-nums text-muted-foreground">
            第 {page} / {pageCount} 页 · 共 {rows.length} 条
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={page === 1}
              focusableWhenDisabled
              onClick={() => changePage(page - 1)}
            >
              上一页
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={page === pageCount}
              focusableWhenDisabled
              onClick={() => changePage(page + 1)}
            >
              下一页
            </Button>
          </div>
        </nav>
      )}
    </>
  );
}

function InstanceRow({
  instance,
  state,
  bucketName,
  targetRevision,
  expanded,
  toggle,
}: {
  instance: StorageInstanceObservation;
  state: InstanceState;
  bucketName?: string;
  targetRevision: number;
  expanded: boolean;
  toggle: () => void;
}) {
  const detailsId = useId();
  const observedAt = new Date(instance.observed_at);
  return (
    <li className="py-2.5 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <span className="font-medium">{instance.worker ? "接口与后台任务" : "接口服务"}</span>
          <time
            dateTime={instance.observed_at}
            className="text-xs tabular-nums text-muted-foreground"
          >
            最后更新于 {Number.isNaN(observedAt.getTime()) ? "—" : reportTime.format(observedAt)}
          </time>
        </div>
        <div className="ml-auto flex items-center gap-2">
          <Tag tone={instanceStates[state].tone}>{instanceStates[state].label}</Tag>
          <Button
            size="sm"
            variant="ghost"
            aria-expanded={expanded}
            aria-controls={expanded ? detailsId : undefined}
            onClick={toggle}
          >
            {expanded ? "收起详情" : "查看详情"}
          </Button>
        </div>
      </div>
      {expanded && (
        <dl
          id={detailsId}
          className="mt-2 grid gap-x-4 gap-y-2 rounded-lg bg-foreground/4 p-3 text-xs sm:grid-cols-2"
        >
          <InstanceField label="主机名" value={instance.hostname || "—"} />
          <InstanceField label="实例标识" value={instance.id} />
          <InstanceField
            label="最后记录的写入桶"
            value={bucketName ?? (instance.storage_id ? `存储 #${instance.storage_id}` : "未配置")}
          />
          <InstanceField
            label="最后记录的版本 / 当前配置版本"
            value={`${instance.revision} / ${targetRevision}`}
          />
        </dl>
      )}
    </li>
  );
}

function InstanceField({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 wrap-anywhere tabular-nums">{value}</dd>
    </div>
  );
}
