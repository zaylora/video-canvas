import type { ReactNode } from "react";

import type { BucketOperations } from "@/api/admin/storage/operations.d";
import type { StoragePreset, StorageView } from "@/api/admin/storage/type.d";
import { Notice } from "@/components/admin-ui/notice";
import { Skeleton } from "@/components/ui/skeleton";

import {
  BucketConnection,
  BucketRegisteredUsage,
  BucketStorageIdentity,
} from "./storage-row-values";

export function DefaultStorageCard({
  storage,
  presets,
  bucket,
  loading,
  failed,
  metricsLoading,
  metricsFailed,
  report,
  children,
}: {
  storage: StorageView | null;
  presets: StoragePreset[];
  bucket?: BucketOperations;
  loading: boolean;
  failed: boolean;
  metricsLoading: boolean;
  metricsFailed: boolean;
  report?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <section
      aria-label="当前写入"
      className="min-w-0 space-y-4 rounded-xl border p-5"
      data-slot="default-storage-card"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium">当前写入</h3>
        {children}
      </div>
      {storage ? (
        <>
          <dl className="grid grid-cols-2 gap-4 @min-[40rem]/storage:grid-cols-3">
            <div className="col-span-2 min-w-0 @min-[40rem]/storage:col-span-1">
              <dt className="mb-1 text-xs text-muted-foreground">写入位置</dt>
              <dd>
                <BucketStorageIdentity storage={storage} presets={presets} prominent />
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="mb-1 text-xs text-muted-foreground">已登记用量</dt>
              <dd>
                <BucketRegisteredUsage storage={storage} bucket={bucket} prominent />
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="mb-1 text-xs text-muted-foreground">最近连接检测</dt>
              <dd>
                <BucketConnection
                  storage={storage}
                  bucket={bucket}
                  loading={metricsLoading}
                  failed={metricsFailed}
                />
              </dd>
            </div>
          </dl>
          {storage.provider === "local" && (
            <Notice tone="warning" title="当前写入本地磁盘。">
              多实例部署请核对共享目录和读取条件。上游 AI 平台无法访问本地地址。
            </Notice>
          )}
        </>
      ) : loading ? (
        <Skeleton className="h-20" aria-label="正在读取当前写入位置" />
      ) : (
        <p role="status" className="text-sm text-muted-foreground">
          {failed ? "无法读取当前写入位置，请刷新。" : "尚未找到当前写入位置。"}
        </p>
      )}
      {report}
    </section>
  );
}
