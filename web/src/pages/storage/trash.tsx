import { useEffect, useRef, useState } from "react";
import { Clapperboard, FileAudio, FileImage, FileText, FileVideo, Workflow } from "lucide-react";

import {
  confirmCleanup,
  getTrashReceipt,
  listTrash,
  prepareTrashPurge,
  restoreDeletedProject,
  type TrashItem,
  type TrashPage,
  type TrashPreview,
  type TrashReceipt,
} from "@/api/storage-cleanup";
import { actOnPersonalLifecycle } from "@/api/storage-lifecycle";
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
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { ApiError } from "@/utils/requests/request";

import { CleanupMedia } from "./cleanup-media";

const PAGE_SIZE = 30;
const types = {
  canvas: { title: "画布", icon: Workflow },
  drama: { title: "短剧", icon: Clapperboard },
  image: { title: "图片", icon: FileImage },
  video: { title: "视频", icon: FileVideo },
  audio: { title: "音频", icon: FileAudio },
  text: { title: "文本", icon: FileText },
};
const info = (kind: string) =>
  types[kind as keyof typeof types] ?? { title: "素材", icon: FileText };
const isWork = <T extends { kind: string }>(item: T): item is T & { kind: "canvas" | "drama" } =>
  item.kind === "canvas" || item.kind === "drama";
const itemKey = (item: TrashItem) => `${item.kind}/${item.id}`;
const dateText = (date: string) =>
  new Date(date).toLocaleString("zh-CN", { dateStyle: "medium", timeStyle: "short" });

type Review = { preview: TrashPreview; all: boolean };

export function Trash({
  assetId,
  revision,
  onChange,
}: {
  assetId?: string;
  revision: number;
  onChange: () => void;
}) {
  const [input, setInput] = useState("");
  const [query, setQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const [reload, setReload] = useState(0);
  const [result, setResult] = useState<{ key: string; scope: string; page?: TrashPage }>();
  const [selected, setSelected] = useState<string[]>([]);
  const [detail, setDetail] = useState<TrashItem>();
  const [review, setReview] = useState<Review>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [batch, setBatch] = useState<string>();
  const [receipt, setReceipt] = useState<TrashReceipt>();
  const [receiptFailed, setReceiptFailed] = useState(false);
  const focusReturn = useRef<HTMLElement | null>(null);
  const refreshButton = useRef<HTMLButtonElement>(null);
  const scope = JSON.stringify([assetId, offset, query]);
  const requestKey = JSON.stringify([scope, revision, reload]);
  const current = result?.key === requestKey ? result : undefined;
  const page = result?.scope === scope ? result.page : undefined;
  const visibleItems = page?.items ?? [];
  const picked = visibleItems.filter((item) => selected.includes(itemKey(item)));
  const completed = receipt ? receipt.released_count + receipt.project_count : 0;
  const isPending = Boolean(receipt?.pending_count);

  useEffect(() => {
    let active = true;
    void listTrash(offset, query, assetId).then(
      (page) => {
        if (!active) return;
        if (offset > 0 && page.items.length === 0) setOffset(0);
        setResult({ key: requestKey, scope, page });
      },
      () => {
        if (active) setResult({ key: requestKey, scope });
      },
    );
    return () => {
      active = false;
    };
  }, [assetId, offset, query, requestKey, scope]);

  useEffect(() => {
    if (!batch) return;
    let active = true;
    void getTrashReceipt(batch).then(
      (next) => {
        if (active) {
          setReceipt(next);
          setReceiptFailed(false);
        }
      },
      () => {
        if (active) setReceiptFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [batch, reload, revision]);

  const deleting = visibleItems.some((item) => item.state === "deleting" && !item.last_error);
  useEffect(() => {
    if (!deleting && !isPending) return;
    const timer = window.setTimeout(() => {
      setReload((value) => value + 1);
      onChange();
    }, 5000);
    return () => window.clearTimeout(timer);
  }, [deleting, isPending, reload, onChange]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setMessage("");
    setError("");
    try {
      await action();
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 409) {
        setReview(undefined);
        setSelected([]);
        setReload((value) => value + 1);
        setError("回收站内容已变化，请重新核对后再提交。");
      } else {
        setError("无法完成操作，请重试。");
      }
    } finally {
      setBusy(false);
    }
  }

  function restore(items: TrashItem[]) {
    void run(async () => {
      const outcomes = await Promise.allSettled(
        items.map((item) =>
          isWork(item)
            ? restoreDeletedProject(item.kind, item.id)
            : actOnPersonalLifecycle(item.id, "restore"),
        ),
      );
      const failures = items.filter((_, index) => outcomes[index]?.status === "rejected");
      const restored = items.length - failures.length;
      const single = items[0];
      if (restored && items.length === 1 && single) {
        setMessage(
          isWork(single)
            ? `已恢复「${single.title}」，可在${single.original_location}查看。`
            : "素材已恢复。",
        );
      } else if (restored) {
        setMessage(`已恢复 ${restored} 项。`);
      }
      if (failures.length) setError(`${failures.length} 项未能恢复，请核对恢复期限后重试。`);
      setSelected(failures.map(itemKey));
      if (restored) {
        setDetail(undefined);
        onChange();
        setReload((value) => value + 1);
      }
    });
  }

  function prepare(items: TrashItem[], all = false) {
    void run(async () => {
      const preview = await prepareTrashPurge(
        all
          ? { all: true }
          : {
              ids: items.filter((item) => !isWork(item)).map((item) => item.id),
              projects: items.filter(isWork).map(({ id, kind }) => ({ id, kind })),
            },
      );
      setReview({ preview, all: all && preview.all_clearable });
    });
  }

  const clearable = Boolean(
    page && page.total > 0 && page.total === page.purgeable_count && !query && !assetId,
  );
  const locked = busy || !current?.page;
  const finishFocus = () =>
    focusReturn.current?.isConnected ? focusReturn.current : refreshButton.current;
  return (
    <section aria-label="回收站内容" className="bg-card min-w-0 space-y-4 rounded-xl border p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="font-medium">回收站{page ? ` · ${page.total} 项` : ""}</h2>
          <p className="text-muted-foreground mt-1 text-sm">回收站中的素材仍占用空间。</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            ref={refreshButton}
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => {
              setReload((value) => value + 1);
              onChange();
            }}
          >
            刷新回收站
          </Button>
          {clearable && (
            <Button
              variant="outline"
              size="sm"
              disabled={locked}
              onClick={(event) => {
                focusReturn.current = event.currentTarget;
                prepare([], true);
              }}
            >
              清空回收站
            </Button>
          )}
        </div>
      </div>
      <form
        className="flex flex-wrap gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          setQuery(input.trim());
          setOffset(0);
          setSelected([]);
        }}
      >
        <Input
          className="max-w-64"
          type="search"
          aria-label="搜索名称或原位置"
          placeholder="搜索名称或原位置"
          value={input}
          maxLength={120}
          onChange={(event) => setInput(event.target.value)}
        />
        <Button type="submit" variant="outline" size="sm" disabled={busy}>
          搜索
        </Button>
      </form>
      {picked.length > 0 && (
        <div className="bg-muted flex flex-wrap items-center gap-2 rounded-lg px-3 py-2 text-sm">
          <span className="mr-auto">已选 {picked.length} 项</span>
          <Button size="sm" variant="ghost" disabled={locked} onClick={() => setSelected([])}>
            取消选择
          </Button>
          {picked.every((item) => item.can_restore) && (
            <Button size="sm" variant="outline" disabled={locked} onClick={() => restore(picked)}>
              恢复所选
            </Button>
          )}
          {picked.every((item) => item.can_purge) && (
            <Button
              size="sm"
              variant="outline"
              disabled={locked}
              onClick={(event) => {
                focusReturn.current = event.currentTarget;
                prepare(picked);
              }}
            >
              永久删除所选
            </Button>
          )}
        </div>
      )}
      {message && (
        <p role="status" className="text-sm">
          {message}
        </p>
      )}
      {error && !review && (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      )}
      {receipt && !isPending && (
        <p role="status" className="bg-muted rounded-lg px-3 py-2 text-sm">
          已永久删除 {completed} 项 · 实际释放 <StorageBytes bytes={receipt.released_bytes} />
          {completed < receipt.total && ` · ${receipt.total - completed} 项未完成，可在列表查看`}
        </p>
      )}
      {receipt && isPending && receipt.released_count > 0 && (
        <p role="status" className="text-sm">
          目前实际释放 <StorageBytes bytes={receipt.released_bytes} />
          ，其余素材仍在处理。
        </p>
      )}
      {batch && !receipt && !receiptFailed && (
        <p role="status" className="text-muted-foreground text-sm">
          正在核对删除结果。
        </p>
      )}
      {receipt && isPending && receipt.released_count === 0 && (
        <p role="status" className="text-muted-foreground text-sm">
          正在删除素材，完成后更新可用空间。
        </p>
      )}
      {receiptFailed && (
        <p role="status" className="text-muted-foreground text-sm">
          暂时无法读取释放结果，可刷新回收站。
        </p>
      )}
      {!current && !page ? (
        <p role="status" className="text-muted-foreground text-sm">
          正在读取回收站…
        </p>
      ) : !page ? (
        <p role="alert" className="text-destructive text-sm">
          无法读取回收站，请刷新重试。
        </p>
      ) : (
        !visibleItems.length && (
          <p className="text-muted-foreground py-5 text-center text-sm">
            {query || assetId ? "没有找到匹配的内容" : "回收站为空"}
          </p>
        )
      )}
      {visibleItems.length > 0 && (
        <ul className="divide-border divide-y">
          {visibleItems.map((item) => (
            <TrashRow
              key={itemKey(item)}
              item={item}
              locked={locked}
              selected={selected.includes(itemKey(item))}
              onSelect={(checked) =>
                setSelected((previous) =>
                  checked
                    ? [...previous, itemKey(item)]
                    : previous.filter((key) => key !== itemKey(item)),
                )
              }
              onPreview={(trigger) => {
                focusReturn.current = trigger;
                setDetail(item);
              }}
              onPurge={(trigger) => {
                focusReturn.current = trigger;
                prepare([item]);
              }}
              onRestore={() => restore([item])}
              onRetry={() =>
                void run(async () => {
                  await actOnPersonalLifecycle(item.id, "retry");
                  onChange();
                  setReload((value) => value + 1);
                  setMessage("已提交重试，处理完成后更新空间。");
                })
              }
            />
          ))}
        </ul>
      )}
      {page && (offset > 0 || page.matched > PAGE_SIZE) && (
        <div className="flex items-center justify-end gap-2 text-sm">
          <span className="text-muted-foreground">
            {offset + 1}–{offset + visibleItems.length} / {page.matched}
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={locked || !offset}
            onClick={() => {
              setSelected([]);
              setOffset(offset - PAGE_SIZE);
            }}
          >
            上一页
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={locked || offset + PAGE_SIZE >= page.matched}
            onClick={() => {
              setSelected([]);
              setOffset(offset + PAGE_SIZE);
            }}
          >
            下一页
          </Button>
        </div>
      )}
      <Sheet
        open={Boolean(detail)}
        onOpenChange={(open) => {
          if (!open) setDetail(undefined);
        }}
      >
        <SheetContent finalFocus={finishFocus} className="overflow-y-auto">
          {detail && <TrashDetail item={detail} />}
        </SheetContent>
      </Sheet>
      <TrashReview
        review={review}
        busy={busy}
        error={error}
        finalFocus={finishFocus}
        close={() => setReview(undefined)}
        confirm={() =>
          void run(async () => {
            if (!review) return;
            await confirmCleanup(review.preview.id);
            setBatch(review.preview.id);
            setReceipt(undefined);
            setReceiptFailed(false);
            setReview(undefined);
            setSelected([]);
            setReload((value) => value + 1);
            onChange();
          })
        }
      />
    </section>
  );
}

function TrashRow({
  item,
  locked,
  selected,
  onSelect,
  onPreview,
  onRestore,
  onPurge,
  onRetry,
}: {
  item: TrashItem;
  locked: boolean;
  selected: boolean;
  onSelect: (checked: boolean) => void;
  onPreview: (trigger: HTMLElement) => void;
  onPurge: (trigger: HTMLElement) => void;
  onRestore: () => void;
  onRetry: () => void;
}) {
  const { icon: Icon, title } = info(item.kind);
  const cover = useRef<HTMLSpanElement>(null);
  const [showCover, setShowCover] = useState(false);
  useEffect(() => {
    if (
      !cover.current ||
      !item.has_thumbnail ||
      !item.preview_asset_id ||
      typeof IntersectionObserver === "undefined"
    )
      return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) {
          setShowCover(true);
          observer.disconnect();
        }
      },
      { rootMargin: "120px" },
    );
    observer.observe(cover.current);
    return () => observer.disconnect();
  }, [item.has_thumbnail, item.preview_asset_id]);
  return (
    <li className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-2 py-3 sm:grid-cols-[auto_minmax(0,1fr)_auto]">
      <input
        type="checkbox"
        className="accent-primary mx-1 size-4"
        aria-label={`选择 ${item.title}`}
        checked={selected}
        disabled={locked || !(item.can_restore || item.can_purge)}
        onChange={(event) => onSelect(event.target.checked)}
      />
      <div className="flex min-w-0 items-center gap-3">
        <button
          type="button"
          aria-label={`预览 ${item.title}`}
          className="focus-visible:ring-ring shrink-0 rounded-lg focus-visible:ring-2"
          disabled={locked || item.state === "deleting"}
          onClick={(event) => onPreview(event.currentTarget)}
        >
          <span
            ref={cover}
            className="bg-muted text-muted-foreground relative grid h-11 w-14 place-items-center overflow-hidden rounded-lg sm:h-13 sm:w-19"
          >
            <Icon className="size-5" aria-hidden />
            {showCover && item.has_thumbnail && item.preview_asset_id && (
              <CleanupMedia
                key={item.preview_asset_id}
                thumbnail
                id={item.preview_asset_id}
                kind="image"
                title={item.title}
              />
            )}
          </span>
        </button>
        <div className="min-w-0 space-y-1">
          <button
            type="button"
            className="text-left text-sm font-medium wrap-anywhere hover:underline disabled:no-underline"
            disabled={locked || item.state === "deleting"}
            onClick={(event) => onPreview(event.currentTarget)}
          >
            {item.title}
          </button>
          <p className="text-muted-foreground text-xs wrap-anywhere">
            {title} · {item.original_location}
            <TrashSize item={item} />
          </p>
          <p className="text-muted-foreground text-xs">
            <time dateTime={item.trashed_at}>{dateText(item.trashed_at)}</time> 删除
            {item.recovery_until && item.can_restore && (
              <>
                {" "}
                · <time dateTime={item.recovery_until}>{dateText(item.recovery_until)}</time>{" "}
                前可恢复
              </>
            )}
          </p>
        </div>
      </div>
      <div className="col-start-2 flex flex-wrap items-center gap-2 sm:col-start-auto">
        {item.state === "deleting" && (
          <span className="text-muted-foreground text-sm">
            {item.last_error ? (item.can_retry ? "删除遇到问题" : "等待处理") : "正在删除"}
          </span>
        )}
        {item.can_retry && (
          <Button variant="outline" size="sm" disabled={locked} onClick={onRetry}>
            重试
          </Button>
        )}
        {item.can_restore && (
          <Button variant="outline" size="sm" disabled={locked} onClick={onRestore}>
            恢复
          </Button>
        )}
        {item.can_purge && (
          <Button
            variant="ghost"
            size="sm"
            disabled={locked}
            onClick={(event) => onPurge(event.currentTarget)}
          >
            永久删除
          </Button>
        )}
      </div>
    </li>
  );
}

function TrashSize({ item }: { item: TrashItem }) {
  if (!isWork(item))
    return (
      <>
        {" "}
        · <StorageBytes bytes={item.byte_size} />
      </>
    );
  if (item.content_count === undefined) return null;
  return (
    <>
      {" "}
      · {item.content_count} {item.kind === "drama" ? "集" : "个节点"}
    </>
  );
}

function TrashDetail({ item }: { item: TrashItem }) {
  return (
    <>
      <SheetHeader>
        <SheetTitle className="wrap-anywhere">{item.title}</SheetTitle>
        <SheetDescription>
          {info(item.kind).title} · {item.original_location}
          <TrashSize item={item} />
        </SheetDescription>
      </SheetHeader>
      <div className="grid gap-3 px-4 pb-4">
        {item.preview_asset_id ? (
          <CleanupMedia
            key={item.preview_asset_id}
            id={item.preview_asset_id}
            kind={isWork(item) ? "image" : item.kind}
            title={item.title}
          />
        ) : (
          <p className="bg-muted text-muted-foreground rounded-lg px-3 py-8 text-center text-sm">
            {isWork(item) ? "此作品暂无封面" : "暂无可用预览"}
          </p>
        )}
        <p className="text-muted-foreground text-sm">{dateText(item.trashed_at)} 删除</p>
        {item.recovery_until && (
          <p className="text-muted-foreground text-sm">可恢复至 {dateText(item.recovery_until)}</p>
        )}
      </div>
    </>
  );
}

function TrashReview({
  review,
  busy,
  error,
  close,
  confirm,
  finalFocus,
}: {
  review?: Review;
  busy: boolean;
  error: string;
  close: () => void;
  confirm: () => void;
  finalFocus: () => HTMLElement | null;
}) {
  const projects = review?.preview.projects ?? [];
  const items = review?.preview.items ?? [];
  return (
    <AlertDialog
      open={Boolean(review)}
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <AlertDialogContent
        finalFocus={finalFocus}
        className="max-h-[90dvh] max-w-[calc(100vw-2rem)] sm:data-[size=default]:max-w-lg"
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{review?.all ? "清空回收站？" : "永久删除以下条目？"}</AlertDialogTitle>
          <AlertDialogDescription>
            以下 {items.length + projects.length} 项内容删除后无法恢复。请核对名称和位置。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <ul className="divide-border max-h-[42dvh] divide-y overflow-y-auto rounded-lg border px-3 text-sm">
          {projects.map((item) => (
            <li key={itemKey(item)} className="space-y-1 py-2 wrap-anywhere">
              <p>{item.title}</p>
              <p className="text-muted-foreground text-xs">
                {info(item.kind).title} · {item.original_location}
              </p>
            </li>
          ))}
          {items.map((item) => (
            <li key={item.asset_id} className="space-y-1 py-2 wrap-anywhere">
              <p>{item.file_name || "未命名素材"}</p>
              <p className="text-muted-foreground text-xs">
                {info(item.kind).title} · {item.original_location} ·{" "}
                <StorageBytes bytes={item.byte_size} />
              </p>
            </li>
          ))}
        </ul>
        {items.length > 0 && (
          <p className="text-muted-foreground text-sm">
            预计释放{" "}
            <StorageBytes
              bytes={items.reduce((sum, item) => sum + BigInt(item.byte_size), 0n).toString()}
            />
            ，实际结果在处理完成后更新。
          </p>
        )}
        {projects.length > 0 && (
          <p className="text-muted-foreground text-sm">
            关联素材保留在空间中。可从「清理空间」查看可清理的素材。
          </p>
        )}
        {error && (
          <p role="alert" className="text-destructive text-sm">
            {error}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>取消</AlertDialogCancel>
          <Button variant="destructive" disabled={busy} onClick={confirm}>
            确认永久删除
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
