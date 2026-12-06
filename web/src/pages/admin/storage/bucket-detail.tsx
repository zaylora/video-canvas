import { useEffect, useState, type ComponentProps } from "react";

import { getStorageDeleteCheck } from "@/api/admin/storage";
import type { BucketOperations } from "@/api/admin/storage/operations.d";
import type {
  StorageBudget,
  StorageDeleteCheck,
  StoragePreset,
  StorageView,
} from "@/api/admin/storage/type.d";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/admin-ui/sheet";
import { StorageFootprintAudit } from "@/components/storage-breakdown";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsTrigger } from "@/components/ui/tabs";
import { accessLabel, providerLabel, storageLocation } from "@/utils/admin/storage-rules";

import { BucketCapacity } from "./bucket-capacity";
import { BucketAlertsForm, BucketOperationsRow } from "./bucket-operations-panel";
import { BucketDependencies } from "./bucket-operations-values";
import { StorageStatus } from "./storage-status";
import { StorageTabsList } from "./storage-tabs-list";
import { ProcessingCell } from "./storage-table";
import type { useStorageProcessing } from "./use-storage-processing";

export function BucketDetail({
  open,
  storage,
  bucket,
  presets,
  processing,
  writable,
  tab,
  onTab,
  close,
  finalFocus,
  refresh,
  onBudgetSaved,
  edit,
  rotate,
  viewServiceReport,
  onCheck,
  checking,
  failedToLoad,
  retry,
}: {
  open: boolean;
  storage: StorageView | null;
  bucket?: BucketOperations;
  presets: StoragePreset[];
  processing?: ReturnType<typeof useStorageProcessing>;
  writable: boolean;
  tab: string;
  onTab: (tab: string) => void;
  close: () => void;
  finalFocus?: ComponentProps<typeof SheetContent>["finalFocus"];
  refresh: () => void;
  onBudgetSaved: (id: number, budget: StorageBudget) => void;
  edit: (storage: StorageView) => void;
  rotate: (storage: StorageView) => void;
  viewServiceReport?: () => void;
  onCheck?: (storage: StorageView) => void;
  checking?: boolean;
  failedToLoad?: boolean;
  retry?: () => void;
}) {
  const [dependencyCheck, setDependencyCheck] = useState<{
    id: number;
    version?: number;
    attempt: number;
    result?: StorageDeleteCheck;
  }>();
  const [attempt, setAttempt] = useState(0);
  const id = storage?.id;
  const version = storage?.version;
  const canManage = writable && !storage?.retired_at && !failedToLoad;
  const canEdit = !!storage && canManage && !storage.builtin;
  useEffect(() => {
    if (!open || id === undefined || !writable) {
      setDependencyCheck(undefined);
      return;
    }
    let current = true;
    void getStorageDeleteCheck(id).then(
      (result) => {
        if (current) setDependencyCheck({ id, version, attempt, result });
      },
      () => {
        if (current) setDependencyCheck({ id, version, attempt });
      },
    );
    return () => {
      current = false;
    };
  }, [open, id, version, writable, attempt]);

  const check =
    dependencyCheck &&
    dependencyCheck.id === id &&
    dependencyCheck.version === version &&
    dependencyCheck.attempt === attempt
      ? dependencyCheck
      : undefined;
  const dependencies = check?.result;
  const failed = !!check && !dependencies;
  const counts = dependencies?.dependencies;
  const locked = !!storage && (storage.locked || storage.is_default || !dependencies?.deletable);
  const where = storage && storageLocation(storage);
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <SheetContent
        finalFocus={finalFocus}
        className="data-[side=right]:max-sm:w-full data-[side=right]:max-sm:rounded-none"
      >
        <SheetHeader className="flex-row items-start gap-3 pr-14">
          <SheetTitle className="min-w-0 flex-1 py-1 wrap-anywhere">
            {storage?.name ?? bucket?.name ?? "存储桶详情"}
          </SheetTitle>
        </SheetHeader>
        {(!storage || failedToLoad) && (
          <div
            className="flex flex-wrap items-center gap-3 px-4 text-sm text-muted-foreground"
            role="status"
          >
            {failedToLoad
              ? storage
                ? "刷新失败，当前显示上次获取的用量。"
                : "无法读取存储配置。"
              : "正在读取存储配置…"}
            {failedToLoad && (
              <Button variant="outline" size="sm" onClick={retry}>
                重试
              </Button>
            )}
          </div>
        )}
        <Tabs
          value={tab}
          onValueChange={(next) => onTab(String(next))}
          className="min-h-0 gap-4 overflow-auto px-4 pb-4"
        >
          <StorageTabsList aria-label="桶详情">
            <TabsTrigger value="summary">配置摘要</TabsTrigger>
            <TabsTrigger value="health">分项健康</TabsTrigger>
            <TabsTrigger value="dependencies">依赖</TabsTrigger>
            <TabsTrigger value="alerts">告警</TabsTrigger>
          </StorageTabsList>
          <TabsContent value="summary" className="space-y-4">
            {storage && where && (
              <>
                <BucketCapacity
                  key={storage.id}
                  storage={storage}
                  writable={canManage}
                  refresh={refresh}
                  onSaved={onBudgetSaved}
                />
                <section aria-label="基本配置" className="grid gap-4 rounded-xl border p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold">基本配置</h3>
                    {canEdit && (
                      <Button size="sm" onClick={() => edit({ ...storage, locked })}>
                        编辑配置
                      </Button>
                    )}
                  </div>
                  <dl className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <dt className="text-muted-foreground">服务商</dt>
                      <dd>{providerLabel(storage.provider, presets)}</dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground">存储位置</dt>
                      <dd className="wrap-break-word">
                        {where.primary} {where.secondary}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground">访问方式</dt>
                      <dd>{accessLabel(storage)}</dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground">浏览器直传</dt>
                      <dd>
                        {storage.builtin ? "不适用" : storage.direct_upload ? "已启用" : "未启用"}
                      </dd>
                    </div>
                    {processing && (
                      <div>
                        <dt className="text-muted-foreground">图片处理</dt>
                        <dd>
                          <ProcessingCell
                            storage={storage}
                            processors={processing.processors}
                            presets={processing.presets}
                            canWrite={canEdit}
                          />
                        </dd>
                      </div>
                    )}
                  </dl>
                  {storage.builtin && (
                    <p className="text-muted-foreground text-xs">内置存储 · 配置来自 config.yaml</p>
                  )}
                  {storage.retired_at && (
                    <p className="text-muted-foreground text-xs">已退役 · 配置只读</p>
                  )}
                  {canEdit && locked && (
                    <p className="text-muted-foreground text-xs">
                      {storage.is_default
                        ? "当前为默认写入桶"
                        : dependencies?.reason || (failed ? "依赖检查失败" : "正在检查存储依赖")}
                      ，定位字段已锁定。
                    </p>
                  )}
                  {!storage.builtin && (
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
                      <dl className="flex min-w-0 items-baseline gap-2">
                        <dt className="text-muted-foreground shrink-0">凭证</dt>
                        <dd className="wrap-anywhere">
                          {storage.secret_set ? storage.access_key_id || "已配置" : "未配置"}
                        </dd>
                      </dl>
                      {canEdit && (
                        <Button size="sm" variant="ghost" onClick={() => rotate(storage)}>
                          替换凭证
                        </Button>
                      )}
                    </div>
                  )}
                </section>
                <StorageFootprintAudit usage={storage.storage_usage} />
              </>
            )}
          </TabsContent>
          <TabsContent value="health" className="space-y-3">
            {viewServiceReport && (
              <Button size="sm" variant="outline" onClick={viewServiceReport}>
                查看服务报告
              </Button>
            )}
            {bucket ? (
              <BucketOperationsRow bucket={bucket} writable={canManage} refresh={refresh} />
            ) : (
              storage && (
                <section className="flex flex-wrap items-start justify-between gap-3 rounded-lg border p-3">
                  <StorageStatus storage={storage} />
                  {canManage && onCheck && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={checking}
                      onClick={() => onCheck(storage)}
                    >
                      {checking ? "正在测试…" : "测试连接"}
                    </Button>
                  )}
                </section>
              )
            )}
          </TabsContent>
          <TabsContent value="dependencies" className="space-y-3">
            {counts ? (
              <BucketDependencies counts={counts} />
            ) : (
              storage && <p>已登记素材 {storage.asset_count} 项</p>
            )}
            {dependencies?.reason && <p className="text-muted-foreground">{dependencies.reason}</p>}
            {failed && (
              <Button variant="outline" onClick={() => setAttempt((value) => value + 1)}>
                重试依赖检查
              </Button>
            )}
          </TabsContent>
          <TabsContent value="alerts">
            {bucket ? (
              <>
                {writable && bucket.purpose !== "retired" ? (
                  <BucketAlertsForm
                    key={`${bucket.storage_id}:${bucket.thresholds.capacity_bytes}:${bucket.thresholds.growth_bytes}`}
                    bucket={bucket}
                    refresh={refresh}
                  />
                ) : (
                  <p>
                    容量阈值 {bucket.thresholds.capacity_bytes} B · 7 天净增长阈值{" "}
                    {bucket.thresholds.growth_bytes} B
                  </p>
                )}
              </>
            ) : (
              <p>暂无告警数据</p>
            )}
          </TabsContent>
        </Tabs>
      </SheetContent>
    </Sheet>
  );
}
