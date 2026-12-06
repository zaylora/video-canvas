import { useCallback, useState } from "react";

import {
  getAccountLifecycleStats,
  listAccountLifecycle,
  type LifecycleItem,
} from "@/api/storage-lifecycle";
import { StorageBytes } from "@/components/storage-quota-values";
import { Button } from "@/components/ui/button";

import { lifecycleExplanation, lifecycleLabel, lifecycleTime } from "../storage/lifecycle-values";
import { materialKinds } from "./user-storage-materials";
import {
  AccountReconciliationLink,
  accountStoragePageSize,
  StoragePageControls,
  useStorageRequest,
} from "./user-storage-page-state";

const filters = {
  "": "全部记录",
  trashed: "在回收站",
  deleting: "删除处理中",
  failed: "需处理",
  deleted: "已释放",
};

export function UserStorageCleanup({ userId }: { userId: number }) {
  const [filter, setFilter] = useState("");
  const [cursors, setCursors] = useState<string[]>([]);
  const before = cursors.at(-1);
  const load = useCallback(
    () => listAccountLifecycle(userId, filter, before),
    [userId, filter, before],
  );
  const loadStats = useCallback(() => getAccountLifecycleStats(userId), [userId]);
  const { data, error, refresh } = useStorageRequest(load);
  const stats = useStorageRequest(loadStats);
  const rows = data?.slice(0, accountStoragePageSize);
  const hasMore = (data?.length ?? 0) > accountStoragePageSize;

  return (
    <section
      className="bg-card mt-3 grid gap-4 rounded-xl border p-4 sm:p-5"
      aria-labelledby="user-cleanup-heading"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="grid gap-1">
          <h2 id="user-cleanup-heading" className="font-semibold">
            清理进度
          </h2>
          <p className="text-muted-foreground text-sm">
            确认文件完成永久删除后，才会释放账号容量。
          </p>
        </div>
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            refresh();
            stats.refresh();
          }}
        >
          刷新
        </Button>
      </div>
      {stats.data ? (
        <dl className="grid gap-2 sm:grid-cols-3">
          <CleanupMetric label="待释放" detail={`${stats.data.pending_count} 项 · 仍计入用量`}>
            <StorageBytes bytes={stats.data.pending_bytes} />
          </CleanupMetric>
          <CleanupMetric label="删除异常" detail="可查看原任务">
            {stats.data.failed_count} 项
          </CleanupMetric>
          <CleanupMetric label="累计已释放" detail="已确认删除">
            <StorageBytes bytes={stats.data.released_bytes} />
          </CleanupMetric>
        </dl>
      ) : stats.error ? (
        <Button className="w-fit" variant="outline" onClick={stats.refresh}>
          容量摘要读取失败，重试
        </Button>
      ) : (
        <p role="status" className="text-muted-foreground text-sm">
          正在读取容量摘要…
        </p>
      )}
      <label className="flex w-fit flex-wrap items-center gap-2 text-sm">
        记录状态
        <select
          className="border-input bg-background h-8 rounded-md border px-2"
          value={filter}
          onChange={(event) => {
            setFilter(event.target.value);
            setCursors([]);
          }}
        >
          {Object.entries(filters).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {error ? (
        <Button className="w-fit" variant="outline" onClick={refresh}>
          清理记录读取失败，重试
        </Button>
      ) : !rows ? (
        <p role="status" className="text-muted-foreground text-sm">
          正在读取清理记录…
        </p>
      ) : rows.length === 0 ? (
        <p className="text-muted-foreground text-sm">没有符合条件的清理记录。</p>
      ) : (
        <ul className="divide-y">
          {rows.map((item) => (
            <CleanupRow key={item.asset_id} item={item} userId={userId} />
          ))}
        </ul>
      )}
      {(hasMore || cursors.length > 0) && (
        <StoragePageControls
          page={cursors.length + 1}
          hasMore={hasMore}
          onPrev={() => setCursors((value) => value.slice(0, -1))}
          onNext={() => {
            const last = rows?.at(-1);
            if (last) setCursors((value) => [...value, last.asset_id]);
          }}
        />
      )}
    </section>
  );
}

function CleanupMetric({
  label,
  detail,
  children,
}: {
  label: string;
  detail: string;
  children: React.ReactNode;
}) {
  return (
    <div className="bg-muted/40 grid gap-1 rounded-lg px-3 py-2.5">
      <dt className="text-muted-foreground text-sm">{label}</dt>
      <dd className="text-lg font-semibold tabular-nums">{children}</dd>
      <dd className="text-muted-foreground text-xs">{detail}</dd>
    </div>
  );
}

function CleanupRow({ item, userId }: { item: LifecycleItem; userId: number }) {
  const released = item.state === "deleted";
  const pending = item.state === "trashed" || item.state === "deleting";
  const status = released ? "已释放" : lifecycleLabel(item, false);
  return (
    <li className="flex flex-wrap items-start gap-3 py-3 text-sm">
      <div className="grid min-w-36 flex-1 gap-1 wrap-anywhere">
        <p className="font-medium">
          {materialKinds[item.kind ?? ""] ?? "素材"} · {status}
        </p>
        <p className="text-muted-foreground">
          {item.storage_name || "存储位置待核实"} ·{" "}
          {released ? "实际释放 " : pending ? "仍计入已用 " : ""}
          <StorageBytes bytes={item.byte_size} />
        </p>
        {item.state === "trashed" && item.purge_at ? (
          <p>
            计划清理时间 {lifecycleTime(item.purge_at)}。符合恢复条件时，可请用户从个人回收站恢复。
          </p>
        ) : (
          <p>{lifecycleExplanation(item, false)}</p>
        )}
        {item.retry_at && <p>下次重试 {lifecycleTime(item.retry_at)}</p>}
        {item.updated_at && (
          <p className="text-muted-foreground">
            {released ? "释放于" : "最近更新于"} {lifecycleTime(item.deleted_at ?? item.updated_at)}
          </p>
        )}
      </div>
      {(released || item.state === "deleting") && (
        <AccountReconciliationLink userId={userId} assetId={item.asset_id} />
      )}
    </li>
  );
}
