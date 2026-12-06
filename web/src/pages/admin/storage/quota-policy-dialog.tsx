import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { CalendarClockIcon, RefreshCwIcon } from "lucide-react";
import { Link } from "react-router";

import {
  cancelQuotaPolicy,
  getQuotaPolicies,
  previewQuotaPolicy,
  publishQuotaPolicy,
  saveQuotaDraft,
  type QuotaPolicies,
  type QuotaPreview,
} from "@/api/storage-quota";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/admin-ui/dialog";
import { StorageBytes } from "@/components/storage-quota-values";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsTrigger } from "@/components/ui/tabs";
import { ApiError } from "@/utils/requests/request";

import { QuotaAuditLog } from "./quota-audit";
import { policyEdit, policyPayload, QuotaPolicyForm, type PolicyEdit } from "./quota-policy-form";
import { QuotaPolicyHistory } from "./quota-policy-history";
import { policyChanges, QuotaChanges, quotaDate } from "./quota-policy-values";
import { StorageTabsList } from "./storage-tabs-list";

type Action = "save" | "publish" | "cancel" | "reload";

const titles: Record<Action, string> = {
  save: "保存配额草稿",
  publish: "预览发布影响",
  cancel: "取消定时发布",
  reload: "重新加载配额策略",
};

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "操作失败，请重试";
}

export function QuotaPolicyDialog({
  open,
  writable,
  view,
  onViewChange,
  onDirtyChange,
  usersLink,
}: {
  open: boolean;
  writable: boolean;
  view?: string;
  onViewChange?: (value: string) => void;
  onDirtyChange?: (dirty: boolean) => void;
  usersLink?: string;
}) {
  const [data, setData] = useState<QuotaPolicies>();
  const [edit, setEdit] = useState<PolicyEdit>();
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [pageError, setPageError] = useState("");
  const [localTab, setLocalTab] = useState("edit");
  const tab = (view ?? localTab) === "audit" && !writable ? "edit" : (view ?? localTab);
  const [visited, setVisited] = useState(["edit"]);
  const [revision, setRevision] = useState(0);
  const [conflict, setConflict] = useState(false);
  const [action, setAction] = useState<Action>("save");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [draftReason, setDraftReason] = useState("");
  const [publishReason, setPublishReason] = useState("");
  const [cancelReason, setCancelReason] = useState("");
  const [scheduled, setScheduled] = useState(false);
  const [when, setWhen] = useState("");
  const [preview, setPreview] = useState<QuotaPreview>();
  const [previewing, setPreviewing] = useState(false);
  const [dialogError, setDialogError] = useState("");
  const previewRequest = useRef(0);
  const previewInFlight = useRef(false);
  const mutation = useRef(false);
  const editTab = useRef<HTMLButtonElement>(null);
  const triggeredBy = useRef<HTMLElement>(null);
  const stale =
    conflict ||
    (!!edit &&
      !!data &&
      (edit.baseId !== data.active.id || edit.draftId !== (data.draft?.id ?? 0)));
  const savedDraft = !!data?.draft && data.draft.base_id === data.active.id && !dirty;
  const canPreview = savedDraft && !data?.pending && !stale;
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const targetTime = when ? new Date(when).getTime() : NaN;
  const validTime = !scheduled || Number.isFinite(targetTime);

  useEffect(() => onDirtyChange?.(dirty), [dirty, onDirtyChange]);
  if (!visited.includes(tab)) setVisited([...visited, tab]);

  function setTab(next: string) {
    if (onViewChange) onViewChange(next);
    else setLocalTab(next);
  }

  const reset = useCallback((next: QuotaPolicies) => {
    setData(next);
    setEdit(policyEdit(next.draft ?? next.active, next));
    setDraftReason(next.draft?.reason ?? "");
    setPublishReason(next.draft?.reason ?? "");
    setDirty(false);
    setConflict(false);
  }, []);

  useEffect(() => {
    if (!open) return;
    let current = true;
    void getQuotaPolicies()
      .then((next) => {
        if (current) reset(next);
      })
      .catch(() => {
        if (current) setPageError("配额策略加载失败");
      });
    return () => {
      current = false;
    };
  }, [open, reset]);

  function clearPreview() {
    previewRequest.current += 1;
    setPreview(undefined);
  }

  function invalidate(next: PolicyEdit) {
    setEdit(next);
    setDirty(true);
    clearPreview();
    setMessage("");
  }

  function closeDialog() {
    previewRequest.current += 1;
    setDialogOpen(false);
  }

  function openAction(next: Action, trigger: HTMLElement) {
    triggeredBy.current = trigger;
    setDialogError("");
    clearPreview();
    if (next === "cancel") setCancelReason("");
    setAction(next);
    setDialogOpen(true);
  }

  async function run(operation: () => Promise<void>, inDialog: boolean) {
    if (mutation.current) return;
    mutation.current = true;
    setBusy(true);
    setPageError("");
    setDialogError("");
    setMessage("");
    try {
      await operation();
    } catch (error) {
      (inDialog ? setDialogError : setPageError)(errorMessage(error));
      if (inDialog && error instanceof ApiError && error.status === 409) {
        clearPreview();
        setConflict(true);
      }
    } finally {
      mutation.current = false;
      setBusy(false);
    }
  }

  function reload(discard: boolean, inDialog = false) {
    void run(async () => {
      const next = await getQuotaPolicies();
      if (discard || !dirty) reset(next);
      else setData(next);
      clearPreview();
      if (inDialog) closeDialog();
    }, inDialog);
  }

  async function previewDraft() {
    const draft = data?.draft;
    if (!draft || !canPreview || !validTime || mutation.current || previewInFlight.current) return;
    if (scheduled && targetTime <= Date.now()) {
      setDialogError("计划生效时间须晚于当前时间");
      return;
    }
    const request = ++previewRequest.current;
    previewInFlight.current = true;
    setPreview(undefined);
    setPreviewing(true);
    setDialogError("");
    try {
      const result = await previewQuotaPolicy(
        draft.id,
        scheduled ? new Date(targetTime).toISOString() : null,
      );
      if (request === previewRequest.current) setPreview(result);
    } catch (error) {
      if (request !== previewRequest.current) return;
      setDialogError(errorMessage(error));
      if (error instanceof ApiError && error.status === 409) setConflict(true);
    } finally {
      previewInFlight.current = false;
      setPreviewing(false);
    }
  }

  function submitAction(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (action === "reload") {
      reload(true, true);
      return;
    }
    if (!writable || !data || !edit) return;
    if (action === "save" && !stale && draftReason.trim()) {
      void run(async () => {
        const draft = await saveQuotaDraft({ ...policyPayload(edit), reason: draftReason.trim() });
        reset({ ...data, draft });
        complete("草稿已保存");
      }, true);
    } else if (action === "publish" && canPreview) {
      if (preview && publishReason.trim()) publish(data, preview);
      else if (!preview && !previewing) void previewDraft();
    } else if (action === "cancel" && data.pending && cancelReason.trim()) {
      const pending = data.pending;
      void run(async () => {
        await cancelQuotaPolicy(pending.id, cancelReason.trim());
        setData({ ...data, pending: null });
        complete("已取消定时发布");
      }, true);
    }
  }

  function complete(feedback: string) {
    setMessage(feedback);
    setRevision((value) => value + 1);
    closeDialog();
  }

  function publish(current: QuotaPolicies, result: QuotaPreview) {
    if (!current.draft) return;
    const expiry = Date.parse(result.expires_at);
    if (!Number.isFinite(expiry) || expiry <= Date.now()) {
      clearPreview();
      setDialogError("预览已过期，请重新计算影响");
      return;
    }
    const draft = current.draft;
    void run(async () => {
      const published = await publishQuotaPolicy(draft.id, result.id, publishReason.trim());
      reset({
        ...current,
        active: result.effective_at ? current.active : published,
        pending: result.effective_at ? published : null,
        draft: null,
      });
      complete(result.effective_at ? "已排定生效" : "策略已生效");
    }, true);
  }

  function changeTiming(next: boolean) {
    if (next === scheduled) return;
    setScheduled(next);
    setDialogError("");
    clearPreview();
  }

  return (
    <Tabs value={tab} onValueChange={(value) => setTab(String(value))} className="min-w-0 gap-4">
      {usersLink && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-muted-foreground">配置全站默认额度和用户套餐。</p>
          <Button nativeButton={false} variant="outline" size="sm" render={<Link to={usersLink} />}>
            查看用户配额
          </Button>
        </div>
      )}
      {data ? (
        <>
          <section
            aria-label="配额策略状态"
            className="bg-card/70 flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-xl border px-4 py-3 md:px-5"
          >
            <div className="flex flex-wrap items-center gap-2.5">
              <Badge
                variant="outline"
                className="border-status-success/25 bg-status-success/10 text-status-success"
              >
                当前生效
              </Badge>
              <span className="font-medium tabular-nums">
                默认 <StorageBytes bytes={data.active.default_bytes} />
              </span>
              <span className="text-muted-foreground text-xs">版本 {data.active.id}</span>
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm">
              <span className="text-muted-foreground">
                {dirty ? "有未保存的修改" : data.draft ? "草稿已保存" : "暂无草稿"}
              </span>
              {data.pending ? (
                <>
                  <span className="text-status-warning inline-flex flex-wrap items-center gap-1.5">
                    <CalendarClockIcon className="size-4" />
                    待生效 · {quotaDate(data.pending.effective_at)}
                  </span>
                  {writable && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={(event) => openAction("cancel", event.currentTarget)}
                    >
                      取消定时发布
                    </Button>
                  )}
                </>
              ) : (
                <span className="text-muted-foreground">暂无待生效计划</span>
              )}
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="刷新状态"
                title="刷新状态"
                disabled={busy}
                onClick={() => reload(false)}
              >
                <RefreshCwIcon />
              </Button>
            </div>
          </section>
          <StorageTabsList aria-label="配额策略视图">
            <TabsTrigger ref={editTab} value="edit">
              策略配置
            </TabsTrigger>
            <TabsTrigger value="history">历史版本</TabsTrigger>
            {writable && <TabsTrigger value="audit">操作记录</TabsTrigger>}
          </StorageTabsList>
          {stale && (
            <div
              role="alert"
              className="border-status-warning/30 bg-status-warning/10 flex flex-wrap items-center justify-between gap-2 rounded-xl border p-3 text-sm"
            >
              <p>策略状态已变化，请重新加载后核对。当前编辑仍保留。</p>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={(event) => openAction("reload", event.currentTarget)}
              >
                重新加载最新策略
              </Button>
            </div>
          )}
          {message && tab !== "edit" && (
            <p className="text-muted-foreground text-sm" role="status">
              {message}
            </p>
          )}
          <TabsContent value="edit" keepMounted className="min-w-0 space-y-4 md:space-y-6">
            {edit && (
              <QuotaPolicyForm
                edit={edit}
                onChange={invalidate}
                writable={writable}
                disabled={!writable || busy || stale}
              />
            )}
            {writable && (
              <div className="bg-background sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 text-sm">
                <div className="text-muted-foreground" role="status">
                  {message ||
                    (dirty ? "修改未保存" : data.draft ? "草稿尚未生效" : "当前显示生效策略")}
                  {data.pending && !dirty && (
                    <p className="text-xs">待生效计划完成或取消后可发布</p>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant={canPreview ? "outline" : "default"}
                    disabled={busy || stale || savedDraft}
                    onClick={(event) => openAction("save", event.currentTarget)}
                  >
                    保存草稿
                  </Button>
                  <Button
                    variant={canPreview ? "default" : "outline"}
                    disabled={busy || !canPreview}
                    onClick={(event) => openAction("publish", event.currentTarget)}
                  >
                    预览影响
                  </Button>
                </div>
              </div>
            )}
          </TabsContent>
          <TabsContent value="history" keepMounted className="min-w-0">
            {visited.includes("history") && (
              <QuotaPolicyHistory
                active={data.active}
                pending={data.pending}
                revision={revision}
                dirty={dirty}
                onLoad={
                  writable && !busy && !stale
                    ? (version) => {
                        invalidate(policyEdit(version, data));
                        setTab("edit");
                        requestAnimationFrame(() => editTab.current?.focus());
                      }
                    : undefined
                }
              />
            )}
          </TabsContent>
          {writable && (
            <TabsContent value="audit" keepMounted className="min-w-0">
              {visited.includes("audit") && <QuotaAuditLog revision={revision} />}
            </TabsContent>
          )}
        </>
      ) : (
        !pageError && (
          <p className="text-muted-foreground rounded-xl border p-4 text-sm" role="status">
            正在加载配额策略
          </p>
        )
      )}
      {pageError && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-3 rounded-xl border p-3 text-sm"
        >
          <span className="text-destructive">{pageError}</span>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => reload(false)}>
            重试
          </Button>
        </div>
      )}
      <Dialog
        open={dialogOpen}
        onOpenChange={(next) => {
          if (!next && !busy) closeDialog();
        }}
      >
        <DialogContent
          className="flex max-h-[min(88svh,760px)] flex-col gap-4 sm:max-w-xl"
          showCloseButton={!busy}
          finalFocus={() =>
            triggeredBy.current?.isConnected && !triggeredBy.current.hasAttribute("disabled")
              ? triggeredBy.current
              : editTab.current
          }
        >
          <DialogHeader className="pr-8">
            <DialogTitle>
              {action === "publish" && preview ? "确认发布配额策略" : titles[action]}
            </DialogTitle>
            {action === "reload" && (
              <DialogDescription>重新加载会替换当前未保存的编辑。</DialogDescription>
            )}
            {action === "cancel" && (
              <DialogDescription>
                版本 {data?.pending?.id} · {quotaDate(data?.pending?.effective_at)}
              </DialogDescription>
            )}
          </DialogHeader>
          <form onSubmit={submitAction} className="flex min-h-0 flex-col gap-4">
            <div className="space-y-4 overflow-y-auto p-1">
              {action === "publish" && data?.draft && (
                <>
                  {!preview && (
                    <>
                      <div role="group" aria-label="生效方式" className="flex flex-wrap gap-2">
                        <Button
                          type="button"
                          variant={scheduled ? "outline" : "secondary"}
                          aria-pressed={!scheduled}
                          onClick={() => changeTiming(false)}
                        >
                          立即生效
                        </Button>
                        <Button
                          type="button"
                          variant={scheduled ? "secondary" : "outline"}
                          aria-pressed={scheduled}
                          onClick={() => changeTiming(true)}
                        >
                          定时生效
                        </Button>
                      </div>
                      {scheduled && (
                        <label className="grid gap-1.5">
                          计划生效时间（{timezone}）
                          <Input
                            type="datetime-local"
                            required
                            value={when}
                            onChange={(event) => {
                              setWhen(event.target.value);
                              setDialogError("");
                              clearPreview();
                            }}
                          />
                        </label>
                      )}
                    </>
                  )}
                  {preview && (
                    <>
                      <QuotaImpact preview={preview} />
                      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                        <span>
                          {preview.effective_at ? (
                            <>计划生效 · {quotaDate(preview.effective_at)}</>
                          ) : (
                            "发布后立即生效"
                          )}
                        </span>
                        <Button
                          variant="ghost"
                          size="sm"
                          type="button"
                          disabled={busy}
                          onClick={clearPreview}
                        >
                          修改生效方式
                        </Button>
                      </div>
                      <p className="text-muted-foreground text-xs">
                        预览有效至 {quotaDate(preview.expires_at)}
                      </p>
                    </>
                  )}
                  <QuotaChanges
                    changes={policyChanges({ ...data.active }, { ...data.draft })}
                    before={`当前生效 · 版本 ${data.active.id}`}
                    after={`草稿 ${data.draft.id}`}
                    empty="配额配置与当前生效版本相同"
                  />
                </>
              )}
              {action === "save" && (
                <ReasonInput value={draftReason} onChange={setDraftReason} disabled={busy} />
              )}
              {action === "publish" && preview && (
                <ReasonInput value={publishReason} onChange={setPublishReason} disabled={busy} />
              )}
              {action === "cancel" && (
                <ReasonInput value={cancelReason} onChange={setCancelReason} disabled={busy} />
              )}
              {dialogError && (
                <p role="alert" className="text-destructive wrap-anywhere">
                  {dialogError}
                </p>
              )}
            </div>
            <DialogFooter className="flex-wrap">
              <Button type="button" variant="outline" disabled={busy} onClick={closeDialog}>
                返回
              </Button>
              {action === "reload" && (
                <Button disabled={busy} type="submit">
                  确认重新加载
                </Button>
              )}
              {action === "save" && (
                <Button disabled={busy || stale || !draftReason.trim()} type="submit">
                  保存草稿
                </Button>
              )}
              {action === "cancel" && (
                <Button disabled={busy || !cancelReason.trim() || !data?.pending} type="submit">
                  确认取消计划
                </Button>
              )}
              {action === "publish" && (
                <Button
                  type="submit"
                  disabled={
                    busy ||
                    previewing ||
                    !canPreview ||
                    (preview ? !publishReason.trim() : !validTime)
                  }
                >
                  {preview ? "确认发布" : previewing ? "正在计算" : "计算影响"}
                </Button>
              )}
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </Tabs>
  );
}

function ReasonInput({
  value,
  disabled,
  onChange,
}: {
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <label className="grid gap-1.5">
      操作原因
      <Input
        name="reason"
        required
        maxLength={300}
        disabled={disabled}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}

function QuotaImpact({ preview }: { preview: QuotaPreview }) {
  const items = [
    { label: "受影响用户", count: preview.affected },
    { label: "新增超额", count: preview.newly_over_limit },
    { label: "受影响且有在途预留", count: preview.with_in_flight },
  ];
  return (
    <dl className="grid grid-cols-1 gap-2 min-[420px]:grid-cols-3">
      {items.map(({ label, count }) => (
        <div key={label} className="bg-muted/70 grid gap-1 rounded-xl p-3">
          <dt className="text-muted-foreground text-xs">{label}</dt>
          <dd className="text-base font-semibold tabular-nums">{count} 人</dd>
        </div>
      ))}
    </dl>
  );
}
