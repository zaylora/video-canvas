import type { ComponentProps, CSSProperties, ReactNode } from "react";
import { SheetContent } from "@/components/admin-ui/sheet";
import { StorageBytes } from "@/components/storage-quota-values";
import { DURATION, EASE_OUT_CSS, ms } from "@/lib/motion";
import { cn } from "@/lib/utils";

type Snapshot = Record<string, unknown> | null;

interface QuotaChange {
  key: string;
  label: string;
  before: ReactNode;
  after: ReactNode;
}

function record(value: unknown): Snapshot {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function bytes(value: unknown, fallback?: string) {
  if (value === null) return <StorageBytes bytes={null} fallback={fallback} />;
  return typeof value === "string" && /^\d+$/.test(value) ? <StorageBytes bytes={value} /> : "—";
}

function text(value: unknown, fallback = "—") {
  return typeof value === "string" && value ? value : fallback;
}

function allocation(value: unknown) {
  return typeof value === "boolean" ? (value ? "停止分配" : "可分配") : "—";
}

function planSummary(plan: Snapshot) {
  if (!plan) return "未配置";
  return (
    <>
      {text(plan.name)} · {bytes(plan.bytes)} · {allocation(plan.archived)}
    </>
  );
}

function changedFields(
  before: Snapshot,
  after: Snapshot,
  fields: Record<
    string,
    {
      label: string;
      format: (value: unknown) => ReactNode;
    }
  >,
): QuotaChange[] {
  return Object.entries(fields).flatMap(([key, { label, format }]) => {
    const previous = before?.[key];
    const next = after?.[key];
    return previous === next ? [] : [{ key, label, before: format(previous), after: format(next) }];
  });
}

export function policyChanges(before: Snapshot, after: Snapshot): QuotaChange[] {
  const changes = changedFields(before, after, {
    default_bytes: { label: "默认额度", format: bytes },
  });
  const beforePlans = record(before?.plans) ?? {};
  const afterPlans = record(after?.plans) ?? {};
  for (const planKey of new Set([...Object.keys(beforePlans), ...Object.keys(afterPlans)])) {
    const previous = record(Object.hasOwn(beforePlans, planKey) ? beforePlans[planKey] : null);
    const next = record(Object.hasOwn(afterPlans, planKey) ? afterPlans[planKey] : null);
    const name = text(next?.name ?? previous?.name, planKey);
    if (!previous || !next) {
      if (previous || next)
        changes.push({
          key: `${planKey}:plan`,
          label: name,
          before: planSummary(previous),
          after: planSummary(next),
        });
      continue;
    }
    const fields = changedFields(previous, next, {
      name: { label: "名称", format: text },
      bytes: { label: "额度", format: bytes },
      archived: { label: "分配状态", format: allocation },
    });
    changes.push(
      ...fields.map((field) => ({
        ...field,
        key: `${planKey}:${field.key}`,
        label: `${name} · ${field.label}`,
      })),
    );
  }
  return changes;
}

export function auditChanges(action: string, before: Snapshot, after: Snapshot): QuotaChange[] {
  switch (action) {
    case "draft":
    case "publish":
      return [
        ...policyChanges(before, after),
        ...changedFields(before, after, {
          effective_at: { label: "生效时间", format: quotaDate },
        }),
      ];
    case "cancel":
      return changedFields(before, after, {
        state: {
          label: "发布状态",
          format: (value) =>
            value === "cancelled" ? "已取消" : value === "published" ? "待生效" : "—",
        },
      });
    case "entitlement":
      return changedFields(before, after, {
        plan_key: { label: "套餐代码", format: (value) => text(value, "未分配套餐") },
        override_bytes: {
          label: "长期配额覆盖",
          format: (value) => bytes(value, "继承套餐或默认配额"),
        },
        grant_bytes: { label: "临时扩容", format: bytes },
        grant_expires_at: { label: "临时扩容到期时间", format: quotaDate },
      });
    case "delegation":
      return changedFields(before, after, {
        enabled: {
          label:
            typeof after?.admin_id === "number"
              ? `管理员 #${after.admin_id} 的配额管理授权`
              : "配额管理授权",
          format: (value) => (typeof value === "boolean" ? (value ? "已授权" : "未授权") : "—"),
        },
      });
    default:
      return [];
  }
}

export function quotaDate(value: unknown) {
  return typeof value === "string" && Number.isFinite(Date.parse(value)) ? (
    <time dateTime={value}>{new Date(value).toLocaleString("zh-CN", { hour12: false })}</time>
  ) : (
    "—"
  );
}

export function QuotaChanges({
  changes,
  before,
  after,
  empty,
}: {
  changes: QuotaChange[];
  before: string;
  after: string;
  empty: string;
}) {
  if (!changes.length)
    return <p className="text-muted-foreground rounded-xl border p-4">{empty}</p>;
  return (
    <div className="divide-y rounded-xl border">
      {changes.map((entry) => (
        <section className="grid gap-2 p-3 wrap-anywhere" key={entry.key}>
          <h3 className="font-medium">{entry.label}</h3>
          <dl className="grid grid-cols-2 gap-3">
            <div>
              <dt className="text-muted-foreground text-xs">{before}</dt>
              <dd>{entry.before}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground text-xs">{after}</dt>
              <dd>{entry.after}</dd>
            </div>
          </dl>
        </section>
      ))}
    </div>
  );
}

const motionStyles = {
  "--quota-enter": ms(DURATION.slow),
  "--quota-exit": ms(DURATION.slowExit),
  "--quota-ease": EASE_OUT_CSS,
} as CSSProperties;

export function QuotaSheetContent({ className, ...props }: ComponentProps<typeof SheetContent>) {
  return (
    <SheetContent
      {...props}
      style={motionStyles}
      className={cn(
        "duration-(--quota-enter) ease-(--quota-ease) data-ending-style:duration-(--quota-exit)",
        "data-[side=right]:motion-reduce:data-ending-style:translate-x-0 data-[side=right]:motion-reduce:data-starting-style:translate-x-0",
        "data-[side=right]:max-sm:inset-y-0 data-[side=right]:max-sm:right-0 data-[side=right]:max-sm:w-full data-[side=right]:max-sm:rounded-none",
        className,
      )}
    />
  );
}
