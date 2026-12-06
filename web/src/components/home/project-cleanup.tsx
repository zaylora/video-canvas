import { useEffect, useState } from "react";
import { Link } from "react-router";

import {
  cleanupProjectImpact,
  listDeletedProjects,
  projectCleanupHref,
  storageManagementHref,
  type CleanupProject,
  type CleanupProjectKind,
} from "@/api/storage-cleanup";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { StorageBytes } from "@/components/storage-quota-values";
import { restoreProjectWithFeedback } from "@/utils/home/project-cleanup-result";

export function ProjectDeleteDialog({
  open,
  setOpen,
  kind,
  id,
  title,
  onDelete,
}: {
  open: boolean;
  setOpen: (open: boolean) => void;
  kind: CleanupProjectKind;
  id: string;
  title: string;
  onDelete: () => void;
}) {
  const [impact, setImpact] = useState<CleanupProject | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!open) return;
    let current = true;
    setImpact(null);
    setFailed(false);
    void cleanupProjectImpact(kind, id).then(
      (result) => {
        if (current) setImpact(result);
      },
      () => {
        if (current) setFailed(true);
      },
    );
    return () => {
      current = false;
    };
  }, [open, kind, id]);

  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>删除「{title}」？</AlertDialogTitle>
          <AlertDialogDescription>
            可在「我的空间 → 回收站」中恢复，保留 7 天。这期间关联素材继续占用空间。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div
          className="border-border bg-muted/40 space-y-2 rounded-lg border p-3 text-sm"
          aria-live="polite"
        >
          {impact ? (
            <>
              {Number(impact.estimated_cleanup_bytes) > 0 && (
                <p>
                  恢复期结束后，预计有 <StorageBytes bytes={impact.estimated_cleanup_bytes} />{" "}
                  的素材可清理。
                </p>
              )}
              {impact.shared_count > 0 && <p>{impact.shared_count} 项素材仍在其他位置使用。</p>}
              {impact.unknown && <p>部分素材的使用情况仍在核对。</p>}
              <Link
                className="text-primary underline underline-offset-4"
                to={projectCleanupHref(kind, id)}
              >
                查看本项目素材
              </Link>
            </>
          ) : failed ? (
            "暂时无法查看素材影响。"
          ) : (
            "正在核对素材影响…"
          )}
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            onClick={() => {
              setOpen(false);
              onDelete();
            }}
          >
            删除项目
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function RecentDeletedProjects() {
  return (
    <Link
      className={buttonVariants({ variant: "ghost", size: "sm" })}
      to={storageManagementHref({ view: "trash" })}
    >
      回收站
    </Link>
  );
}

export function DeletedProjects({ onRestore }: { onRestore: () => void }) {
  const [items, setItems] = useState<CleanupProject[]>([]);
  const [status, setStatus] = useState<"pending" | "ready" | "error">("pending");
  const [offset, setOffset] = useState(0);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    setStatus("pending");
    void listDeletedProjects(offset).then(
      (result) => {
        if (current) {
          if (result.length === 0 && offset > 0) {
            setOffset(Math.max(0, offset - 30));
            return;
          }
          setItems(result);
          setStatus("ready");
        }
      },
      () => {
        if (current) setStatus("error");
      },
    );
    return () => {
      current = false;
    };
  }, [offset, revision]);

  const restore = async (project: CleanupProject) => {
    setBusy(project.id);
    try {
      if (await restoreProjectWithFeedback(project.kind, project.id)) onRestore();
    } finally {
      setBusy(null);
      setRevision((value) => value + 1);
    }
  };

  if (status === "ready" && items.length === 0 && offset === 0) return null;

  return (
    <section aria-label="已删除的作品" className="bg-card grid gap-3 rounded-xl border p-4">
      <h2 className="font-medium">已删除的作品</h2>
      {status === "pending" && (
        <p role="status" className="text-muted-foreground text-sm">
          正在加载…
        </p>
      )}
      {status === "error" && (
        <Button variant="outline" onClick={() => setRevision((value) => value + 1)}>
          加载失败，重试
        </Button>
      )}
      {status === "ready" && items.length === 0 && (
        <p className="text-muted-foreground py-6 text-center text-sm">当前没有可恢复的项目</p>
      )}
      {status === "ready" &&
        items.map((project) => (
          <div
            key={`${project.kind}:${project.id}`}
            className="border-border flex flex-wrap items-center gap-2 rounded-lg border p-3"
          >
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{project.title}</p>
              <p className="text-muted-foreground text-xs">
                {project.kind === "canvas" ? "画布" : "短剧"} ·{" "}
                {project.recovery_until &&
                  `${new Date(project.recovery_until).toLocaleString()} 前可恢复`}
              </p>
            </div>
            <Link
              className={buttonVariants({ variant: "ghost", size: "sm" })}
              to={projectCleanupHref(project.kind, project.id)}
            >
              查看素材
            </Link>
            <Button
              size="sm"
              variant="outline"
              disabled={busy !== null}
              onClick={() => void restore(project)}
            >
              恢复
            </Button>
          </div>
        ))}
      {(offset > 0 || items.length >= 30) && (
        <div className="flex justify-end gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={offset === 0}
            onClick={() => setOffset((value) => value - 30)}
          >
            上一页
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={items.length < 30 || status !== "ready"}
            onClick={() => setOffset((value) => value + 30)}
          >
            下一页
          </Button>
        </div>
      )}
    </section>
  );
}
