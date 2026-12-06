import type { StorageQuota } from "@/api/storage-usage";
import { storageUsageLabel } from "@/utils/storage/usage";

const sourceLabels = { default: "全站默认", plan: "套餐", override: "长期覆盖" };

export function StorageBytes({
  bytes,
  fallback = "未设上限",
}: {
  bytes: string | null;
  fallback?: string;
}) {
  if (bytes === null) return <span>{fallback}</span>;
  const usage = storageUsageLabel({ used_bytes: bytes, asset_count: 0, unknown_size_count: 0 });
  return <span title={usage.exact}>{usage.value}</span>;
}

export function StorageQuotaMetadata({ quota }: { quota: StorageQuota }) {
  return (
    <div className="text-muted-foreground flex flex-wrap gap-x-4 gap-y-1 text-xs tabular-nums">
      <p>配额来源 · {sourceLabels[quota.source]}</p>
      {quota.checked_at && (
        <p>
          统计于{" "}
          <time dateTime={quota.checked_at}>
            {new Date(quota.checked_at).toLocaleString("zh-CN")}
          </time>
        </p>
      )}
    </div>
  );
}
