import { useId, useRef, useState, type FormEvent } from "react";
import { ChevronRightIcon, PlusIcon } from "lucide-react";

import type { QuotaPlan, QuotaPolicies, QuotaPolicy } from "@/api/storage-quota";
import {
  Sheet,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/admin-ui/sheet";
import { DialogSession } from "@/components/dialog-session";
import { StorageBytes } from "@/components/storage-quota-values";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { quotaBytes, quotaGiB } from "@/utils/storage/quota";

import { QuotaSheetContent } from "./quota-policy-values";

interface PlanEdit {
  key: string;
  name: string;
  limit: string;
  archived: boolean;
  existing: boolean;
}

export interface PolicyEdit {
  limit: string;
  limited: boolean;
  plans: PlanEdit[];
  /** 开始编辑时的活动版本 */
  baseId: number;
  /** 开始编辑时的草稿版本，0 表示没有草稿 */
  draftId: number;
}

export function policyEdit(policy: QuotaPolicy, versions: QuotaPolicies): PolicyEdit {
  return {
    baseId: versions.active.id,
    draftId: versions.draft?.id ?? 0,
    limit: quotaGiB(policy.default_bytes),
    limited: policy.default_bytes !== null,
    plans: Object.entries(policy.plans).map(([key, plan]) => ({
      key,
      name: plan.name,
      limit: quotaGiB(plan.bytes),
      archived: plan.archived,
      existing: true,
    })),
  };
}

export function policyPayload(edit: PolicyEdit) {
  const plans: Record<string, QuotaPlan> = Object.create(null);
  for (const plan of edit.plans) {
    const key = plan.key;
    const name = plan.name.trim();
    const bytes = quotaBytes(plan.limit);
    const codeError = planCodeError(key, (code) => code in plans);
    if (codeError) throw new Error(codeError);
    if (!name || bytes === null) throw new Error("请填写套餐名称及配额");
    plans[key] = { name, bytes, archived: plan.archived };
  }
  return {
    base_id: edit.baseId,
    draft_id: edit.draftId,
    default_bytes: edit.limited ? requiredQuotaBytes(edit.limit) : null,
    plans,
  };
}

const planCodeMaxLength = 64;

function planCodeError(code: string, isDuplicate: (code: string) => boolean) {
  if (!code) return "请输入套餐代码";
  if (code.length > planCodeMaxLength) return `套餐代码最多 ${planCodeMaxLength} 个字符`;
  if (/[^a-z0-9_-]/.test(code)) return "套餐代码仅支持小写英文字母、数字、连字符和下划线";
  if (isDuplicate(code)) return "套餐代码已存在，停止分配的套餐也会保留代码";
  return "";
}

function requiredQuotaBytes(value: string) {
  const bytes = quotaBytes(value);
  if (bytes === null) throw new Error("请填写默认额度");
  return bytes;
}

const newPlan: PlanEdit = { key: "", name: "", limit: "", archived: false, existing: false };

export function QuotaPolicyForm({
  edit,
  onChange,
  disabled,
  writable,
}: {
  edit: PolicyEdit;
  onChange: (edit: PolicyEdit) => void;
  disabled: boolean;
  writable: boolean;
}) {
  const [scope, setScope] = useState("all");
  const [selected, setSelected] = useState<{ index: number; plan: PlanEdit }>();
  const [planOpen, setPlanOpen] = useState(false);
  const planHeading = useRef<HTMLHeadingElement>(null);
  const planTrigger = useRef<HTMLButtonElement>(null);
  const adding = selected?.index === -1;
  const plans = edit.plans
    .map((plan, index) => ({ plan, index }))
    .filter(({ plan }) => scope === "all" || (scope === "archived") === plan.archived);

  function showPlan(index: number, trigger: HTMLButtonElement) {
    planTrigger.current = trigger;
    setSelected({ index, plan: index === -1 ? newPlan : edit.plans[index] });
    setPlanOpen(true);
  }

  function applyPlan(plan: PlanEdit | null) {
    if (disabled) return;
    if (adding && plan) {
      onChange({ ...edit, plans: [...edit.plans, plan] });
      setScope("all");
    } else {
      onChange({
        ...edit,
        plans: edit.plans.flatMap((entry, index) =>
          index === selected?.index ? (plan ? [plan] : []) : [entry],
        ),
      });
    }
    setPlanOpen(false);
  }

  return (
    <div className="grid min-w-0 gap-4 md:gap-6">
      <section className="bg-card/70 grid min-w-0 gap-4 rounded-xl border p-4 md:grid-cols-[minmax(0,1fr)_minmax(0,.65fr)] md:gap-6 md:p-5">
        <div className="grid content-start gap-3">
          <h3 className="font-medium">全站默认配额</h3>
          <fieldset disabled={disabled} className="flex flex-wrap items-center gap-3">
            <legend className="sr-only">默认限额方式</legend>
            <div className="bg-muted flex flex-wrap gap-1 rounded-xl p-1">
              {[true, false].map((limited) => (
                <Button
                  key={String(limited)}
                  type="button"
                  size="sm"
                  aria-pressed={edit.limited === limited}
                  variant={edit.limited === limited ? "outline" : "ghost"}
                  onClick={() => {
                    if (limited !== edit.limited) onChange({ ...edit, limited });
                  }}
                >
                  {limited ? "设定上限" : "不设上限"}
                </Button>
              ))}
            </div>
            {edit.limited && (
              <label className="flex items-center gap-2 text-sm">
                <Input
                  aria-label="默认额度"
                  inputMode="decimal"
                  className="w-28 tabular-nums"
                  value={edit.limit}
                  onChange={(event) => onChange({ ...edit, limit: event.target.value })}
                />
                <span className="text-muted-foreground">GiB</span>
              </label>
            )}
          </fieldset>
        </div>
        <div className="grid content-start gap-2 border-t pt-3 text-sm md:border-t-0 md:border-l md:pt-0 md:pl-5">
          <h3 className="font-medium">用户额度来源</h3>
          <ol
            className="text-muted-foreground flex flex-wrap items-center gap-1.5"
            aria-label="按优先级排列"
          >
            <li>单用户覆盖</li>
            <li aria-hidden="true">
              <ChevronRightIcon className="size-3" />
            </li>
            <li>套餐</li>
            <li aria-hidden="true">
              <ChevronRightIcon className="size-3" />
            </li>
            <li>全站默认</li>
          </ol>
          <p className="text-muted-foreground text-xs">有效的临时扩容叠加在有限额度上</p>
        </div>
      </section>
      <section aria-label="套餐" className="min-w-0">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h3 ref={planHeading} tabIndex={-1} className="font-medium">
            套餐
          </h3>
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="筛选套餐"
              value={scope}
              onChange={(event) => setScope(event.target.value)}
              className="bg-background border-input focus-visible:ring-ring h-8 rounded-lg border px-2 text-sm focus-visible:ring-2"
            >
              <option value="all">全部套餐</option>
              <option value="available">可分配</option>
              <option value="archived">停止分配</option>
            </select>
            {writable && (
              <Button
                size="sm"
                variant="outline"
                disabled={disabled || edit.plans.length >= 100}
                title={edit.plans.length >= 100 ? "最多配置 100 个套餐" : undefined}
                onClick={(event) => showPlan(-1, event.currentTarget)}
              >
                <PlusIcon />
                添加套餐
              </Button>
            )}
          </div>
        </div>
        <div className="bg-card/70 divide-y rounded-xl border">
          {plans.length === 0 && (
            <p className="text-muted-foreground p-5 text-center text-sm">
              {scope === "all" ? "暂无套餐" : "没有符合筛选条件的套餐"}
            </p>
          )}
          {plans.map(({ plan, index }) => (
            <div
              key={plan.key}
              className="grid min-h-14 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-4 py-2 sm:grid-cols-[minmax(0,1fr)_minmax(6rem,auto)_auto]"
            >
              <div className="col-span-full flex min-w-0 flex-wrap items-center gap-2 sm:col-span-1">
                <span className="text-sm font-medium wrap-anywhere">{plan.name}</span>
                <Badge variant={plan.archived ? "outline" : "secondary"}>
                  {plan.archived ? "停止分配" : "可分配"}
                </Badge>
              </div>
              <span className="text-sm wrap-anywhere tabular-nums">
                <StorageBytes bytes={quotaBytes(plan.limit)} />
              </span>
              <Button
                size="sm"
                variant="ghost"
                aria-label={`${disabled ? "查看" : "编辑"}套餐 ${plan.name}`}
                onClick={(event) => showPlan(index, event.currentTarget)}
              >
                {disabled ? "查看" : "编辑"}
                <ChevronRightIcon />
              </Button>
            </div>
          ))}
        </div>
      </section>
      <Sheet open={planOpen} onOpenChange={setPlanOpen}>
        <QuotaSheetContent
          finalFocus={() =>
            planTrigger.current?.isConnected ? planTrigger.current : planHeading.current
          }
        >
          <DialogSession open={planOpen}>
            {selected && (
              <QuotaPlanEditor
                plan={selected.plan}
                adding={adding}
                disabled={disabled}
                isDuplicate={(key) =>
                  edit.plans.some((plan, index) => index !== selected.index && plan.key === key)
                }
                onApply={applyPlan}
              />
            )}
          </DialogSession>
        </QuotaSheetContent>
      </Sheet>
    </div>
  );
}

function QuotaPlanEditor({
  plan,
  adding,
  disabled,
  isDuplicate,
  onApply,
}: {
  plan: PlanEdit;
  adding: boolean;
  disabled: boolean;
  isDuplicate: (key: string) => boolean;
  onApply: (plan: PlanEdit | null) => void;
}) {
  const [value, setValue] = useState(plan);
  const [error, setError] = useState("");
  const [codeError, setCodeError] = useState("");
  const codeInput = useRef<HTMLInputElement>(null);
  const codeId = useId();
  const codeHintId = `${codeId}-hint`;
  const codeErrorId = `${codeId}-error`;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled) return;
    const invalidCode = planCodeError(value.key, isDuplicate);
    setCodeError(invalidCode);
    if (invalidCode) {
      setError("");
      codeInput.current?.focus();
      return;
    }
    const name = value.name.trim();
    try {
      if (!name) throw new Error("请填写套餐名称");
      if (quotaBytes(value.limit) === null) throw new Error("请填写套餐额度");
      onApply({ ...value, name });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "请检查套餐配置");
    }
  }
  if (disabled)
    return (
      <>
        <SheetHeader className="pr-14">
          <SheetTitle>{plan.name}</SheetTitle>
          <SheetDescription>套餐配置</SheetDescription>
        </SheetHeader>
        <dl className="grid min-h-0 gap-3 overflow-y-auto px-4 pb-4 wrap-anywhere">
          <div>
            <dt className="text-muted-foreground">套餐代码</dt>
            <dd>{plan.key}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">配额</dt>
            <dd>
              <StorageBytes bytes={quotaBytes(plan.limit)} />
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">分配状态</dt>
            <dd>{plan.archived ? "停止分配" : "可分配"}</dd>
          </div>
        </dl>
      </>
    );
  return (
    <>
      <SheetHeader className="pr-14">
        <SheetTitle>{adding ? "添加套餐" : "编辑套餐"}</SheetTitle>
        {!adding && <SheetDescription className="wrap-anywhere">{plan.name}</SheetDescription>}
      </SheetHeader>
      <form noValidate onSubmit={submit} className="flex min-h-0 flex-1 flex-col">
        <div className="grid min-h-0 gap-4 overflow-y-auto px-4 py-1">
          <div className="grid gap-1.5">
            <label htmlFor={codeId}>套餐代码</label>
            <Input
              ref={codeInput}
              id={codeId}
              name="key"
              required
              readOnly={plan.existing}
              placeholder={plan.existing ? undefined : "例如 studio"}
              autoCapitalize="none"
              autoComplete="off"
              spellCheck={false}
              aria-invalid={codeError ? true : undefined}
              aria-describedby={codeError ? `${codeHintId} ${codeErrorId}` : codeHintId}
              value={value.key}
              onChange={(event) => {
                const key = event.target.value;
                setValue({ ...value, key });
                if (codeError) setCodeError(planCodeError(key, isDuplicate));
              }}
            />
            <p id={codeHintId} className="text-muted-foreground text-xs">
              {plan.existing
                ? "系统用此代码关联用户与套餐，保存草稿后不可修改。"
                : `系统用此代码关联用户与套餐。请填写 1–${planCodeMaxLength} 个字符，仅限小写英文字母、数字、连字符（-）和下划线（_）。代码不可重复，保存草稿后不可修改。`}
            </p>
            {codeError && (
              <p id={codeErrorId} role="alert" className="text-destructive text-xs">
                {codeError}
              </p>
            )}
          </div>
          <label className="grid gap-1.5">
            套餐名称
            <Input
              name="name"
              required
              maxLength={128}
              value={value.name}
              onChange={(event) => setValue({ ...value, name: event.target.value })}
            />
          </label>
          <label className="grid gap-1.5">
            配额（GiB）
            <Input
              name="limit"
              required
              inputMode="decimal"
              value={value.limit}
              onChange={(event) => setValue({ ...value, limit: event.target.value })}
            />
          </label>
          {plan.existing && (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setValue({ ...value, archived: !value.archived })}
              >
                {value.archived ? "恢复分配" : "停止分配"}
              </Button>
              <span className="text-muted-foreground text-xs">
                {value.archived ? "停止分配 · 已分配用户保留套餐" : "可分配"}
              </span>
            </div>
          )}
          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
        </div>
        <SheetFooter className="flex-row flex-wrap justify-between border-t">
          {!plan.existing && !adding && (
            <Button type="button" variant="ghost" onClick={() => onApply(null)}>
              移除未保存套餐
            </Button>
          )}
          <Button type="submit" className="ml-auto">
            {adding ? "添加到编辑区" : "应用到编辑区"}
          </Button>
        </SheetFooter>
      </form>
    </>
  );
}
