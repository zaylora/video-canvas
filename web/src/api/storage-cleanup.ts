import service from "@/utils/requests/service";

export type CleanupView = "candidate" | "all" | "trash" | "record";
export type CleanupAction = "trash" | "purge";

export interface CleanupItem {
  asset_id: string;
  file_name: string;
  kind: string;
  source: string;
  byte_size: string;
  state: string;
  reason: string;
  created_at: string;
  purge_at: string | null;
  deleted_at: string | null;
  recovery_until?: string;
  hold_reason?: string;
  thumbnail_key?: string;
  last_error?: string;
  original_location?: string;
  next_attempt_at?: string;
  weak_count: number;
  can_purge: boolean;
  can_retry: boolean;
}

export interface CleanupPreview {
  id: string;
  items: CleanupItem[];
  expires_at: string;
}

const base = "/me/storage-cleanup";
const silent = { silent: true };

export type CleanupProjectKind = "canvas" | "drama";

export interface TrashItem {
  id: string;
  kind: string;
  title: string;
  original_location: string;
  content_count?: number;
  preview_asset_id?: string;
  has_thumbnail: boolean;
  byte_size: string;
  trashed_at: string;
  recovery_until: string | null;
  state: string;
  can_restore: boolean;
  can_purge: boolean;
  can_retry: boolean;
  last_error?: string;
}

export interface TrashPage {
  items: TrashItem[];
  total: number;
  matched: number;
  purgeable_count: number;
}

export interface TrashPreview extends CleanupPreview {
  projects?: TrashItem[];
  all_clearable: boolean;
}

export interface TrashReceipt {
  total: number;
  project_count: number;
  pending_count: number;
  released_count: number;
  released_bytes: string;
}

export interface CleanupProject {
  id: string;
  kind: CleanupProjectKind;
  title: string;
  deleted_at: string | null;
  recovery_until: string | null;
  recoverable_count: number;
  shared_count: number;
  estimated_cleanup_bytes: string;
  unknown: boolean;
}

export const STORAGE_MANAGEMENT_PATH = "/storage";

export function storageManagementHref(params: URLSearchParams | Record<string, string>) {
  const query = new URLSearchParams(params).toString();
  return query ? `${STORAGE_MANAGEMENT_PATH}?${query}` : STORAGE_MANAGEMENT_PATH;
}

export const projectCleanupHref = (kind: CleanupProjectKind, id: string) =>
  storageManagementHref({ view: "all", project_kind: kind, project: id });

export const cleanupProjectImpact = (kind: CleanupProjectKind, id: string) =>
  service.get<CleanupProject>(`${base}/projects/${kind}/${id}`, undefined, silent);

export const listDeletedProjects = (offset: number) =>
  service.get<CleanupProject[]>(`${base}/projects`, { offset }, silent);

export const restoreDeletedProject = (kind: CleanupProjectKind, id: string) =>
  service.post<null>(`${base}/projects/${kind}/${id}/restore`, undefined, silent);

export const getCleanupSummary = () =>
  service.get<{ candidate_count: number; candidate_bytes: string }>(
    `${base}/summary`,
    undefined,
    silent,
  );
export const listCleanupItems = (params: {
  view: CleanupView;
  kind?: string;
  source?: string;
  sort?: string;
  q?: string;
  offset: number;
  asset_id?: string;
  project_kind?: string;
  project_id?: string;
}) => service.get<CleanupItem[]>(`${base}/items`, params, silent);
export const prepareCleanup = (action: CleanupAction, ids: string[]) =>
  service.post<CleanupPreview>(`${base}/previews`, { action, ids }, silent);
export const confirmCleanup = (id: string) =>
  service.post<{ applied: number }>(`${base}/previews/${id}/confirm`, undefined, silent);
export const getCleanupMedia = (id: string, signal: AbortSignal) =>
  service.get<Blob>(`${base}/media/${id}`, undefined, { ...silent, signal, responseType: "blob" });

export const listTrash = (offset: number, q: string, assetId?: string) =>
  service.get<TrashPage>(`${base}/trash`, { offset, q, asset_id: assetId }, silent);

export const prepareTrashPurge = (
  scope: { all: true } | { ids: string[]; projects: { id: string; kind: CleanupProjectKind }[] },
) => service.post<TrashPreview>(`${base}/trash/previews`, scope, silent);

export const getTrashReceipt = (id: string) =>
  service.get<TrashReceipt>(`${base}/trash/previews/${id}`, undefined, silent);
