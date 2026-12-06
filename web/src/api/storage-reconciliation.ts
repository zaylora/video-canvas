import service from "@/utils/requests/service";
import type { LifecycleAudit, LifecycleItem } from "@/api/storage-lifecycle";

export type ReconciliationDirection = "remote" | "registered";

export interface ReconciliationFinding {
  id: string;
  storage_id: number;
  object_key: string;
  kind: string;
  asset_id: string;
  user_id: string;
  byte_size: string;
  detail: string;
  seen_at: string;
  sightings: number;
  scan_id: string;
  resolved_at: string | null;
  reviewed_at: string | null;
  review_note: string;
}

const lifecycle = "/admin/storage-lifecycle";
const base = `${lifecycle}/reconciliation`;

export type CleanupDeletionTask = LifecycleItem & { file_name?: string; self_service: boolean };

export type CleanupDeletionInspection = {
  task: CleanupDeletionTask;
  events: LifecycleAudit[];
  version_status: string;
  versions?: number;
  delete_markers?: number;
};

export const listCleanupDeletionTasks = (params: {
  user_id?: string;
  storage_id?: string;
  asset_id?: string;
  before?: string;
}) => service.get<CleanupDeletionTask[]>(`${base}/deletion-tasks`, params, { silent: true });

export const inspectCleanupDeletion = (id: string) =>
  service.get<CleanupDeletionInspection>(`${base}/deletion-tasks/${id}`, undefined, {
    silent: true,
  });

export const listReconciliation = (params: {
  storage_id?: number;
  user_id?: string;
  kind?: string;
  before?: string;
}) => service.get<ReconciliationFinding[]>(base, params);

export const scanReconciliation = (
  storage_id: number,
  direction: ReconciliationDirection,
  cursor = "",
) =>
  service.post<{ scan_id: string; checked: number; next_cursor: string; version_status: string }>(
    `${base}/scan`,
    { storage_id, direction, cursor },
    { timeout: 30_000 },
  );

export const reviewReconciliation = (finding: ReconciliationFinding, note: string) =>
  service.post<void>(`${base}/${finding.id}/review`, { scan_id: finding.scan_id, note });

export const setStorageHold = (id: string, reason: string) =>
  service.put<void>(`${lifecycle}/items/${id}/hold`, { reason });

export const removeStorageHold = (id: string) =>
  service.delete<void>(`${lifecycle}/items/${id}/hold`);
