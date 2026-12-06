import service from "@/utils/requests/service";

import { adminStorageEndpoints as ep } from "./endpoints";
import type {
  BucketThresholds,
  StorageOperationsOverview,
  StorageSwitchPreview,
  StorageSwitchResult,
} from "./operations.d";
import type { ProbeResult } from "./type.d";

/** 获取各桶的运维数据和当前切换版本。 */
export const getStorageOverview = () =>
  service.get<StorageOperationsOverview>(ep.overview(), undefined);

/** 验证目标桶并生成可确认的换桶预检。 */
export const previewStorageSwitch = (targetId: number, observedRevision?: number) =>
  service.post<StorageSwitchPreview>(ep.previewSwitch(), {
    target_id: targetId,
    rollback: observedRevision !== undefined,
    observed_revision: observedRevision,
  });

/** 提交预检。网络失败时可重试同一令牌。 */
export const confirmStorageSwitch = (token: string) =>
  service.post<StorageSwitchResult>(ep.confirmSwitch(), { token });

/** 重跑并持久化单桶分项健康检测。 */
export const probeBucketHealth = (id: number) =>
  service.post<ProbeResult>(ep.health(id), undefined);

/** 确认依赖已清空并登记恢复演练编号。 */
export const retireBucket = (id: number, version: number, evidence: string) =>
  service.post<unknown>(ep.retire(id), { version, evidence });

/** 保存单桶告警阈值，零关闭对应阈值。 */
export const setBucketAlerts = (id: number, thresholds: BucketThresholds) =>
  service.put<unknown>(ep.alerts(id), thresholds);
