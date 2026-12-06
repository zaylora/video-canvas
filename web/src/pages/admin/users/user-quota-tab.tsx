import { useEffect, useRef, useState, type FormEvent } from "react";
import { toast } from "sonner";

import {
  getQuotaAccount,
  getQuotaPolicies,
  setQuotaAccount,
  type QuotaAccount,
  type QuotaEntitlement,
  type QuotaPolicy,
} from "@/api/storage-quota";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/admin-ui/dialog";
import { StorageCapacityOverview } from "@/components/storage-capacity-overview";
import { StorageBytes, StorageQuotaMetadata } from "@/components/storage-quota-values";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { quotaBytes, quotaGiB } from "@/utils/storage/quota";
import { ApiError } from "@/utils/requests/request";

import { QuotaAuditLog } from "../storage/quota-audit";
import { AccountReconciliationLink } from "./user-storage-page-state";

function dateInput(iso: string | null) {
  if (!iso) return "";
  const date = new Date(iso);
  return new Date(date.valueOf() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

function QuotaAccountForm({
  userId,
  account,
  policy,
  disabled,
  onSave,
  onStale,
}: {
  userId: number;
  account: QuotaAccount;
  policy: QuotaPolicy;
  disabled: boolean;
  onSave: () => void;
  onStale: () => void;
}) {
  const current = account.entitlement;
  const plans = policy.plans;
  const [planKey, setPlan] = useState(current.plan_key);
  const [override, setOverride] = useState(quotaGiB(current.override_bytes));
  const [grant, setGrant] = useState(
    current.grant_bytes === "0" ? "" : quotaGiB(current.grant_bytes),
  );
  const [expires, setExpires] = useState(dateInput(current.grant_expires_at));
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState("");
  const [reviewError, setReviewError] = useState("");
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState<{
    entitlement: QuotaEntitlement;
    base: string | null;
    limit: string | null;
    reason: string;
  }>();
  const reviewButton = useRef<HTMLButtonElement>(null);
  const sectionHeading = useRef<HTMLHeadingElement>(null);

  function prepare(event: FormEvent) {
    event.preventDefault();
    if (disabled || busy || !reason.trim()) return;
    setMessage("");
    try {
      const grantBytes = quotaBytes(grant) ?? "0";
      if ((grantBytes !== "0") !== Boolean(expires))
        throw new Error("请同时填写临时扩容和到期时间，清空两项可撤销扩容");
      const exactExpiry =
        expires === dateInput(current.grant_expires_at) ? current.grant_expires_at : null;
      const expiresAt = expires ? (exactExpiry ?? new Date(expires).toISOString()) : null;
      const active = expiresAt !== null && Date.parse(expiresAt) > Date.now();
      if (
        expiresAt &&
        !active &&
        (exactExpiry !== expiresAt || grantBytes !== current.grant_bytes)
      ) {
        throw new Error("临时扩容的到期时间必须晚于当前时间");
      }
      const overrideBytes = quotaBytes(override);
      const base = overrideBytes ?? plans[planKey]?.bytes ?? policy.default_bytes ?? null;
      const combined = base === null ? null : BigInt(base) + (active ? BigInt(grantBytes) : 0n);
      const limit =
        combined === null
          ? null
          : (combined > 9223372036854775807n ? 9223372036854775807n : combined).toString();
      setReviewError("");
      setReview({
        entitlement: {
          revision: current.revision,
          plan_key: planKey,
          override_bytes: overrideBytes,
          grant_bytes: grantBytes,
          grant_expires_at: expiresAt,
        },
        base,
        limit,
        reason: reason.trim(),
      });
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "无法核对配额变更");
    }
  }

  async function save() {
    if (!review || disabled || busy) return;
    setBusy(true);
    setReviewError("");
    try {
      await setQuotaAccount(userId, review.entitlement, review.reason, policy.id);
      setReview(undefined);
      setReason("");
      toast.success("配额已更新");
      onSave();
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        setReview(undefined);
        onStale();
      } else setReviewError(error instanceof Error ? error.message : "保存失败");
    } finally {
      setBusy(false);
    }
  }

  const committed = BigInt(account.quota.used_bytes) + BigInt(account.quota.reserved_bytes);
  const wasOver =
    account.quota.limit_bytes !== null && committed > BigInt(account.quota.limit_bytes);
  const willBeOver = review?.limit != null && committed > BigInt(review.limit);

  return (
    <section
      className="bg-card grid gap-3 rounded-xl border p-4"
      aria-labelledby="account-quota-form-heading"
    >
      <h3
        id="account-quota-form-heading"
        ref={sectionHeading}
        tabIndex={-1}
        className="font-semibold outline-none"
      >
        配额设置
      </h3>
      <form onSubmit={prepare} className="grid gap-3">
        <fieldset disabled={busy || disabled} className="grid gap-3 sm:grid-cols-2">
          <label className="grid gap-1 text-sm">
            套餐
            <select
              className="border-input bg-background h-8 rounded-md border px-2"
              value={planKey}
              onChange={(event) => setPlan(event.target.value)}
            >
              <option value="">继承全站默认</option>
              {Object.entries(plans)
                .filter(([key, plan]) => !plan.archived || key === current.plan_key)
                .map(([key, plan]) => (
                  <option key={key} value={key}>
                    {plan.name}
                    {plan.archived && "（已停止分配）"}
                  </option>
                ))}
            </select>
          </label>
          <label className="grid gap-1 text-sm">
            单独配额（GiB）
            <Input
              inputMode="decimal"
              placeholder="留空按套餐或全站默认"
              value={override}
              onChange={(event) => setOverride(event.target.value)}
            />
          </label>
          <label className="grid gap-1 text-sm">
            临时扩容（GiB）
            <Input
              inputMode="decimal"
              value={grant}
              onChange={(event) => setGrant(event.target.value)}
            />
          </label>
          <label className="grid gap-1 text-sm">
            扩容到期时间
            <Input
              type="datetime-local"
              value={expires}
              onChange={(event) => setExpires(event.target.value)}
            />
          </label>
          <label className="grid gap-1 text-sm sm:col-span-2">
            调整原因
            <Input
              value={reason}
              maxLength={300}
              onChange={(event) => setReason(event.target.value)}
              required
            />
          </label>
        </fieldset>
        {message && (
          <p role="alert" className="text-destructive text-sm">
            {message}
          </p>
        )}
        <Button
          ref={reviewButton}
          type="submit"
          disabled={busy || disabled || !reason.trim()}
          className="justify-self-start"
        >
          核对配额变更
        </Button>
      </form>
      <Dialog
        open={Boolean(review)}
        onOpenChange={(open) => {
          if (!open && !busy) setReview(undefined);
        }}
      >
        <DialogContent
          showCloseButton={false}
          className="max-h-[85dvh] overflow-y-auto sm:max-w-lg"
          finalFocus={() =>
            reviewButton.current?.disabled ? sectionHeading.current : reviewButton.current
          }
        >
          <DialogHeader>
            <DialogTitle>确认调整配额</DialogTitle>
            <DialogDescription>核对预计生效额度和写入影响。</DialogDescription>
          </DialogHeader>
          {review && (
            <dl className="grid grid-cols-[auto_1fr] gap-2">
              <dt>当前额度</dt>
              <dd>
                <StorageBytes bytes={account.quota.limit_bytes} />
              </dd>
              <dt>预计额度</dt>
              <dd>
                <StorageBytes bytes={review.limit} />
              </dd>
              <dt>套餐</dt>
              <dd>{plans[review.entitlement.plan_key]?.name ?? "全站默认"}</dd>
              {review.entitlement.grant_expires_at && (
                <>
                  <dt>扩容到期后</dt>
                  <dd>
                    <StorageBytes bytes={review.base} /> ·{" "}
                    {new Date(review.entitlement.grant_expires_at).toLocaleString("zh-CN")}
                  </dd>
                </>
              )}
              <dt>调整原因</dt>
              <dd className="wrap-anywhere">{review.reason}</dd>
            </dl>
          )}
          {willBeOver && (
            <p role="status">
              变更后已用和任务预留{wasOver ? "仍会" : "将"}超过配额。硬配额启用时，后续写入会受限。
            </p>
          )}
          {reviewError && (
            <p role="alert" className="text-destructive">
              {reviewError}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => setReview(undefined)}
            >
              返回修改
            </Button>
            <Button type="button" disabled={busy || !review} onClick={() => void save()}>
              {busy ? "正在保存…" : "确认调整"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}

export function UserQuotaTab({
  userId,
  onQuotaSaved,
}: {
  userId: number;
  onQuotaSaved?: () => void;
}) {
  const [view, setView] = useState<{
    userId: number;
    account: QuotaAccount;
    policy: QuotaPolicy;
  }>();
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const [fetchRevision, setFetchRevision] = useState(0);
  const [auditRevision, setAuditRevision] = useState(0);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    setError("");
    setLoading(true);
    getQuotaAccount(userId)
      .then(async (account) => ({
        userId,
        account,
        policy: (await getQuotaPolicies()).active,
      }))
      .then(
        (next) => {
          if (alive) {
            setView(next);
            setLoading(false);
          }
        },
        (failure: unknown) => {
          if (alive) {
            setLoading(false);
            if (failure instanceof ApiError && (failure.status === 401 || failure.status === 403)) {
              setView(undefined);
              setError("当前账号没有管理用户配额的权限");
            } else {
              setError("配额加载失败");
            }
          }
        },
      );
    return () => {
      alive = false;
    };
  }, [userId, fetchRevision]);

  const currentView = view?.userId === userId ? view : undefined;
  const policyChanged =
    currentView && currentView.policy.id !== currentView.account.quota.policy_id;
  if (loading && !currentView)
    return (
      <p aria-busy className="text-muted-foreground pt-4 text-sm">
        正在加载存储配额
      </p>
    );
  if (!currentView)
    return (
      <div className="flex flex-wrap items-center gap-2 pt-4 text-sm">
        <p role="status">{error}</p>
        <Button variant="outline" size="sm" onClick={() => setFetchRevision((value) => value + 1)}>
          重试
        </Button>
      </div>
    );

  return (
    <div className="space-y-4 pt-4" aria-busy={loading}>
      {conflict && (
        <p role="status" className="text-muted-foreground text-sm">
          配额状态已变化，请核对最新信息后再提交。
        </p>
      )}
      {policyChanged && !loading && !error && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <p role="status">全站配额策略刚刚变更，请刷新后再调整该账号。</p>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setFetchRevision((value) => value + 1)}
          >
            刷新配额
          </Button>
        </div>
      )}
      {error && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <p role="status">{error}，当前显示上次获取的用量。</p>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setFetchRevision((value) => value + 1)}
          >
            重试
          </Button>
        </div>
      )}
      <section aria-label="存储用量" className="bg-card grid min-w-0 gap-4 rounded-xl border p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-base font-semibold">存储用量</h3>
          <AccountReconciliationLink userId={userId} />
        </div>
        <StorageCapacityOverview usage={currentView.account.quota} audience="admin" />
        <StorageQuotaMetadata quota={currentView.account.quota} />
      </section>
      <QuotaAccountForm
        key={`${userId}:${currentView.account.entitlement.revision}:${currentView.policy.id}`}
        userId={userId}
        account={currentView.account}
        policy={currentView.policy}
        disabled={loading || Boolean(error) || Boolean(policyChanged)}
        onStale={() => {
          setConflict(true);
          setFetchRevision((value) => value + 1);
        }}
        onSave={() => {
          setConflict(false);
          setFetchRevision((value) => value + 1);
          setAuditRevision((value) => value + 1);
          onQuotaSaved?.();
        }}
      />
      <QuotaAuditLog userId={userId} revision={auditRevision} />
    </div>
  );
}
