export type StorageCategoryKind = "image" | "video" | "audio" | "text" | "other";

interface StorageUsageTotals {
  used_bytes: string;
  asset_count: number;
  unknown_size_count: number;
}

export interface StorageUsageCategory extends StorageUsageTotals {
  kind: StorageCategoryKind;
}

export interface StorageUsage extends StorageUsageTotals {
  breakdown?: {
    categories: StorageUsageCategory[];
    external_reference_count: number;
  };
}

export type StorageQuotaSummary = Pick<StorageQuota, "limit_bytes"> & { checked_at: string };

export interface StorageQuota extends StorageUsage {
  policy_id: number;
  source: "default" | "plan" | "override";
  limit_bytes: string | null;
  reserved_bytes: string;
  available_bytes: string | null;
  grant_expires_at: string | null;
  enforced: boolean;
  checked_at?: string;
}

export function hasStorageQuota(usage: StorageUsage): usage is StorageQuota {
  return "reserved_bytes" in usage && typeof usage.reserved_bytes === "string";
}
