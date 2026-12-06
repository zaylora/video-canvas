import { useId, useState } from "react";

import type { LifecycleMode, LifecyclePolicy } from "@/api/storage-lifecycle";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/components/admin-ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { ApiError } from "@/utils/requests/request";

import { StorageAccountPicker, useLifecycleAccount } from "./storage-picker";
import { lifecycleModes } from "./lifecycle-values";

function pilotLabel(id: string, name?: string) {
  return id && id !== "0" ? (name ?? "已选账号（名称暂不可用）") : "未设置";
}

export function LifecyclePolicyForm({
  policy,
  writable,
  busy,
  available,
  save,
  reload,
}: {
  policy: LifecyclePolicy;
  writable: boolean;
  busy: boolean;
  available: boolean;
  save: (policy: LifecyclePolicy) => Promise<boolean>;
  reload: () => Promise<void>;
}) {
  const historySwitchId = useId();
  const [edited, setEdited] = useState<LifecyclePolicy>();
  const [review, setReview] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const [pickedAccount, setPickedAccount] = useState<Parameters<typeof useLifecycleAccount>[1]>();
  const draft = edited ?? policy;
  const activeAccount = useLifecycleAccount(policy.pilot_user_id, pickedAccount);
  const draftAccount = draft.pilot_user_id === policy.pilot_user_id ? activeAccount : pickedAccount;
  const missingPilot =
    draft.mode !== "observe" && (!draft.pilot_user_id || draft.pilot_user_id === "0");
  const changed = JSON.stringify(draft) !== JSON.stringify(policy);
  const stale = conflict || draft.revision !== policy.revision;
  const deletes = draft.mode === "manual" || draft.mode === "automatic";
  const disabled = !writable || busy || !available;

  function change(next: Partial<LifecyclePolicy>) {
    setEdited({ ...draft, ...next });
    setFeedback("");
    setConfirmed(false);
  }

  async function apply() {
    if (disabled || stale || !changed || missingPilot || (deletes && !confirmed)) return;
    setError("");
    try {
      if (await save(draft)) {
        setReview(false);
        setEdited(undefined);
        setFeedback("规则已保存。");
      }
    } catch (failure) {
      const changedElsewhere = failure instanceof ApiError && failure.status === 409;
      setConflict(changedElsewhere);
      setError(
        changedElsewhere
          ? "规则已更新。请关闭确认窗口，加载最新规则后再修改。"
          : "保存失败，已保留填写内容。请重试。",
      );
    }
  }

  const differences = [
    [
      "规则适用账号",
      pilotLabel(policy.pilot_user_id, activeAccount?.label),
      pilotLabel(draft.pilot_user_id, draftAccount?.label),
      policy.pilot_user_id !== draft.pilot_user_id,
    ],
    ["临时生成素材保留", `${policy.retention_days} 天`, `${draft.retention_days} 天`],
    ["回收站保留", `${policy.recycle_days} 天`, `${draft.recycle_days} 天`],
    ["清理方式", lifecycleModes[policy.mode].label, lifecycleModes[draft.mode].label],
    [
      "允许逐项纳入旧素材",
      policy.include_existing ? "允许" : "关闭",
      draft.include_existing ? "允许" : "关闭",
    ],
  ];

  return (
    <>
      <form
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (
            disabled ||
            stale ||
            !changed ||
            missingPilot ||
            !event.currentTarget.reportValidity()
          )
            return;
          setConfirmed(false);
          setError("");
          setReview(true);
        }}
      >
        <fieldset
          disabled={disabled}
          className="min-w-0 space-y-3 rounded-xl border px-4 pb-4 sm:px-5"
        >
          <legend className="px-1 text-sm font-semibold">适用范围</legend>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid min-w-0 gap-1.5">
              <StorageAccountPicker
                label="规则适用账号"
                id={draft.pilot_user_id}
                account={draftAccount}
                disabled={disabled}
                onChange={(option) => {
                  setPickedAccount(option);
                  change({ pilot_user_id: option?.value ?? "0" });
                }}
              />
              <p className="text-muted-foreground text-xs">当前规则最多适用于一个账号。</p>
              {missingPilot && (
                <p className="text-muted-foreground text-xs">启用按规则清理前请选择适用账号。</p>
              )}
            </div>
            <div className="flex items-start gap-3 self-center">
              <Switch
                id={historySwitchId}
                aria-describedby={`${historySwitchId}-description`}
                checked={draft.include_existing}
                disabled={disabled}
                onCheckedChange={(checked) => change({ include_existing: checked })}
              />
              <div className="grid gap-1">
                <Label htmlFor={historySwitchId}>允许逐项纳入旧素材</Label>
                <p id={`${historySwitchId}-description`} className="text-muted-foreground text-xs">
                  规则生效前的素材默认保留。开启后，可在「清理检查」选择要纳入的素材，并确认清理范围。
                </p>
              </div>
            </div>
          </div>
        </fieldset>
        <fieldset
          disabled={disabled}
          className="min-w-0 space-y-3 rounded-xl border px-4 pb-4 sm:px-5"
        >
          <legend className="px-1 text-sm font-semibold">保留多久</legend>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="grid gap-1.5 text-sm">
              临时生成素材保留（天）
              <Input
                className="sm:max-w-xs"
                type="number"
                required
                min={2}
                max={3650}
                value={draft.retention_days || ""}
                onChange={(event) => change({ retention_days: Number(event.target.value) })}
              />
            </label>
            <label className="grid gap-1.5 text-sm">
              回收站保留（天）
              <Input
                className="sm:max-w-xs"
                type="number"
                required
                min={1}
                max={365}
                value={draft.recycle_days || ""}
                onChange={(event) => change({ recycle_days: Number(event.target.value) })}
              />
            </label>
          </div>
          <p className="text-muted-foreground text-xs">到期通知至少提前 24 小时。</p>
        </fieldset>
        <fieldset
          disabled={disabled}
          className="min-w-0 space-y-3 rounded-xl border px-4 pb-4 sm:px-5"
        >
          <legend className="px-1 text-sm font-semibold">到期后怎么处理</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {(Object.keys(lifecycleModes) as LifecycleMode[]).map((mode) => (
              <label
                key={mode}
                className="has-checked:border-ring has-checked:bg-muted/55 flex items-start gap-2 rounded-lg border p-3 text-sm"
              >
                <input
                  name="mode"
                  type="radio"
                  className="accent-primary mt-1"
                  checked={draft.mode === mode}
                  onChange={() => change({ mode })}
                />
                <span>
                  <span className="font-medium">{lifecycleModes[mode].label}</span>
                  <span className="text-muted-foreground mt-1 block text-xs">
                    {lifecycleModes[mode].description}
                  </span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        {writable && (
          <div className="bg-background sticky bottom-0 z-20 flex flex-wrap items-center justify-between gap-2 rounded-xl border px-4 py-3">
            <span className="text-muted-foreground text-sm" role="status">
              {feedback ||
                (stale
                  ? "规则已更新，当前填写内容尚未保存。"
                  : changed
                    ? "修改未保存"
                    : "当前生效规则")}
            </span>
            {stale ? (
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={async () => {
                  await reload();
                  setEdited(undefined);
                  setConflict(false);
                }}
              >
                放弃修改并加载最新规则
              </Button>
            ) : (
              <Button type="submit" disabled={disabled || !changed || missingPilot}>
                查看变更并保存
              </Button>
            )}
          </div>
        )}
      </form>
      <Dialog
        open={review}
        onOpenChange={(next) => {
          if (!busy) setReview(next);
        }}
      >
        <DialogContent className="flex max-h-[85svh] flex-col sm:max-w-lg">
          <DialogTitle>核对规则变更</DialogTitle>
          <DialogDescription>确认适用范围、保留期限和清理方式。</DialogDescription>
          <div className="min-h-0 space-y-3 overflow-y-auto">
            <dl className="divide-border divide-y rounded-lg border text-sm">
              {differences.map(([name, previous, next, scopeChanged]) => (
                <div key={String(name)} className="grid gap-1 px-3 py-2">
                  <dt className="font-medium">{name}</dt>
                  <dd className="text-muted-foreground text-xs wrap-anywhere">
                    {scopeChanged || previous !== next
                      ? `当前 ${previous} → 保存后 ${next}`
                      : `保持 ${next}`}
                  </dd>
                </div>
              ))}
            </dl>
            {deletes && (
              <label className="flex items-start gap-2 rounded-lg border p-3 text-sm">
                <input
                  type="checkbox"
                  className="accent-primary mt-1"
                  checked={confirmed}
                  disabled={busy}
                  onChange={(event) => setConfirmed(event.target.checked)}
                />
                已验证删除流程，并完成备份恢复演练
              </label>
            )}
            {error && (
              <p role="alert" className="text-destructive">
                {error}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => setReview(false)}>
              返回编辑
            </Button>
            <Button
              variant={deletes ? "destructive" : "default"}
              disabled={disabled || stale || (deletes && !confirmed)}
              onClick={apply}
            >
              确认保存规则
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
