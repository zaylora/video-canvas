import service from "@/utils/requests/service";

/** 已登记的素材容量记录。后台视图省略 ID 和名称。 */
export interface StorageInventoryItem {
  /** 本人素材的精确 ID，用于翻页 */
  id?: string;
  /** 本人素材的文件名 */
  file_name?: string;
  /** 登记字节数 */
  byte_size: string;
  /** 素材类型 */
  kind: string;
  /** 素材来源 */
  source: string;
  /** 登记时间 */
  created_at: string;
}

/** 本人素材的类型、来源、最小大小筛选及续页游标 */
export interface StorageInventoryFilter {
  /** 素材类型 */
  kind?: string;
  /** 素材来源 */
  source?: string;
  /** 最小字节数 */
  min_bytes?: string;
  /** 上页末项的字节数 */
  before_bytes?: string;
  /** 上页末项的 ID */
  before_id?: string;
}

export const listPersonalStorageInventory = (filter: StorageInventoryFilter) =>
  service.get<StorageInventoryItem[]>("/me/storage/assets", { ...filter }, { silent: true });

export const listAccountStorageInventory = (id: number) =>
  service.get<StorageInventoryItem[]>(`/admin/users/${id}/storage/assets`, undefined, {
    silent: true,
  });

export interface AccountStorageMaterial {
  asset_id: string;
  byte_size: string;
  storage_name: string;
  kind: string;
  source: string;
  state: "eligible" | "protected" | "trashed" | "deleting" | "failed";
  reason: string;
  created_at: string;
}

export const listAccountStorageMaterials = (
  id: number,
  filter: StorageInventoryFilter & { state?: string },
) =>
  service.get<{ items: AccountStorageMaterial[]; has_more: boolean }>(
    `/admin/users/${id}/storage/materials`,
    { ...filter },
    { silent: true },
  );
