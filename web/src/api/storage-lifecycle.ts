import service from "@/utils/requests/service";

export type LifecycleMode = "observe" | "recycle" | "manual" | "automatic";

export interface LifecyclePolicy {
  revision: number;
  mode: LifecycleMode;
  retention_days: number;
  recycle_days: number;
  pilot_user_id: string;
  starts_at: string;
  include_existing: boolean;
}

export interface LifecycleItem {
  asset_id: string;
  user_id: string;
  storage_id: string;
  byte_size: string;
  state: "active" | "notified" | "kept" | "restored" | "trashed" | "deleting" | "deleted";
  kind?: string;
  reason?: string;
  reference_source?: string;
  expires_at: string | null;
  purge_at: string | null;
  deleted_at?: string | null;
  updated_at?: string;
  storage_name?: string;
  retry_at?: string;
  attempts: number;
  last_error?: string;
  existing: boolean;
  can_purge?: boolean;
}

export interface LifecycleStats {
  pending_count: number;
  pending_bytes: string;
  failed_count: number;
  released_bytes: string;
  oldest_pending: string | null;
}

export interface LifecycleBatch {
  id: string;
  kind: "existing" | "delete" | "retry";
  items: LifecycleItem[];
  expires_at: string;
}

export interface LifecycleAudit {
  actor_id: string;
  action: string;
  detail: string;
  created_at: string;
}

const personal = "/me/storage-lifecycle";
const admin = "/admin/storage-lifecycle";

export const listPersonalLifecycle = (before?: string) =>
  service.get<LifecycleItem[]>(personal, { before });
export const getPersonalLifecycleStats = () => service.get<LifecycleStats>(`${personal}/stats`);
export const actOnPersonalLifecycle = (
  id: string,
  action: "keep" | "restore" | "purge" | "retry",
) => service.post<void>(`${personal}/${id}`, { action });
export const getLifecyclePolicy = () => service.get<LifecyclePolicy>(`${admin}/policy`);
export const saveLifecyclePolicy = (policy: LifecyclePolicy) =>
  service.put<void>(`${admin}/policy`, policy);
export const listLifecycleItems = (before?: string, state?: string, limit?: number) =>
  service.get<LifecycleItem[]>(`${admin}/items`, { before, state, limit });
export const previewLifecycle = (params: {
  before?: string;
  limit?: number;
  user_id?: string;
  storage_id?: string;
  reason?: string;
}) => service.get<LifecycleItem[]>(`${admin}/preview`, params);
export const listLifecycleAudit = (id: string) =>
  service.get<LifecycleAudit[]>(`${admin}/items/${id}/audit`);
export const getLifecycleStats = () => service.get<LifecycleStats>(`${admin}/stats`);
export const listAccountLifecycle = (userId: number, state: string, before?: string) =>
  service.get<LifecycleItem[]>(
    `${admin}/items`,
    { user_id: userId, state, before, limit: 21 },
    { silent: true },
  );
export const getAccountLifecycleStats = (userId: number) =>
  service.get<LifecycleStats>(`${admin}/stats`, { user_id: userId }, { silent: true });
export const prepareLifecycleBatch = (kind: LifecycleBatch["kind"], ids: string[]) =>
  service.post<LifecycleBatch>(`${admin}/batches`, { kind, ids });
export const confirmLifecycleBatch = (id: string) =>
  service.post<{ applied: number }>(`${admin}/batches/${id}/confirm`);
