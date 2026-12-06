import { useEffect, useState } from "react";
import { toast } from "sonner";

import {
  getStorageOverview,
  probeBucketHealth,
  setBucketAlerts,
} from "@/api/admin/storage/operations";
import type { BucketOperations, StorageOperationsOverview } from "@/api/admin/storage/operations.d";
import { Tag } from "@/components/admin-ui/tag";
import { StorageUsageValue } from "@/components/storage-usage-value";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

import { BucketProbeSteps, bucketTime, formatBucketDelta } from "./bucket-operations-values";
import type { BucketSwitchTarget } from "./bucket-switch-dialog";

export const purposes = {
  default: "当前写入",
  historical: "历史素材",
  standby: "备用",
  retired: "已退役",
};
export const healthLabels = {
  healthy: "服务端检测通过",
  failed: "检测失败",
  stale: "数据过期",
  unchecked: "未检测",
};
export const alertLabels = {
  capacity: "容量已达阈值",
  growth: "7 天增长已达阈值",
  failed: "存储链路失败",
  stale: "检测数据过期",
};

export function useBucketOverview(revision: number) {
  const [snapshot, setSnapshot] = useState<{
    overview?: StorageOperationsOverview;
    failed: boolean;
    revision: number;
  }>();
  useEffect(() => {
    let active = true;
    void getStorageOverview().then(
      (result) => {
        if (active) setSnapshot({ overview: result, failed: false, revision });
      },
      () => {
        if (active) {
          setSnapshot((previous) => ({ overview: previous?.overview, failed: true, revision }));
        }
      },
    );
    return () => {
      active = false;
    };
  }, [revision]);
  return {
    overview: snapshot?.overview,
    failed: snapshot?.failed ?? false,
    loading: snapshot?.revision !== revision,
  };
}

export function getBucketRollbackTarget(
  overview?: StorageOperationsOverview,
): BucketSwitchTarget | undefined {
  const previous = overview?.buckets.find((bucket) => bucket.storage_id === overview.previous_id);
  if (
    !overview ||
    !previous ||
    previous.storage_id === overview.default_id ||
    previous.purpose === "retired"
  )
    return undefined;
  return { id: previous.storage_id, name: previous.name, observedRevision: overview.revision };
}

export function BucketOperationsRow({
  bucket,
  writable,
  refresh,
}: {
  bucket: BucketOperations;
  writable: boolean;
  refresh: () => void;
}) {
  const [checking, setChecking] = useState(false);
  async function check() {
    setChecking(true);
    try {
      await probeBucketHealth(bucket.storage_id);
    } finally {
      refresh();
      setChecking(false);
    }
  }
  return (
    <section className="rounded-lg border p-3">
      <div>
        <span className="ml-1 inline-flex flex-wrap items-center gap-2 align-middle text-sm">
          <span className="font-medium">{bucket.name}</span>
          <Tag>{purposes[bucket.purpose]}</Tag>
          <Tag
            tone={
              bucket.health === "failed"
                ? "danger"
                : bucket.health === "stale"
                  ? "warning"
                  : "neutral"
            }
          >
            {healthLabels[bucket.health]}
          </Tag>
          <StorageUsageValue usage={bucket.usage} />
          {bucket.alerts.map((alert) => (
            <Tag key={alert} tone="warning">
              {alertLabels[alert]}
            </Tag>
          ))}
        </span>
      </div>
      <div className="mt-3 grid gap-3 text-sm">
        <div className="grid grid-cols-2 gap-2 text-muted-foreground sm:grid-cols-3">
          <span>登记素材 {bucket.usage.asset_count} 件</span>
          <span title={bucketTime(bucket.growth_from)}>
            7 天净增长{" "}
            {bucket.net_growth === null ? "等待历史样本" : formatBucketDelta(bucket.net_growth)}
          </span>
          <span>24 小时失败生成 {bucket.failed_tasks} 项</span>
          <span>最近写入 {bucketTime(bucket.last_write)}</span>
          <span>检测时间 {bucketTime(bucket.checked_at)}</span>
        </div>
        <BucketProbeSteps probe={bucket.probe} />
        <p className="text-xs text-muted-foreground">
          浏览器跨域上传、图片处理与 worker 实际取件回存需在部署环境验证。
        </p>
        {writable && bucket.purpose !== "retired" && (
          <>
            <Button
              size="sm"
              variant="outline"
              className="w-fit"
              disabled={checking}
              onClick={() => {
                void check().catch(() => undefined);
              }}
            >
              {checking ? "正在测试…" : "测试连接"}
            </Button>
          </>
        )}
      </div>
    </section>
  );
}

export function BucketAlertsForm({
  bucket,
  refresh,
}: {
  bucket: BucketOperations;
  refresh: () => void;
}) {
  const [capacity, setCapacity] = useState(String(bucket.thresholds.capacity_bytes));
  const [growth, setGrowth] = useState(String(bucket.thresholds.growth_bytes));
  const [busy, setBusy] = useState(false);
  const valid = [capacity, growth].every(
    (value) => /^\d+$/.test(value) && Number.isSafeInteger(Number(value)),
  );
  async function save() {
    if (!valid) return;
    setBusy(true);
    try {
      await setBucketAlerts(bucket.storage_id, {
        capacity_bytes: Number(capacity),
        growth_bytes: Number(growth),
      });
      toast.success("桶告警阈值已保存");
      refresh();
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      className="grid gap-2 sm:grid-cols-[1fr_1fr_auto] sm:items-end"
      onSubmit={(event) => {
        event.preventDefault();
        void save().catch(() => undefined);
      }}
    >
      <label className="grid gap-1">
        容量阈值（B）
        <Input
          inputMode="numeric"
          value={capacity}
          onChange={(event) => setCapacity(event.target.value)}
        />
      </label>
      <label className="grid gap-1">
        7 天净增长阈值（B）
        <Input
          inputMode="numeric"
          value={growth}
          onChange={(event) => setGrowth(event.target.value)}
        />
      </label>
      <Button size="sm" type="submit" variant="outline" disabled={busy || !valid}>
        保存告警
      </Button>
      <p className="text-xs text-muted-foreground sm:col-span-3">填 0 关闭对应阈值。</p>
    </form>
  );
}
