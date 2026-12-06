import { Plus, RefreshCw } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, type ComponentProps } from "react";
import { useSearchParams } from "react-router";

import type { StorageView } from "@/api/admin/storage/type.d";
import { DataPanel, DataPanelPagination } from "@/components/admin-ui/data-panel";
import { ListSearch } from "@/components/admin-ui/list-search";
import { StorageBytes } from "@/components/storage-quota-values";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { formatCount } from "@/utils/admin/storage-rules";

import { getBucketRollbackTarget, type useBucketOverview } from "./bucket-operations-panel";
import { summarizeUsage } from "./bucket-operations-values";
import { StorageInstancesPanel } from "./storage-instances-panel";
import { StorageTable } from "./storage-table";
import type { useStorages } from "./use-storages";

export function StorageServices({
  list,
  metrics,
  intent,
  reportRequest,
  canWrite,
  refresh,
  create,
  actions,
}: {
  list: ReturnType<typeof useStorages>;
  metrics: ReturnType<typeof useBucketOverview>;
  intent: string | null;
  reportRequest: number;
  canWrite: boolean;
  refresh: () => void;
  create: () => void;
  actions: Omit<ComponentProps<typeof StorageTable>["actions"], "rollback">;
}) {
  const [, setParams] = useSearchParams();
  const activeQuery = useRef<URLSearchParams | null>(null);
  const usageRef = useRef<HTMLElement>(null);
  const writingRef = useRef<HTMLLIElement>(null);
  const listingRef = useRef<HTMLElement>(null);
  const { overview, loading, failed } = metrics;
  const retired = list.filters.purpose === "retired";
  const current: StorageView | undefined = retired ? undefined : (list.defaultStorage ?? undefined);
  const currentID = intent === "instances" ? current?.id : undefined;
  useLayoutEffect(() => {
    const target =
      intent === "instances" && !retired
        ? (writingRef.current ?? listingRef.current)
        : intent === "usage"
          ? usageRef.current
          : null;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView?.({ block: "nearest" });
  }, [intent, reportRequest, currentID, retired]);

  const bucket = overview?.buckets.find((row) => row.storage_id === current?.id);
  const matching = bucket?.version === current?.version ? bucket : undefined;
  const report =
    current && overview?.default_id === current.id && (!bucket || matching) ? overview : undefined;
  const rollback = matching && !loading && !failed ? getBucketRollbackTarget(report) : undefined;
  const usage = overview && summarizeUsage(overview.buckets);
  const hasLegacyFilters = Boolean(
    list.filters.provider ||
    (list.filters.purpose && !retired && list.filters.purpose !== "default"),
  );
  const { currentResult, refreshing, requestFailed, setPage } = list;
  const lastPage = currentResult
    ? Math.max(1, Math.ceil(currentResult.total / currentResult.page_size))
    : 1;
  const pageOutOfRange = Boolean(currentResult && currentResult.page > lastPage);
  useEffect(() => {
    if (pageOutOfRange && !refreshing && !requestFailed) setPage(lastPage);
  }, [lastPage, pageOutOfRange, refreshing, requestFailed, setPage]);

  const rows = (currentResult?.list ?? []).filter(
    (storage) =>
      !storage.is_default && storage.id !== current?.id && Boolean(storage.retired_at) === retired,
  );
  const rollbackRow = rows.find((storage) => storage.id === rollback?.id);
  const rollbackMatches =
    rollbackRow &&
    overview?.buckets.some(
      (row) => row.storage_id === rollbackRow.id && row.version === rollbackRow.version,
    );
  const toggleRetired = () => {
    const keys = ["q", "page", "provider", "purpose", "bucketView"];
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        for (const key of keys) next.delete(key);
        if (retired) {
          activeQuery.current?.forEach((value, key) => next.set(key, value));
        } else {
          activeQuery.current = new URLSearchParams();
          for (const key of keys) {
            const value = previous.get(key);
            if (value !== null) activeQuery.current.set(key, value);
          }
          next.set("purpose", "retired");
        }
        return next;
      },
      { replace: true },
    );
  };

  return (
    <div role="region" aria-label="存储服务工作区" className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <section
          aria-label="全站已登记素材"
          ref={usageRef}
          tabIndex={-1}
          className="min-w-0 space-y-1 rounded-sm"
        >
          <div className="flex flex-wrap items-baseline gap-x-2 text-sm text-muted-foreground">
            全站已登记素材
            <span className="text-base font-semibold text-foreground">
              {usage && (!usage.unknown || usage.unknown < usage.assets) ? (
                <StorageBytes bytes={String(usage.used)} />
              ) : loading && !usage ? (
                "正在读取…"
              ) : (
                "暂不可用"
              )}
            </span>
          </div>
          {!!usage?.unknown && (
            <p className="text-xs text-muted-foreground">
              {usage.unknown < usage.assets && "部分数据 · "}
              {formatCount(usage.unknown)} 件素材大小未知
            </p>
          )}
          {failed && usage && !loading && (
            <p role="status" className="text-xs text-muted-foreground">
              用量刷新失败，显示上次采集结果。
            </p>
          )}
        </section>
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={loading || list.refreshing}
            focusableWhenDisabled
            onClick={refresh}
          >
            <RefreshCw aria-hidden="true" /> {loading || list.refreshing ? "正在刷新" : "刷新"}
          </Button>
          {canWrite && (
            <Button size="sm" disabled={list.state !== "ready"} onClick={create}>
              <Plus aria-hidden="true" /> 新建存储
            </Button>
          )}
        </div>
      </div>

      <section
        ref={listingRef}
        tabIndex={-1}
        data-slot="cloud-storage-list"
        aria-label={retired ? "退役记录" : "云存储列表"}
        className={cn("rounded-xl", refreshing && currentResult && "opacity-70")}
      >
        <DataPanel>
          <div className="flex flex-wrap items-center gap-2 px-4 py-3">
            <h3 className="mr-auto font-medium">{retired ? "退役记录" : "云存储列表"}</h3>
            <ListSearch
              key={retired ? "retired" : "active"}
              value={list.q}
              onCommit={list.setQ}
              placeholder={retired ? "搜索退役存储" : "搜索云存储"}
            />
            {hasLegacyFilters && (
              <Button size="sm" variant="outline" onClick={list.clear}>
                清除筛选
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={toggleRetired}>
              {retired ? "返回云存储列表" : "查看退役记录"}
            </Button>
          </div>
          <div className="border-t">
            {requestFailed && (
              <p role="status" className="px-4 py-3 text-sm text-muted-foreground">
                {currentResult
                  ? "列表刷新失败，显示上次结果。"
                  : `无法读取${retired ? "退役记录" : "其他存储"}，请刷新重试。`}
              </p>
            )}
            <StorageTable
              current={current}
              currentRef={writingRef}
              report={
                !retired &&
                (current || intent === "instances") && (
                  <StorageInstancesPanel
                    key={intent === "instances" ? reportRequest : "inline"}
                    overview={report}
                    loading={loading || list.state === "loading"}
                    failed={failed || list.state === "error"}
                    initiallyOpen={intent === "instances"}
                  />
                )
              }
              storages={rows}
              presets={list.presets}
              buckets={overview?.buckets}
              loading={!requestFailed && (!currentResult || pageOutOfRange)}
              listFailed={requestFailed}
              metricsFailed={failed}
              filtering={Boolean(list.q.trim() || hasLegacyFilters)}
              retired={retired}
              onClearFilters={retired ? () => list.setQ("") : list.clear}
              actions={{ ...actions, rollback: rollbackMatches ? rollback : undefined }}
            />
          </div>
          {currentResult &&
            (!pageOutOfRange || requestFailed) &&
            (currentResult.page > 1 || currentResult.total > currentResult.page_size) && (
              <DataPanelPagination
                page={currentResult.page}
                pageSize={currentResult.page_size}
                total={currentResult.total}
                onPageChange={setPage}
                onPageSizeChange={list.setPageSize}
              />
            )}
        </DataPanel>
      </section>
    </div>
  );
}
