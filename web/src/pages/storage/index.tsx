import { useEffect, useState } from "react";
import { FileAudio, FileImage, FileText, FileVideo } from "lucide-react";
import { Link, useLocation, useSearchParams } from "react-router";

import { actOnPersonalLifecycle } from "@/api/storage-lifecycle";
import {
  confirmCleanup,
  cleanupProjectImpact,
  listCleanupItems,
  prepareCleanup,
  type CleanupAction,
  type CleanupItem,
  type CleanupProject,
  type CleanupProjectKind,
  type CleanupView,
} from "@/api/storage-cleanup";
import { hasStorageQuota } from "@/api/storage-usage";
import { usePersonalStorageUsage } from "@/components/personal-storage-usage";
import { StorageBytes } from "@/components/storage-quota-values";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { restoreProjectWithFeedback } from "@/utils/home/project-cleanup-result";
import { ApiError } from "@/utils/requests/request";

import { PersonalStorageLifecycle } from "../profile/storage-lifecycle";
import { CleanupMedia } from "./cleanup-media";
import { StorageUsageCard } from "./storage-usage-card";
import { Trash } from "./trash";

const cleanupViews = {
  candidate: "清理空间",
  all: "全部素材",
  trash: "回收站",
  record: "释放进度",
} satisfies Record<CleanupView, string>;
const views = { usage: "概览", candidate: cleanupViews.candidate, trash: cleanupViews.trash };
const kinds = { image: "图片", video: "视频", audio: "音频", text: "文本", other: "其他" };
const sources = { upload: "上传原件", generated: "生成结果" };
const reasons: Record<string, string> = {
  candidate: "可清理",
  referenced: "仍在项目或其他功能中使用",
  held: "管理员保护",
  unknown_location: "大小或存储位置待核对",
  projection_incomplete: "正在核对使用情况",
  project_recovery: "项目恢复期内保留",
};
const nameOf = (item: CleanupItem) => item.file_name || "未命名素材";
const isCleanupView = (value: unknown): value is CleanupView =>
  typeof value === "string" && Object.hasOwn(cleanupViews, value);
const totalBytes = (items: CleanupItem[]) =>
  items.reduce((total, item) => total + BigInt(item.byte_size), 0n).toString();
const isByteCount = (value: unknown): value is string =>
  typeof value === "string" && /^\d+$/.test(value);

function itemStatus(item: CleanupItem) {
  if (item.state === "deleted") return "已释放";
  if (item.state === "deleting") {
    if (!item.last_error) return "正在删除";
    if (item.next_attempt_at) return "正在重试";
    return item.can_retry ? "删除失败，可重试" : "需要管理员处理";
  }
  if (item.state === "trashed") return "回收站";
  return reasons[item.reason] ?? "正在核对使用情况";
}

function CleanupFilter({
  label,
  options,
  value,
  update,
}: {
  label: string;
  options: Record<string, string>;
  value: string;
  update: (value: string) => void;
}) {
  return (
    <label className="flex items-center gap-2 text-sm">
      {label}
      <select
        className="border-input bg-background h-9 rounded-lg border px-2"
        value={value}
        onChange={(event) => update(event.target.value)}
      >
        {Object.entries(options).map(([key, name]) => (
          <option key={key} value={key}>
            {name}
          </option>
        ))}
      </select>
    </label>
  );
}

export default function StorageManagement() {
  const [params, setParams] = useSearchParams();
  const { state } = useLocation();
  const returnTo: unknown = state?.returnTo;
  const shortage: unknown = state?.shortage;
  const required: unknown = state?.requiredBytes;
  const canReturn = typeof returnTo === "string" && /^\/(?![/\\])[^\\]*$/.test(returnTo);
  const { usage, loading, failed, refresh, revision } = usePersonalStorageUsage();
  const quota = !loading && !failed && usage && hasStorageQuota(usage) ? usage : undefined;
  const currentShortage =
    isByteCount(required) && quota && isByteCount(quota.available_bytes)
      ? BigInt(required) - BigInt(quota.available_bytes)
      : undefined;
  const readyToRetry = currentShortage !== undefined && currentShortage <= 0n;
  const requestedView = params.get("view");
  const assetId = params.get("asset") ?? undefined;
  const kindParam = params.get("project_kind");
  const projectKind = kindParam === "canvas" || kindParam === "drama" ? kindParam : undefined;
  const projectId = params.get("project") ?? undefined;
  const view = isCleanupView(requestedView)
    ? requestedView
    : assetId || projectId
      ? "candidate"
      : "usage";
  const tab = view === "record" ? "trash" : view === "all" ? "candidate" : view;
  const changeView = (value: unknown) =>
    setParams(isCleanupView(value) ? { view: value } : {}, { state, replace: canReturn });
  return (
    <section
      aria-label="我的空间"
      className="mx-auto grid w-full max-w-260 gap-4 px-4 pt-1 pb-24 md:px-6"
    >
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">我的空间</h1>
        {canReturn && (
          <Link
            to={returnTo}
            replace
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            返回原页面
          </Link>
        )}
      </header>
      {canReturn && isByteCount(shortage) && (
        <p role="status" className="bg-muted rounded-lg px-3 py-2 text-sm">
          {readyToRetry ? (
            "当前空间已足够，可以返回原页面重试。"
          ) : (
            <>
              {currentShortage === undefined ? "操作失败时还差" : "当前还差"}{" "}
              <StorageBytes bytes={currentShortage?.toString() ?? shortage} /> 空间。
            </>
          )}
        </p>
      )}
      <Tabs value={tab} onValueChange={changeView}>
        <TabsList variant="line" aria-label="我的空间" className="h-auto flex-wrap">
          {Object.entries(views).map(([key, title]) => (
            <TabsTrigger key={key} value={key}>
              {title}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="usage" className="grid gap-4">
          <StorageUsageCard onCleanup={() => changeView("candidate")} />
        </TabsContent>
        {isCleanupView(view) && (
          <TabsContent value={tab} className="grid gap-4">
            {projectId && projectKind && (
              <ProjectScope
                key={`${projectKind}/${projectId}`}
                kind={projectKind}
                id={projectId}
                onChange={refresh}
                onClear={() => changeView("candidate")}
              />
            )}
            {assetId && (
              <p className="flex items-center gap-3 text-sm">
                查看指定素材
                <Button variant="link" size="sm" onClick={() => changeView(tab)}>
                  清除筛选
                </Button>
              </p>
            )}
            {tab === "trash" && !assetId && !projectId && (
              <PersonalStorageLifecycle
                remindersOnly
                revision={revision}
                onStorageChanged={refresh}
              />
            )}
            {tab === "trash" ? (
              <Trash
                key={assetId ?? "all"}
                assetId={assetId}
                revision={revision}
                onChange={refresh}
              />
            ) : (
              <CleanupItems
                key={`${view}/${assetId}/${projectKind}/${projectId}`}
                view={view}
                assetId={assetId}
                projectKind={projectKind}
                projectId={projectId}
                usageRevision={revision}
                onChange={refresh}
              />
            )}
            {tab === "trash" && !projectId && (
              <CleanupItems
                view="record"
                assetId={assetId}
                usageRevision={revision}
                onChange={refresh}
              />
            )}
          </TabsContent>
        )}
      </Tabs>
    </section>
  );
}

function ProjectScope({
  kind,
  id,
  onChange,
  onClear,
}: {
  kind: CleanupProjectKind;
  id: string;
  onChange: () => void;
  onClear: () => void;
}) {
  const [project, setProject] = useState<CleanupProject | null>();
  const [canRestore, setCanRestore] = useState(false);
  const [working, setWorking] = useState(false);
  useEffect(() => {
    let active = true;
    void cleanupProjectImpact(kind, id).then(
      (result) => {
        if (active) {
          setProject(result);
          setCanRestore(
            Boolean(result.recovery_until && Date.parse(result.recovery_until) > Date.now()),
          );
        }
      },
      () => {
        if (active) setProject(null);
      },
    );
    return () => {
      active = false;
    };
  }, [kind, id]);
  return (
    <section
      aria-label="项目关联素材"
      className="bg-card flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4"
    >
      <div className="min-w-0 space-y-1">
        <p className="font-medium wrap-anywhere">{project?.title || "项目关联素材"}</p>
        <p className="text-muted-foreground text-sm">
          {project
            ? `${project.recoverable_count} 项独占 · ${project.shared_count} 项与其他项目或功能共用${project.unknown ? " · 部分引用待核对" : ""}`
            : project === null
              ? "暂时无法读取项目状态"
              : "正在核对项目使用情况"}
        </p>
        {canRestore && project?.recovery_until && (
          <p className="text-muted-foreground text-sm">
            可恢复至{" "}
            <time dateTime={project.recovery_until}>
              {new Date(project.recovery_until).toLocaleString("zh-CN")}
            </time>
          </p>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant="ghost" size="sm" onClick={onClear}>
          返回清理列表
        </Button>
        {canRestore && (
          <Button
            variant="outline"
            size="sm"
            disabled={working}
            onClick={async () => {
              setWorking(true);
              try {
                if (await restoreProjectWithFeedback(kind, id)) {
                  setCanRestore(false);
                  setProject((current) =>
                    current ? { ...current, recovery_until: null, deleted_at: null } : current,
                  );
                  onChange();
                }
              } finally {
                setWorking(false);
              }
            }}
          >
            恢复项目
          </Button>
        )}
      </div>
    </section>
  );
}

function CleanupItems({
  view,
  assetId,
  projectKind,
  projectId,
  usageRevision,
  onChange,
}: {
  view: CleanupView;
  assetId?: string;
  projectKind?: string;
  projectId?: string;
  usageRevision: number;
  onChange: () => void;
}) {
  const [kind, setKind] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [offset, setOffset] = useState(0);
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ key: string; items: CleanupItem[]; failed: boolean }>();
  const [selected, setSelected] = useState<string[]>([]);
  const [detailId, setDetailId] = useState<string>();
  const [review, setReview] = useState<{
    action: CleanupAction;
    preview: Awaited<ReturnType<typeof prepareCleanup>>;
  }>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  const requestKey = JSON.stringify([kind, search, offset, revision]);
  const loading = result?.key !== requestKey;
  const items = result?.items ?? [];
  const selectedItems = items.filter((item) => selected.includes(item.asset_id));
  const detail = items.find((item) => item.asset_id === detailId);
  const refresh = () => setRevision((value) => value + 1);

  useEffect(() => {
    let stale = false;
    void listCleanupItems({
      view,
      kind: kind || undefined,
      q: search || undefined,
      offset,
      asset_id: assetId,
      project_kind: projectKind,
      project_id: projectId,
    }).then(
      (next) => {
        if (!stale) {
          setResult({ key: requestKey, items: next, failed: false });
          if (view === "candidate" || view === "trash") {
            const visible = new Set(next.map((item) => item.asset_id));
            setSelected((previous) => previous.filter((id) => visible.has(id)));
          }
        }
      },
      () => {
        if (!stale)
          setResult((previous) => ({
            key: requestKey,
            items: previous?.items ?? [],
            failed: true,
          }));
      },
    );
    return () => {
      stale = true;
    };
  }, [view, kind, offset, requestKey, assetId, projectKind, projectId, search, usageRevision]);

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setMessage("");
    setFailed(false);
    try {
      await action();
    } catch {
      setFailed(true);
      setMessage("无法完成操作。请刷新并重新核对素材状态。");
    } finally {
      setBusy(false);
    }
  }

  const prepare = (action: CleanupAction, ids: string[]) =>
    void run(async () => {
      const preview = await prepareCleanup(action, ids);
      setDetailId(undefined);
      setReview({ action, preview });
    });
  const confirm = () =>
    void run(async () => {
      if (!review) return;
      const confirmation = await confirmCleanup(review.preview.id).catch((error: unknown) => {
        if (!(error instanceof ApiError) || error.status !== 409) throw error;
        setReview(undefined);
        setDetailId(undefined);
        setSelected([]);
        setOffset(0);
        refresh();
        onChange();
        setFailed(true);
        setMessage("素材状态已变化，请重新核对后再提交。");
        return null;
      });
      if (!confirmation) return;
      onChange();
      setReview(undefined);
      setSelected([]);
      setOffset(0);
      refresh();
      setMessage(
        review.action === "trash"
          ? `已将 ${confirmation.applied} 项素材移入回收站。永久删除后释放空间。`
          : `正在删除 ${confirmation.applied} 项素材，完成后更新可用空间。`,
      );
    });
  const mutate = (item: CleanupItem, action: "restore" | "retry") =>
    void run(async () => {
      await actOnPersonalLifecycle(item.asset_id, action);
      onChange();
      setDetailId(undefined);
      setOffset(0);
      refresh();
      setMessage(action === "restore" ? "素材已恢复。" : "已提交重试，处理结果会自动更新。");
    });
  const updateKind = (value: string) => {
    setKind(value);
    setSelected([]);
    setOffset(0);
  };
  const submitSearch = (query: string) => {
    setSearch(query.trim());
    setSelected([]);
    setDetailId(undefined);
    setOffset(0);
  };

  const unavailable = loading || busy || result?.failed;
  if (view === "record" && !items.length && !message && offset === 0 && !result?.failed)
    return null;

  return (
    <div className="bg-card grid gap-3 rounded-xl border p-4">
      {view === "record" ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-medium">空间释放记录</h2>
          <Button variant="outline" size="sm" disabled={loading} onClick={onChange}>
            刷新记录
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              submitSearch(searchInput);
            }}
          >
            <Input
              className="w-44"
              type="search"
              aria-label="素材名称"
              placeholder="搜索素材名称"
              maxLength={120}
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
            />
            <Button size="sm" type="submit" variant="outline">
              搜索
            </Button>
            {search && (
              <Button
                size="sm"
                type="button"
                variant="ghost"
                onClick={() => {
                  setSearchInput("");
                  submitSearch("");
                }}
              >
                清除搜索
              </Button>
            )}
          </form>
          {(view === "all" || view === "candidate") && (
            <CleanupFilter
              label="类型"
              options={{ "": "全部", ...kinds }}
              value={kind}
              update={updateKind}
            />
          )}
          <Button
            variant="outline"
            size="sm"
            disabled={loading}
            onClick={() => {
              setSelected([]);
              refresh();
            }}
          >
            刷新列表
          </Button>
        </div>
      )}
      {view === "trash" && (
        <p className="text-muted-foreground text-sm">
          回收站中的素材仍占用空间。到期前可以恢复，永久删除完成后释放空间。
        </p>
      )}
      {loading && (
        <p role="status" className="text-muted-foreground text-sm">
          正在读取素材
        </p>
      )}
      {result?.failed && (
        <p role="alert" className="text-destructive text-sm">
          暂时无法获取素材，请刷新列表。
        </p>
      )}
      {message && (
        <p
          role={failed ? "alert" : "status"}
          className={failed ? "text-destructive text-sm" : "text-sm"}
        >
          {message}
        </p>
      )}
      {!loading && !result?.failed && !items.length && (
        <p className="text-muted-foreground py-8 text-center text-sm">暂无符合条件的素材</p>
      )}
      <ul className="divide-y" aria-busy={loading}>
        {items.map((item) => (
          <li className="flex flex-wrap items-center gap-3 py-3" key={item.asset_id}>
            {(view === "candidate" || (view === "trash" && item.can_purge)) && (
              <input
                type="checkbox"
                disabled={loading || busy || result?.failed}
                aria-label={`选择 ${nameOf(item)}`}
                checked={selected.includes(item.asset_id)}
                onChange={(event) => {
                  const checked = event.target.checked;
                  setSelected((previous) =>
                    checked
                      ? [...previous, item.asset_id]
                      : previous.filter((id) => id !== item.asset_id),
                  );
                }}
              />
            )}
            <CleanupThumbnail item={item} />
            <div className="min-w-36 flex-1 wrap-anywhere">
              <p className="font-medium">{nameOf(item)}</p>
              <p className="text-muted-foreground text-xs">
                {kinds[item.kind as keyof typeof kinds] ?? "其他"} ·{" "}
                {sources[item.source as keyof typeof sources] ?? "来源待核对"} ·{" "}
                <StorageBytes bytes={item.byte_size} />
              </p>
            </div>
            <div className="text-sm" aria-live={view === "record" ? "polite" : undefined}>
              {view !== "candidate" && view !== "trash" && <p>{itemStatus(item)}</p>}
              {item.state === "trashed" && item.purge_at && (
                <p className="text-muted-foreground text-xs">
                  可恢复至 {new Date(item.purge_at).toLocaleString("zh-CN")}
                </p>
              )}
              {view === "record" && (
                <p className="text-muted-foreground text-xs">
                  {item.state === "deleted" ? "实际释放" : "仍计入已用"}{" "}
                  <StorageBytes bytes={item.byte_size} />
                </p>
              )}
            </div>
            {view === "trash" && item.purge_at && (
              <Button
                size="sm"
                variant="outline"
                disabled={unavailable}
                onClick={() => mutate(item, "restore")}
              >
                恢复
              </Button>
            )}
            {view === "trash" && item.can_purge && (
              <Button
                size="sm"
                variant="ghost"
                disabled={unavailable}
                onClick={() => prepare("purge", [item.asset_id])}
              >
                永久删除
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              disabled={loading || busy || result?.failed}
              onClick={() => setDetailId(item.asset_id)}
            >
              详情
            </Button>
          </li>
        ))}
      </ul>
      {selectedItems.length > 0 && (
        <div className="bg-card sticky bottom-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3">
          <strong className="text-sm">
            已选 {selectedItems.length} 项 · <StorageBytes bytes={totalBytes(selectedItems)} />
          </strong>
          <div className="flex flex-wrap gap-2">
            {view === "candidate" && (
              <Button
                size="sm"
                variant="outline"
                disabled={busy || loading || result?.failed}
                onClick={() =>
                  prepare(
                    "trash",
                    selectedItems.map((item) => item.asset_id),
                  )
                }
              >
                移入回收站
              </Button>
            )}
            {view === "trash" && selectedItems.every((item) => item.can_purge) && (
              <Button
                size="sm"
                variant="destructive"
                disabled={busy || loading || result?.failed}
                onClick={() =>
                  prepare(
                    "purge",
                    selectedItems.map((item) => item.asset_id),
                  )
                }
              >
                批量永久删除
              </Button>
            )}
          </div>
        </div>
      )}
      {(offset > 0 || items.length === 30) && (
        <div className="flex gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={loading || offset === 0}
            onClick={() => {
              setSelected([]);
              setOffset(offset - 30);
            }}
          >
            上一页
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={loading || items.length !== 30}
            onClick={() => {
              setSelected([]);
              setOffset(offset + 30);
            }}
          >
            下一页
          </Button>
        </div>
      )}
      <Sheet
        open={Boolean(detail)}
        onOpenChange={(open) => {
          if (!open) setDetailId(undefined);
        }}
      >
        <SheetContent className="data-[side=right]:w-full data-[side=right]:sm:max-w-110">
          {detail && (
            <>
              <SheetHeader className="pr-12">
                <SheetTitle className="wrap-anywhere">{nameOf(detail)}</SheetTitle>
                <SheetDescription>
                  {itemStatus(detail)} · <StorageBytes bytes={detail.byte_size} />
                </SheetDescription>
              </SheetHeader>
              <div className="grid gap-3 overflow-auto px-4 pb-4">
                <p className="text-muted-foreground text-xs">
                  登记于 {new Date(detail.created_at).toLocaleDateString("zh-CN")}
                </p>
                {detail.state === "trashed" && detail.purge_at && (
                  <p>
                    可恢复至{" "}
                    <time dateTime={detail.purge_at}>
                      {new Date(detail.purge_at).toLocaleString("zh-CN")}
                    </time>
                  </p>
                )}
                {detail.state === "deleted" && detail.deleted_at && (
                  <p>
                    释放于{" "}
                    <time dateTime={detail.deleted_at}>
                      {new Date(detail.deleted_at).toLocaleString("zh-CN")}
                    </time>
                  </p>
                )}
                {detail.recovery_until && (
                  <p>
                    项目可恢复至 {new Date(detail.recovery_until).toLocaleString()}
                    ，期间素材会继续保留。
                  </p>
                )}
                {detail.weak_count > 0 && (
                  <p className="text-sm">
                    此素材在 {detail.weak_count}{" "}
                    个素材库条目中。移入回收站后暂时隐藏，恢复后重新显示。
                  </p>
                )}
                {!["deleting", "deleted"].includes(detail.state) && (
                  <CleanupMedia
                    key={detail.asset_id}
                    id={detail.asset_id}
                    kind={detail.kind}
                    title={nameOf(detail)}
                  />
                )}
                {message && failed && (
                  <p role="alert" className="text-destructive text-sm">
                    {message}
                  </p>
                )}
                <div className="flex flex-wrap gap-2">
                  {detail.can_purge && detail.state !== "trashed" && (
                    <Button disabled={busy} onClick={() => prepare("trash", [detail.asset_id])}>
                      移入回收站
                    </Button>
                  )}
                  {detail.state === "trashed" && (
                    <Button
                      disabled={busy || !detail.purge_at}
                      onClick={() => mutate(detail, "restore")}
                    >
                      恢复
                    </Button>
                  )}
                  {detail.can_purge && detail.state === "trashed" && (
                    <Button
                      disabled={busy}
                      variant="destructive"
                      onClick={() => prepare("purge", [detail.asset_id])}
                    >
                      立即永久删除
                    </Button>
                  )}
                  {detail.can_retry && (
                    <Button disabled={busy} onClick={() => mutate(detail, "retry")}>
                      重试删除
                    </Button>
                  )}
                </div>
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>
      <AlertDialog
        open={Boolean(review)}
        onOpenChange={(open) => {
          if (!open && !busy) setReview(undefined);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {review?.action === "purge" ? "永久删除素材？" : "移入回收站？"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {review?.action === "purge"
                ? "删除后无法恢复。删除完成后释放空间。"
                : "到期前可以恢复，期间仍计入已用空间。"}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {review && (
            <div className="grid min-w-0 gap-2 text-sm">
              <strong>
                {review.preview.items.length} 项 · 预计可释放{" "}
                <StorageBytes bytes={totalBytes(review.preview.items)} />
              </strong>
              <ul className="max-h-48 overflow-auto rounded-lg border p-3">
                {review.preview.items.map((item) => (
                  <li className="wrap-anywhere" key={item.asset_id}>
                    {nameOf(item)} · <StorageBytes bytes={item.byte_size} />
                    {item.weak_count > 0 && ` · 涉及素材库归档 ${item.weak_count} 项`}
                  </li>
                ))}
              </ul>
              {message && failed && (
                <p role="alert" className="text-destructive">
                  {message}
                </p>
              )}
            </div>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>取消</AlertDialogCancel>
            <Button
              disabled={busy}
              variant={review?.action === "purge" ? "destructive" : "default"}
              onClick={confirm}
            >
              {review?.action === "purge" ? "确认永久删除" : "确认移入"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

const thumbnailIcons = { image: FileImage, video: FileVideo, audio: FileAudio };

function CleanupThumbnail({ item }: { item: CleanupItem }) {
  const [failedKey, setFailedKey] = useState<string>();
  const Icon = thumbnailIcons[item.kind as keyof typeof thumbnailIcons] ?? FileText;
  const key = item.thumbnail_key;
  const path = key?.split("/").map(encodeURIComponent).join("/");
  const variant = item.kind === "video" ? "poster" : "thumb";
  return (
    <span
      className="bg-muted text-muted-foreground grid size-11 shrink-0 place-items-center overflow-hidden rounded-md"
      aria-hidden="true"
    >
      {path && key !== failedKey ? (
        <img
          className="size-full object-cover"
          loading="lazy"
          src={`/files/${path}?v=${variant}`}
          alt=""
          onError={() => setFailedKey(key)}
        />
      ) : (
        <Icon className="size-4" />
      )}
    </span>
  );
}
