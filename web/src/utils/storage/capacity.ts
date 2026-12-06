import { hasStorageQuota, type StorageCategoryKind, type StorageUsage } from "@/api/storage-usage";

type CapacityStatus = "normal" | "near-limit" | "full" | "reference";
type CompositionKind = StorageCategoryKind | "unclassified" | "reserved" | "free";

type CompositionRow = {
  kind: CompositionKind;
  bytes: bigint;
  count?: number;
  unknown?: number;
};

const percentFormat = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });

function percent(bytes: bigint, total: bigint) {
  return total > 0n ? (Number(bytes) * 100) / Number(total) : 0;
}

function shareLabel(bytes: bigint, total: bigint) {
  if (total === 0n) return "—";
  const share = percent(bytes, total);
  return share > 0 && share < 0.01 ? "<0.01%" : `${percentFormat.format(share)}%`;
}

function classificationRows(usage: StorageUsage, used: bigint): CompositionRow[] {
  const categories = usage.breakdown?.categories ?? [];
  const rows: CompositionRow[] = categories
    .filter((category) => category.asset_count > 0 || BigInt(category.used_bytes) > 0n)
    .map((category) => ({
      kind: category.kind,
      bytes: BigInt(category.used_bytes),
      count: category.asset_count,
      unknown: category.unknown_size_count,
    }));
  const remainingBytes = used - rows.reduce((total, row) => total + row.bytes, 0n);
  const remainingCount =
    usage.asset_count - rows.reduce((total, row) => total + (row.count ?? 0), 0);
  const remainingUnknown =
    usage.unknown_size_count - rows.reduce((total, row) => total + (row.unknown ?? 0), 0);
  if (remainingBytes > 0n || remainingCount > 0 || remainingUnknown > 0) {
    rows.push({
      kind: "unclassified",
      bytes: remainingBytes > 0n ? remainingBytes : 0n,
      count: Math.max(0, remainingCount),
      unknown: Math.max(0, remainingUnknown),
    });
  }
  return rows.sort((left, right) =>
    left.bytes > right.bytes ? -1 : left.bytes < right.bytes ? 1 : 0,
  );
}

function capacityStatus(
  enforced: boolean,
  available: string | null,
  committed: bigint,
  limit: bigint,
): CapacityStatus {
  if (!enforced) return "reference";
  if (available === "0") return "full";
  return committed * 100n >= limit * 90n ? "near-limit" : "normal";
}

export function getStorageComposition(usage: StorageUsage, budgetBytes?: string | null) {
  const budgetMode = budgetBytes !== undefined;
  const quota = !budgetMode && hasStorageQuota(usage) ? usage : null;
  const unknown = usage.unknown_size_count > 0;
  const used = BigInt(usage.used_bytes);
  const reserved = BigInt(quota?.reserved_bytes ?? "0");
  const limitBytes = budgetMode ? budgetBytes : quota?.limit_bytes;
  const limit = limitBytes != null && !unknown ? BigInt(limitBytes) : null;
  const remaining = limit !== null && limit > used ? limit - used : 0n;
  const available =
    limit === null ? null : budgetMode ? remaining.toString() : (quota?.available_bytes ?? null);
  const committed = used + reserved;
  const overage = limit !== null && committed > limit ? committed - limit : 0n;
  const basis =
    limit !== null
      ? budgetMode
        ? "占容量预算"
        : "占总空间"
      : unknown
        ? "占已统计空间"
        : budgetMode
          ? "占已登记用量"
          : "占已用空间";
  const rows = classificationRows(usage, used);
  const classifiedBytes = rows.reduce((total, row) => total + row.bytes, 0n);
  if (reserved > 0n) rows.push({ kind: "reserved", bytes: reserved });
  if (available !== null) rows.push({ kind: "free", bytes: BigInt(available) });
  const measuredBytes = rows.reduce(
    (total, row) => total + (row.kind === "reserved" && limit === null ? 0n : row.bytes),
    0n,
  );
  const nominalTotal = limit ?? classifiedBytes;
  const trackTotal = measuredBytes > nominalTotal ? measuredBytes : nominalTotal;

  return {
    available,
    basis,
    overage,
    quotaMarker: overage > 0n && limit !== null ? percent(limit, trackTotal) : null,
    committedPercent: limit !== null && limit > 0n ? percent(committed, limit) : null,
    committedLabel: limit === null ? null : shareLabel(committed, limit),
    status:
      quota && limit !== null
        ? capacityStatus(quota.enforced, available, committed, limit)
        : ("normal" as const),
    rows: rows.map((row) => ({
      ...row,
      width: limit === null && row.kind === "reserved" ? 0 : percent(row.bytes, trackTotal),
      share: shareLabel(row.bytes, limit === null && row.kind === "reserved" ? 0n : nominalTotal),
    })),
  };
}
