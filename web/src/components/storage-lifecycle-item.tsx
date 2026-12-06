import type { LifecycleItem } from "@/api/storage-lifecycle";
import { StorageBytes } from "@/components/storage-quota-values";

const states: Record<LifecycleItem["state"], string> = {
  active: "使用中",
  notified: "即将到期",
  kept: "主动保留",
  restored: "已恢复",
  trashed: "回收站",
  deleting: "待确认删除",
  deleted: "已永久删除",
};

export const lifecycleReasons: Record<string, string> = {
  candidate: "可列入回收候选",
  referenced: "仍有项目或任务引用",
  unknown_reference: "存在待核对的引用",
  projection_incomplete: "引用索引未就绪",
  unknown_location: "位置或大小待核对",
  unknown_origin: "生成来源待核对",
  original: "原件或外部素材",
  task_not_succeeded: "任务未成功完成",
  project_or_non_temporary: "项目产物或非临时产物",
  outside_pilot: "试点范围外",
  existing: "存量保护",
  retention: "仍在保留期",
  kept: states.kept,
  trashed: states.trashed,
  deleting: states.deleting,
};

const failureLabels: Record<string, string> = {
  storage_unavailable: "原存储不可用",
  bucket_deletion_unverified: "桶权限或版本状态待核验",
  verification_unavailable: "存储无法验证删除结果",
  object_identity_unverified: "对象大小或身份待核验",
  object_missing_unverified: "对象已缺失，等待核对删除证据",
  delete_start_unconfirmed: "无法记录删除尝试，等待重试",
  delete_failed: "对象删除失败",
  deletion_unconfirmed: "尚未确认对象消失",
};

export function LifecycleItemSummary({ item }: { item: LifecycleItem }) {
  const deadline = item.state === "trashed" ? item.purge_at : item.expires_at;
  return (
    <div className="grid min-w-0 gap-1">
      <p className="flex flex-wrap items-center gap-x-2 tabular-nums">
        <span>素材 #{item.asset_id}</span>
        <span>{item.reason ? lifecycleReasons[item.reason] : states[item.state]}</span>
        <StorageBytes bytes={item.byte_size} />
      </p>
      {deadline && (
        <p className="text-muted-foreground text-xs tabular-nums">
          {item.state === "trashed" ? "可恢复至" : "到期时间"}{" "}
          <time dateTime={deadline}>{new Date(deadline).toLocaleString("zh-CN")}</time>
        </p>
      )}
      {item.last_error && (
        <p className="text-muted-foreground text-xs tabular-nums">
          {failureLabels[item.last_error] ?? "存储返回未知结果"} · 已尝试 {item.attempts} 次
        </p>
      )}
    </div>
  );
}
