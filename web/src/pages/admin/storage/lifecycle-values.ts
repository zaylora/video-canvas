import type { LifecycleItem, LifecycleMode, LifecyclePolicy } from "@/api/storage-lifecycle";

export const lifecyclePausedLabel = "按规则清理已关闭";

export const lifecycleModes: Record<LifecycleMode, { label: string; description: string }> = {
  observe: {
    label: "仅查看检查结果",
    description: "可查看清理检查结果。规则不会触发新的到期通知、移入回收站或永久删除。",
  },
  recycle: {
    label: "移入回收站",
    description: "先通知用户，到期后将符合条件的素材移入回收站。",
  },
  manual: {
    label: "管理员确认后删除",
    description: "通知后将符合条件的到期素材移入回收站，保留期满后由管理员核对并确认永久删除。",
  },
  automatic: {
    label: "保留期满后自动删除",
    description: "通知后将符合条件的到期素材移入回收站，保留期满后系统再次核对保护条件并永久删除。",
  },
};

export const lifecycleStates: Record<string, string> = {
  notified: "已通知到期",
  kept: "已保留",
  restored: "已恢复",
  trashed: "在回收站",
  deleting: "删除处理中",
  failed: "删除待重试",
  deleted: "已永久删除",
};

export const checkReasons: Record<string, string> = {
  candidate: "初步符合清理条件",
  retention: "尚未到期",
  referenced: "仍在使用",
  unknown_reference: "无法确认是否仍在使用",
  projection_incomplete: "系统仍在核对使用情况",
  held: "已设置保护",
  unknown_location: "存储位置或大小待核实",
  unknown_origin: "素材来源待核实",
  original: "原始或外部素材",
  task_not_succeeded: "生成任务尚未成功",
  project_or_non_temporary: "项目素材或长期素材",
  outside_pilot: "不属于规则适用账号",
  existing: "旧素材受保护",
  kept: lifecycleStates.kept,
  trashed: lifecycleStates.trashed,
  deleting: lifecycleStates.deleting,
};

const failureGuidance: Record<string, string> = {
  storage_unavailable: "原存储暂不可用。请检查存储是否可访问，再重试。",
  bucket_deletion_unverified: "存储删除条件待核实。请检查原存储的删除权限和版本控制。",
  verification_unavailable: "暂无法确认文件删除结果。请检查原存储的访问权限。",
  object_identity_unverified: "原文件和登记信息无法匹配。请核对文件位置和大小。",
  object_missing_unverified: "原文件已找不到。请核对删除记录，确认前仍计入用量。",
  delete_start_unconfirmed: "系统暂未能记录删除进度。请刷新记录后重试。",
  delete_failed: "存储未能完成删除。请检查原存储后重试。",
  deletion_unconfirmed: "尚未确认原文件已删除。请检查存储状态后重试。",
};

export function lifecycleLabel(item: LifecycleItem, preview: boolean) {
  if (preview && item.reason) return checkReasons[item.reason] ?? "保护条件待核实";
  return (
    lifecycleStates[item.last_error && item.state === "deleting" ? "failed" : item.state] ??
    "待检查"
  );
}

export function assetLabel(item: LifecycleItem) {
  const kinds: Record<string, string> = { image: "图片素材", video: "视频素材", audio: "音频素材" };
  if (item.kind && kinds[item.kind]) return kinds[item.kind];
  return item.reason && ["candidate", "retention", "existing"].includes(item.reason)
    ? "临时生成素材"
    : "素材";
}

export function lifecycleExplanation(item: LifecycleItem, preview: boolean) {
  if (preview) {
    if (item.reason === "candidate") return "按当前规则检查通过，处理前会再次核对。";
    if (item.reason === "retention") return "保留期未满，素材继续保留。";
    if (item.reason === "existing") return "规则生效前的素材，需单独审核。";
    if (item.reason === "referenced") return "项目、历史版本或任务仍在使用，素材继续保留。";
    if (item.reason === "unknown_reference" || item.reason === "projection_incomplete")
      return "确认素材的使用情况前会继续保留。";
    if (!["trashed", "deleting"].includes(item.reason ?? "")) return "当前受保护，素材继续保留。";
  }
  if (item.state === "deleting" && item.last_error)
    return failureGuidance[item.last_error] ?? "存储返回异常，仍计入用量。请核对原存储后重试。";
  if (!preview && item.state === "trashed" && !item.can_purge) {
    return "当前不能永久删除。请在「清理检查」核对素材和适用规则。";
  }
  const explanations: Partial<Record<LifecycleItem["state"], string>> = {
    notified: "用户可在到期前选择保留。",
    kept: "按用户选择保留。",
    restored: "素材已从回收站恢复。",
    trashed: "素材仍占用空间，所属用户可从个人回收站恢复尚未开始删除的素材。",
    deleting: "确认原文件删除后释放容量。",
    deleted: "原文件已确认删除。",
  };
  return explanations[item.state];
}

export function lifecycleAction(
  item: LifecycleItem,
  policy: LifecyclePolicy | undefined,
  preview: boolean,
  checkedAt: number,
) {
  if (!policy || policy.mode === "observe") return undefined;
  if (preview) {
    return policy.include_existing &&
      item.existing &&
      item.user_id === policy.pilot_user_id &&
      ["candidate", "retention", "trashed"].includes(item.reason ?? "")
      ? "existing"
      : undefined;
  }
  if (item.state === "deleting" && item.last_error) return "retry";
  const purgeAt = item.purge_at ? Date.parse(item.purge_at) : NaN;
  if (
    item.state !== "trashed" ||
    !item.can_purge ||
    purgeAt > checkedAt ||
    !Number.isFinite(purgeAt) ||
    item.user_id !== policy.pilot_user_id
  )
    return undefined;
  return policy.mode === "manual" || policy.mode === "automatic" ? "delete" : undefined;
}

export function lifecycleTime(value: string) {
  return new Date(value).toLocaleString("zh-CN", { hour12: false });
}

export const batchLabels = {
  existing: {
    action: "纳入清理范围",
    title: "核对要纳入清理范围的素材",
    confirm: "确认纳入",
    outcome: "已纳入清理范围",
    consequence: "选中的旧素材将按当前规则处理。系统会重新核对保护条件。",
  },
  retry: {
    action: "重试删除",
    title: "核对要重试的素材",
    confirm: "确认重试",
    outcome: "已安排重试",
    consequence: "系统会重新尝试删除。确认原文件删除前，素材仍计入用量。",
  },
  delete: {
    action: "永久删除",
    title: "核对要永久删除的素材",
    confirm: "确认永久删除",
    outcome: "已安排删除",
    consequence: "永久删除无法恢复。系统会重新检查保护条件，确认原文件删除后才释放容量。",
  },
};
