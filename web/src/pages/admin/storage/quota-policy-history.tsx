import { useState } from "react";
import { ChevronRightIcon, HistoryIcon } from "lucide-react";

import { getQuotaHistory, type QuotaPolicy } from "@/api/storage-quota";
import {
  Sheet,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/admin-ui/sheet";
import { StorageBytes } from "@/components/storage-quota-values";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { CursorPage, useCursorPage } from "./cursor-page";
import { policyChanges, QuotaChanges, quotaDate, QuotaSheetContent } from "./quota-policy-values";

export function QuotaPolicyHistory({
  active,
  pending,
  revision,
  dirty,
  onLoad,
}: {
  active: QuotaPolicy;
  pending?: QuotaPolicy | null;
  revision: number;
  dirty: boolean;
  onLoad?: (version: QuotaPolicy) => void;
}) {
  const page = useCursorPage(getQuotaHistory, (entry) => entry.id, 20, revision);
  const [selected, setSelected] = useState<QuotaPolicy>();
  const [detailOpen, setDetailOpen] = useState(false);
  const [replacing, setReplacing] = useState(false);

  function status(version: QuotaPolicy) {
    if (version.id === active.id) return "当前生效";
    if (version.state === "cancelled") return "已取消";
    if (version.id === pending?.id) return "待生效";
    return "历史版本";
  }

  function load(version: QuotaPolicy) {
    setDetailOpen(false);
    onLoad?.(version);
  }

  return (
    <section aria-label="历史版本" className="bg-card/70 min-w-0 rounded-xl border">
      <CursorPage {...page} rowCount={page.rows.length} top />
      <div className="divide-y" aria-busy={page.busy}>
        {!page.rows.length && !page.error && (
          <p className="text-muted-foreground flex items-center justify-center gap-2 p-5 text-sm">
            <HistoryIcon className="size-4" />
            {page.busy ? "正在加载历史版本" : "暂无历史版本"}
          </p>
        )}
        {page.rows.map((version) => (
          <article
            key={version.id}
            className="grid min-h-14 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 p-4 text-sm md:grid-cols-[minmax(0,1fr)_minmax(9rem,auto)_auto]"
          >
            <div className="col-span-full min-w-0 md:col-span-1">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="font-medium">版本 {version.id}</h3>
                <Badge
                  variant="outline"
                  className={cn(
                    version.id === active.id &&
                      "border-status-success/25 bg-status-success/10 text-status-success",
                    version.state === "published" &&
                      version.id === pending?.id &&
                      "border-status-warning/25 bg-status-warning/10 text-status-warning",
                  )}
                >
                  {status(version)}
                </Badge>
              </div>
              {version.reason && (
                <p className="text-muted-foreground mt-1 line-clamp-2 wrap-anywhere">
                  {version.reason}
                </p>
              )}
            </div>
            <div className="grid min-w-0 gap-0.5 tabular-nums">
              <span>
                默认 <StorageBytes bytes={version.default_bytes} />
              </span>
              <span className="text-muted-foreground text-xs">
                {version.effective_at ? (
                  <>
                    {version.state === "cancelled" ? "原定 " : ""}
                    {quotaDate(version.effective_at)}
                  </>
                ) : (
                  "无生效时间记录"
                )}
              </span>
            </div>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setSelected(version);
                setReplacing(false);
                setDetailOpen(true);
              }}
            >
              查看差异
              <ChevronRightIcon />
            </Button>
          </article>
        ))}
      </div>
      <Sheet open={detailOpen} onOpenChange={setDetailOpen}>
        <QuotaSheetContent>
          <SheetHeader className="pr-14">
            <SheetTitle>
              版本 {selected?.id} · {selected && status(selected)}
            </SheetTitle>
            <SheetDescription>与当前生效的版本 {active.id} 对比</SheetDescription>
          </SheetHeader>
          {selected && (
            <div className="min-h-0 space-y-4 overflow-y-auto px-4 pb-4">
              {selected.reason && (
                <p className="text-muted-foreground wrap-anywhere">{selected.reason}</p>
              )}
              <QuotaChanges
                changes={policyChanges({ ...active }, { ...selected })}
                before="当前生效"
                after="所选版本"
                empty="与当前生效版本相同"
              />
            </div>
          )}
          {onLoad && selected && selected.id !== active.id && (
            <SheetFooter className="border-t">
              {replacing ? (
                <>
                  <p className="text-destructive" role="alert">
                    载入将替换当前未保存的修改。
                  </p>
                  <div className="flex flex-wrap justify-end gap-2">
                    <Button variant="outline" onClick={() => setReplacing(false)}>
                      保留当前编辑
                    </Button>
                    <Button onClick={() => load(selected)}>确认载入</Button>
                  </div>
                </>
              ) : (
                <Button
                  className="self-end"
                  onClick={() => (dirty ? setReplacing(true) : load(selected))}
                >
                  载入到编辑区
                </Button>
              )}
            </SheetFooter>
          )}
        </QuotaSheetContent>
      </Sheet>
    </section>
  );
}
