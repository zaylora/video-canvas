import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import { ArrowRight, Check, Loader2, RefreshCw, Workflow } from "lucide-react";

import {
  createDramaCanvasImport,
  getDramaCanvasImport,
  listDramaCanvasImports,
  previewDramaCanvasImport,
  type CreateDramaImport,
  type DramaImportContent,
  type DramaImportGrouping,
  type DramaImportJob,
  type DramaImportPreview,
  type DramaImportScope,
} from "@/api/drama/canvas-import";
import { DialogSession } from "@/components/dialog-session";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { ApiError } from "@/utils/requests/request";

import { useWorkspace } from "./context";

const ALL_CONTENT: DramaImportContent[] = ["script", "assets", "media", "timeline"];
const MAX_TITLE_LENGTH = 255;
const CONTENT_LABEL: Record<DramaImportContent, string> = {
  script: "剧本与分镜",
  assets: "角色、场景与道具",
  media: "媒体与所有候选版本",
  timeline: "已保存的剪辑时间线",
};
const GROUPING_OPTIONS: Array<{ value: DramaImportGrouping; label: string; description: string }> =
  [
    { value: "episode", label: "按集编组", description: "每集内容放入独立分组" },
    { value: "assetType", label: "按资产类型", description: "角色、场景、道具、剧本和媒体分组" },
    { value: "hybrid", label: "按集与类型混合", description: "先按集划分，再按内容类型归组" },
    { value: "workflow", label: "按创作阶段", description: "按剧本、资产、分镜、生成与剪辑归组" },
    { value: "preserve", label: "保持原空间布局", description: "尽量保留源节点相对位置" },
    { value: "none", label: "不自动编组", description: "节点直接放在普通画布上" },
  ];

export function CanvasImportDialog() {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  // 提交中不让关，免得丢掉还没确认的创建结果
  const handleOpenChange = (nextOpen: boolean) => {
    if (busy) return;
    setOpen(nextOpen);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger
        render={
          <Button
            variant="outline"
            size="icon-sm"
            aria-label="转到画布"
            title="从当前短剧创建独立画布"
          />
        }
      >
        <Workflow />
      </DialogTrigger>
      <DialogContent className="flex max-h-[min(88vh,820px)] flex-col overflow-hidden sm:max-w-2xl">
        <DialogSession open={open}>
          <ImportBody open={open} busy={busy} onBusyChange={setBusy} onClose={close} />
        </DialogSession>
      </DialogContent>
    </Dialog>
  );
}

/** 弹窗正文：每次打开重新挂载，范围、预览和缺口确认都从头开始（coding-standards 6.3） */
function ImportBody({
  open,
  busy,
  onBusyChange: setBusy,
  onClose,
}: {
  open: boolean;
  busy: boolean;
  onBusyChange: (busy: boolean) => void;
  onClose: () => void;
}) {
  const { drama, save } = useWorkspace();
  const navigate = useNavigate();
  const [scope, setScope] = useState<DramaImportScope>({
    episodes: [],
    content: ALL_CONTENT,
    grouping: "hybrid",
  });
  const [customTitle, setCustomTitle] = useState<string>();
  const title = customTitle ?? defaultImportTitle(drama.title, scope.episodes);
  const [preview, setPreview] = useState<DramaImportPreview | null>(null);
  const [job, setJob] = useState<DramaImportJob | null>(null);
  const [history, setHistory] = useState<DramaImportJob[]>([]);
  const [acceptedGaps, setAcceptedGaps] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [pendingRequest, setPendingRequest] = useState<CreateDramaImport | null>(null);
  const working = useRef(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      setLoadingHistory(true);
      try {
        const items = await listDramaCanvasImports(drama.id);
        if (cancelled) return;
        setHistory(items);
        setJob(items.find((item) => item.status === "queued") ?? null);
      } catch {
        if (!cancelled) setHistory([]);
      } finally {
        if (!cancelled) setLoadingHistory(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [drama.id]);

  useEffect(() => {
    if (!open || job?.status !== "queued") return;
    let cancelled = false;
    let timer: number;
    const check = async () => {
      const current = await getDramaCanvasImport(drama.id, job.id).catch(() => null);
      if (cancelled) return;
      if (!current || current.status === "queued") {
        timer = window.setTimeout(check, 1500);
        return;
      }
      setJob(current);
      setPreview(null);
      setHistory((items) => [current, ...items.filter((item) => item.id !== current.id)]);
      if (current.status === "succeeded" && current.canvas_id) {
        onClose();
        navigate(`/canvas/${encodeURIComponent(current.canvas_id)}`);
      }
    };
    timer = window.setTimeout(check, 300);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [drama.id, job, navigate, onClose, open]);

  const requestPreview = async () => {
    if (save !== "saved" || working.current || pendingRequest) return;
    working.current = true;
    setBusy(true);
    setAcceptedGaps(false);
    try {
      setPreview(await previewDramaCanvasImport(drama.id, scope));
    } catch (error) {
      setPreview(null);
      toast.error(error instanceof ApiError ? error.message : "预览失败，请重试");
    } finally {
      working.current = false;
      setBusy(false);
    }
  };

  const create = async () => {
    if (working.current || !preview) return;
    if (!pendingRequest && (save !== "saved" || (preview.report.gaps.length > 0 && !acceptedGaps)))
      return;
    working.current = true;
    setBusy(true);
    const request: CreateDramaImport = pendingRequest ?? {
      ...scope,
      title: title.trim(),
      preview_token: preview.preview_token,
      report_digest: acceptedGaps ? preview.report_digest : "",
      request_key: crypto.randomUUID().replaceAll("-", ""),
    };
    setPendingRequest(request);
    try {
      const accepted = await createDramaCanvasImport(drama.id, request);
      setJob(accepted);
      setHistory((items) => [accepted, ...items.filter((item) => item.id !== accepted.id)]);
      setPendingRequest(null);
      if (accepted.status === "succeeded" && accepted.canvas_id) {
        onClose();
        navigate(`/canvas/${encodeURIComponent(accepted.canvas_id)}`);
      }
    } catch (error) {
      if (error instanceof ApiError && (error.code === 67050 || error.code === 67053)) {
        setPreview(null);
        setPendingRequest(null);
        toast.error(error.message);
      } else {
        toast.error("创建请求未确认，可以用同一次请求重试");
      }
    } finally {
      working.current = false;
      setBusy(false);
    }
  };

  const toggleEpisode = (episode: number) => {
    setScope((current) => ({
      ...current,
      episodes: current.episodes.includes(episode)
        ? current.episodes.filter((item) => item !== episode)
        : [...current.episodes, episode].sort((a, b) => a - b),
    }));
    setPreview(null);
  };

  const toggleContent = (item: DramaImportContent) => {
    setScope((current) => ({
      ...current,
      content: current.content.includes(item)
        ? current.content.filter((value) => value !== item)
        : ALL_CONTENT.filter((value) => current.content.includes(value) || value === item),
    }));
    setPreview(null);
  };

  const chooseGrouping = (grouping: DramaImportGrouping) => {
    setScope((current) => ({ ...current, grouping }));
    setPreview(null);
    setAcceptedGaps(false);
  };

  const [latestFinished, ...earlier] = history.filter(
    (item) => item.status === "succeeded" && item.canvas_id,
  );
  const canSubmit =
    !busy && !loadingHistory && save === "saved" && !!title.trim() && !!scope.content.length;
  const recovering = pendingRequest !== null && !busy;

  return (
    <>
      <DialogHeader>
        <DialogTitle>从短剧创建独立画布</DialogTitle>
      </DialogHeader>
      <div className="-mx-4 grid min-h-0 flex-1 content-start gap-4 overflow-y-auto px-4">
        {job?.status === "queued" ? (
          <div
            className="flex items-start gap-3 rounded-xl border p-4"
            role="status"
            aria-live="polite"
          >
            <Loader2 className="text-muted-foreground mt-0.5 size-4 animate-spin" />
            <p className="min-w-0 font-medium">正在创建画布</p>
          </div>
        ) : (
          <>
            <label className="grid gap-1.5 text-sm font-medium" htmlFor="drama-import-title">
              画布名称
              <input
                id="drama-import-title"
                maxLength={MAX_TITLE_LENGTH}
                value={title}
                disabled={busy || recovering}
                onChange={(event) => setCustomTitle(event.target.value)}
                className="border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 h-9 w-full rounded-md border px-3 text-sm shadow-xs outline-none focus-visible:ring-3"
              />
            </label>
            <fieldset className="space-y-2" disabled={busy || recovering}>
              <legend className="text-sm font-medium">导入范围</legend>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  aria-pressed={scope.episodes.length === 0}
                  variant={scope.episodes.length === 0 ? "default" : "outline"}
                  onClick={() => {
                    setScope((value) => ({ ...value, episodes: [] }));
                    setPreview(null);
                  }}
                >
                  整部短剧 · 默认
                </Button>
                {drama.episodes.map((episode) => (
                  <Button
                    key={episode.no}
                    size="sm"
                    aria-pressed={scope.episodes.includes(episode.no)}
                    title={episode.title}
                    variant={scope.episodes.includes(episode.no) ? "default" : "outline"}
                    onClick={() => toggleEpisode(episode.no)}
                  >
                    第 {episode.no} 集
                  </Button>
                ))}
              </div>
            </fieldset>
            <fieldset className="space-y-2" disabled={busy || recovering}>
              <legend className="text-sm font-medium">画布编组方式</legend>
              <div className="grid gap-2 sm:grid-cols-2">
                {GROUPING_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    aria-pressed={scope.grouping === option.value}
                    className={`rounded-lg border p-3 text-left transition-colors ${
                      scope.grouping === option.value
                        ? "border-primary bg-primary/5"
                        : "hover:bg-muted/60"
                    }`}
                    onClick={() => chooseGrouping(option.value)}
                  >
                    <span className="block text-sm font-medium">{option.label}</span>
                    <span className="text-muted-foreground mt-1 block text-xs">
                      {option.description}
                    </span>
                  </button>
                ))}
              </div>
            </fieldset>
            <fieldset className="space-y-2" disabled={busy || recovering}>
              <legend className="text-sm font-medium">带走的内容</legend>
              {ALL_CONTENT.map((item) => (
                <div key={item} className="flex items-center gap-2">
                  <Checkbox
                    id={`import-${item}`}
                    checked={scope.content.includes(item)}
                    onCheckedChange={() => toggleContent(item)}
                  />
                  <Label htmlFor={`import-${item}`}>{CONTENT_LABEL[item]}</Label>
                </div>
              ))}
            </fieldset>
            {preview && (
              <div className="space-y-3 rounded-xl border p-4">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="font-medium">
                      {preview.report.partial ? "局部导入预览" : "完整承接预览"}
                    </p>
                    <p className="text-muted-foreground mt-1 text-xs">
                      {preview.report.groups} 组 · {preview.report.nodes} 节点 ·{" "}
                      {preview.report.relations} 条连线 · {preview.report.versions} 个候选版本
                    </p>
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={!canSubmit || recovering}
                    onClick={requestPreview}
                  >
                    <RefreshCw className="mr-1 size-3.5" />
                    刷新
                  </Button>
                </div>
                {preview.report.gaps.length > 0 && (
                  <IssueList title="需确认的素材或关系缺口" items={preview.report.gaps} />
                )}
                {preview.report.scope_omissions.length > 0 && (
                  <IssueList title="未映射关系" items={preview.report.scope_omissions} />
                )}
                {preview.report.pending.length > 0 && (
                  <IssueList title="快照时仍在运行" items={preview.report.pending} />
                )}
                {preview.report.gaps.length > 0 && (
                  <label className="flex items-center gap-2 text-sm">
                    <Checkbox
                      checked={acceptedGaps}
                      disabled={busy || recovering}
                      onCheckedChange={(checked) => setAcceptedGaps(checked === true)}
                    />
                    我已查看缺口，仍要创建并标记为有缺口
                  </label>
                )}
              </div>
            )}
            {job?.status === "failed" && (
              <p className="text-destructive text-sm" role="alert">
                创建失败。刷新预览后可重新创建。
              </p>
            )}
            {save !== "saved" && (
              <p role="status" className="text-muted-foreground text-sm">
                短剧改动保存后即可创建画布。
              </p>
            )}
            {latestFinished && (
              <Button
                variant="link"
                className="h-auto justify-start p-0"
                onClick={() => navigate(`/canvas/${encodeURIComponent(latestFinished.canvas_id!)}`)}
              >
                打开最近创建的「{latestFinished.title}」<ArrowRight className="ml-1 size-3.5" />
              </Button>
            )}
            {earlier.length > 0 && (
              <details className="text-sm">
                <summary className="cursor-pointer">更早创建的画布</summary>
                <div className="mt-2 grid gap-2">
                  {earlier.map((item) => (
                    <Button
                      key={item.id}
                      variant="ghost"
                      size="sm"
                      className="justify-start"
                      onClick={() => navigate(`/canvas/${encodeURIComponent(item.canvas_id!)}`)}
                    >
                      {item.title}
                    </Button>
                  ))}
                </div>
              </details>
            )}
          </>
        )}
      </div>
      {job?.status !== "queued" && (
        <DialogFooter className="shrink-0">
          {preview ? (
            <Button
              disabled={
                !recovering && (!canSubmit || (preview.report.gaps.length > 0 && !acceptedGaps))
              }
              onClick={create}
            >
              {busy ? (
                <Loader2 className="mr-2 size-4 animate-spin" />
              ) : (
                <Check className="mr-2 size-4" />
              )}
              {recovering ? "恢复创建结果" : "创建独立画布"}
            </Button>
          ) : (
            <Button disabled={!canSubmit} onClick={requestPreview}>
              {busy && <Loader2 className="mr-2 size-4 animate-spin" />}查看导入预览
            </Button>
          )}
        </DialogFooter>
      )}
    </>
  );
}

function defaultImportTitle(dramaTitle: string, episodes: number[]) {
  let scopeLabel = "全剧";
  if (episodes.length === 1) scopeLabel = `第 ${episodes[0]} 集`;
  else if (episodes.length > 1) scopeLabel = "选集";
  const suffix = ` · ${scopeLabel}`;
  const prefix = Array.from(dramaTitle)
    .slice(0, MAX_TITLE_LENGTH - suffix.length)
    .join("");
  return `${prefix}${suffix}`;
}

function IssueList({ title, items }: { title: string; items: string[] }) {
  return (
    <details open className="text-sm">
      <summary className="cursor-pointer font-medium">
        {title} · {items.length}
      </summary>
      <ul className="text-muted-foreground mt-2 grid list-disc gap-1 pl-5 text-xs">
        {items.map((item, index) => (
          <li key={`${index}-${item}`}>{item}</li>
        ))}
      </ul>
    </details>
  );
}
