import { useCallback, useState } from "react";
import { ChevronRightIcon, ListChecksIcon } from "lucide-react";

import { getQuotaAudit, type QuotaAudit } from "@/api/storage-quota";
import { Sheet, SheetDescription, SheetHeader, SheetTitle } from "@/components/admin-ui/sheet";
import { Button } from "@/components/ui/button";

import { CursorPage, useCursorPage } from "./cursor-page";
import { auditChanges, QuotaChanges, quotaDate, QuotaSheetContent } from "./quota-policy-values";

const labels: Record<string, string> = {
  draft: "保存草稿",
  publish: "发布策略",
  cancel: "取消定时发布",
  entitlement: "调整用户配额",
  delegation: "历史授权变更",
};

function auditLabel(action: string) {
  return Object.hasOwn(labels, action) ? labels[action] : "其他操作";
}

function auditTarget(entry: QuotaAudit) {
  if (typeof entry.target_user_id === "number") return `用户 #${entry.target_user_id}`;
  if (["draft", "publish", "cancel"].includes(entry.action)) {
    const version = entry.after_value?.id ?? entry.before_value?.id;
    if (typeof version === "number" || typeof version === "string") {
      return `${entry.action === "draft" ? "草稿" : "版本"} ${version}`;
    }
  }
  return "全站配额策略";
}

export function QuotaAuditLog({ userId, revision }: { userId?: number; revision: number }) {
  const [action, setAction] = useState("");
  const load = useCallback(
    (cursor?: number) => getQuotaAudit(userId, cursor, action || undefined),
    [userId, action],
  );
  const page = useCursorPage(load, (row) => row.id, 50, revision);
  const [selected, setSelected] = useState<QuotaAudit>();
  const [detailOpen, setDetailOpen] = useState(false);
  const standalone = userId === undefined;

  return (
    <section className="bg-card/70 min-w-0 rounded-xl border text-sm" aria-label="操作记录">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
        <h3 className="font-medium">操作记录</h3>
        <select
          aria-label="操作类型"
          className="border-input bg-background focus-visible:ring-ring h-8 rounded-lg border px-2 focus-visible:ring-2"
          value={action}
          onChange={(event) => setAction(event.target.value)}
        >
          <option value="">全部操作</option>
          {Object.entries(labels).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
      </div>
      {standalone && <CursorPage {...page} rowCount={page.rows.length} top />}
      <div
        key={`${action}:${page.page}`}
        aria-busy={page.busy}
        className={standalone ? "divide-y" : "max-h-[55svh] divide-y overflow-y-auto"}
      >
        {!page.error && !page.rows.length && (
          <div className="text-muted-foreground flex flex-wrap items-center justify-center gap-2 p-5">
            <ListChecksIcon className="size-4" />
            {page.busy ? "正在加载操作记录" : action ? "没有符合筛选条件的记录" : "暂无操作记录"}
            {action && !page.busy && (
              <Button variant="ghost" size="sm" onClick={() => setAction("")}>
                重置筛选
              </Button>
            )}
          </div>
        )}
        {page.rows.map((entry) => (
          <article
            key={entry.id}
            className="grid min-h-14 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 p-4 md:grid-cols-[minmax(0,1fr)_minmax(9rem,auto)_auto]"
          >
            <div className="col-span-full min-w-0 md:col-span-1">
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 wrap-anywhere">
                <h4 className="font-medium">{auditLabel(entry.action)}</h4>
                <span className="text-muted-foreground">{auditTarget(entry)}</span>
              </div>
              {entry.reason && (
                <p className="text-muted-foreground mt-1 line-clamp-2 wrap-anywhere">
                  {entry.reason}
                </p>
              )}
            </div>
            <div className="grid min-w-0 gap-0.5 tabular-nums">
              <span>管理员 #{entry.actor_id}</span>
              <span className="text-muted-foreground text-xs">{quotaDate(entry.created_at)}</span>
            </div>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setSelected(entry);
                setDetailOpen(true);
              }}
            >
              查看详情
              <ChevronRightIcon />
            </Button>
          </article>
        ))}
      </div>
      {!standalone && <CursorPage {...page} />}
      <Sheet open={detailOpen} onOpenChange={setDetailOpen}>
        <QuotaSheetContent>
          <SheetHeader className="pr-14">
            <SheetTitle>{selected ? auditLabel(selected.action) : "操作记录详情"}</SheetTitle>
            {selected && <SheetDescription>{auditTarget(selected)}</SheetDescription>}
          </SheetHeader>
          {selected && (
            <div className="min-h-0 space-y-4 overflow-y-auto px-4 pb-4">
              <dl className="grid gap-3 sm:grid-cols-2">
                <div>
                  <dt className="text-muted-foreground">操作者</dt>
                  <dd>管理员 #{selected.actor_id}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">操作时间</dt>
                  <dd>{quotaDate(selected.created_at)}</dd>
                </div>
                {selected.reason && (
                  <div className="wrap-anywhere sm:col-span-2">
                    <dt className="text-muted-foreground">操作原因</dt>
                    <dd>{selected.reason}</dd>
                  </div>
                )}
              </dl>
              <QuotaChanges
                changes={auditChanges(selected.action, selected.before_value, selected.after_value)}
                before="调整前"
                after="调整后"
                empty="暂无可展示的字段变化"
              />
              <details key={selected.id} className="rounded-xl border p-3">
                <summary className="text-muted-foreground cursor-pointer">原始数据</summary>
                <pre className="bg-muted mt-2 rounded p-2 text-xs whitespace-pre-wrap wrap-anywhere">
                  {JSON.stringify(
                    {
                      action: selected.action,
                      before_value: selected.before_value,
                      after_value: selected.after_value,
                    },
                    null,
                    2,
                  )}
                </pre>
              </details>
            </div>
          )}
        </QuotaSheetContent>
      </Sheet>
    </section>
  );
}
