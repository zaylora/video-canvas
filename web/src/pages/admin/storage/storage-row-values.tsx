import type { BucketOperations } from "@/api/admin/storage/operations.d";
import type { StoragePreset, StorageView } from "@/api/admin/storage/type.d";
import { Tag } from "@/components/admin-ui/tag";
import { StorageUsageValue } from "@/components/storage-usage-value";
import { cn } from "@/lib/utils";
import { formatCount, providerLabel } from "@/utils/admin/storage-rules";

import { healthLabels } from "./bucket-operations-panel";
import { bucketTime } from "./bucket-operations-values";

export function BucketStorageIdentity({
  storage,
  presets,
  prominent,
}: {
  storage: StorageView;
  presets: StoragePreset[];
  prominent?: boolean;
}) {
  return (
    <div className="min-w-0 wrap-anywhere">
      <p className={prominent ? "text-[22px] leading-tight font-semibold" : "text-sm font-medium"}>
        {storage.name}
      </p>
      <p className="mt-0.5 text-xs text-muted-foreground">
        {providerLabel(storage.provider, presets)}
        {storage.region && ` · ${storage.region}`}
      </p>
    </div>
  );
}

export function BucketRegisteredUsage({
  storage,
  bucket,
  prominent,
}: {
  storage: StorageView;
  bucket?: BucketOperations;
  prominent?: boolean;
}) {
  const usage = storage.storage_usage ?? bucket?.usage;
  const count = usage?.asset_count ?? storage.asset_count;
  const allSizesUnknown = Boolean(usage?.unknown_size_count && usage.unknown_size_count === count);
  return (
    <div>
      <div
        className={cn(
          "text-sm font-medium",
          prominent && "text-[22px] leading-tight [&_span_span+span]:text-xs",
        )}
      >
        {usage && !allSizesUnknown ? <StorageUsageValue usage={usage} /> : "暂不可用"}
      </div>
      <p className="mt-0.5 text-xs text-muted-foreground">
        {count == null ? "素材数暂不可用" : `${formatCount(count)} 件素材`}
        {allSizesUnknown && " · 大小均未知"}
      </p>
    </div>
  );
}

export function BucketConnection({
  storage,
  bucket,
  loading,
  failed,
}: {
  storage: StorageView;
  bucket?: BucketOperations;
  loading?: boolean;
  failed?: boolean;
}) {
  const check = storage.check;
  const useCheck =
    check && (!bucket?.checked_at || Date.parse(check.at) > Date.parse(bucket.checked_at));
  const health = useCheck ? (check.ok ? "healthy" : "failed") : bucket?.health;
  const checkedAt = useCheck ? check.at : bucket?.checked_at;
  const label =
    health === "healthy"
      ? "连接正常"
      : health
        ? healthLabels[health]
        : failed
          ? "检测状态暂不可用"
          : loading
            ? "正在读取检测状态"
            : "未检测";
  return (
    <div className="min-w-0">
      <Tag
        tone={
          health === "healthy"
            ? "success"
            : health === "failed" || health === "stale"
              ? "warning"
              : "neutral"
        }
      >
        {label}
      </Tag>
      {checkedAt && <p className="mt-0.5 text-xs text-muted-foreground">{bucketTime(checkedAt)}</p>}
      {failed && checkedAt && (
        <p role="status" className="mt-0.5 text-xs text-muted-foreground">
          刷新失败，显示上次检测
        </p>
      )}
    </div>
  );
}
