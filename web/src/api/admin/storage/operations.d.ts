import type { StorageUsage } from "@/api/storage-usage";
import type { ProbeResult } from "./type.d";

export interface StorageDependencies {
  assets: number;
  uploads: number;
  pending_writes: number;
  generation: number;
  compositions: number;
  avatars: number;
  presets: number;
  skills: number;
  processors: number;
  delivery_stages: number;
  media_drafts: number;
}

export interface BucketThresholds {
  capacity_bytes: number;
  growth_bytes: number;
}

export interface BucketOperations {
  storage_id: number;
  name: string;
  provider: string;
  region: string;
  version: number;
  builtin: boolean;
  purpose: "default" | "historical" | "standby" | "retired";
  health: "healthy" | "failed" | "stale" | "unchecked";
  checked_at: string | null;
  probe: ProbeResult | null;
  usage: StorageUsage;
  last_write: string | null;
  net_growth: string | null;
  growth_from: string | null;
  failed_tasks: number;
  thresholds: BucketThresholds;
  alerts: ("capacity" | "growth" | "failed" | "stale")[];
}

export interface StorageOperationsOverview {
  buckets: BucketOperations[];
  checked_at: string;
  default_id: number;
  previous_id: number;
  revision: number;
  switched_at: string | null;
  instances: StorageInstanceObservation[];
}

/** 当前进程通过实际存储注册表观察到的默认版本。 */
export interface StorageInstanceObservation {
  id: string;
  hostname: string;
  worker: boolean;
  storage_id: number;
  revision: number;
  observed_at: string;
}

export interface StorageSwitchPreview {
  token: string;
  allowed: boolean;
  source_name: string;
  target_name: string;
  source_usage: StorageUsage;
  dependencies: StorageDependencies;
  target_version: number;
  expires_at: string;
  probe: ProbeResult;
}

export interface StorageSwitchResult {
  source_id: number;
  target_id: number;
  revision: number;
  committed_at: string;
}
