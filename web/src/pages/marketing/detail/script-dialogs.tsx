import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Bot, Copy, Film, Image as ImageIcon, Loader2, Send, Video } from "lucide-react";
import { toast } from "sonner";

import { getMarketingPrompt } from "@/api/marketing";
import type { AngleOption, Project, Round, Script } from "@/api/marketing/type";
import { DialogSession } from "@/components/dialog-session";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { angleName } from "@/utils/marketing/options";
import { CAPTION_MAX, defaultCaption } from "@/utils/marketing/publish";

/** 触发浏览器下载一个地址（跨域地址会在新标签打开，由浏览器决定下载还是播放） */
export function downloadUrl(url: string, name: string) {
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.target = "_blank";
  link.rel = "noopener";
  link.click();
}

/** 成片文件名：营销片标题 + 角度 + 第几条 */
export function takeFileName(
  project: Project,
  script: Script,
  index: number,
  angles: AngleOption[],
) {
  return `${project.title}-${angleName(script.angle, angles)}-${index + 1}.mp4`;
}

/** 视频提示词预览：由代码里的格式化器按视频模型拼装，与技能无关；可复制 */
export function PromptDialog({
  script,
  videoModel,
  videoModelLabel,
  angles,
  open,
  onOpenChange,
}: {
  script: Script;
  /** 本轮视频模型 key */
  videoModel: string;
  videoModelLabel: string;
  angles: AngleOption[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation("home");
  const [state, setState] = useState<
    | { status: "loading" }
    | { status: "error" }
    | { status: "ready"; format: string; prompt: string }
  >({ status: "loading" });

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setState({ status: "loading" });
    getMarketingPrompt(script.id, videoModel)
      .then((res) => alive && setState({ status: "ready", format: res.format, prompt: res.prompt }))
      .catch(() => alive && setState({ status: "error" }));
    return () => {
      alive = false;
    };
    // 提示词随脚本内容（revision）变化而变化
  }, [open, script.id, script.revision, videoModel]);

  const copy = async () => {
    if (state.status !== "ready") return;
    try {
      await navigator.clipboard.writeText(state.prompt);
      toast.success(t("marketingPage.promptCopied"));
    } catch {
      toast.error(t("marketingPage.copyFailed"));
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t("marketingPage.videoPrompt")}</DialogTitle>
          <DialogDescription>
            {t("marketingPage.formatter", {
              angle: angleName(script.angle, angles),
              model: videoModelLabel,
              format:
                state.status === "ready" && state.format === "seedance"
                  ? t("marketingPage.seedanceFormat")
                  : state.status === "ready" && state.format === "h3"
                    ? t("marketingPage.h3Format")
                    : t("marketingPage.genericFormat"),
            })}
          </DialogDescription>
        </DialogHeader>
        <div className="bg-muted/60 max-h-[55vh] min-h-32 overflow-auto rounded-xl p-3 font-mono text-[12.5px] leading-relaxed whitespace-pre-wrap">
          {state.status === "loading" && (
            <span className="text-muted-foreground inline-flex items-center gap-2">
              <Loader2 className="size-3.5 animate-spin" />
              {t("marketingPage.promptLoading")}
            </span>
          )}
          {state.status === "error" && (
            <span className="text-destructive">{t("marketingPage.promptLoadFailed")}</span>
          )}
          {state.status === "ready" && state.prompt}
        </div>
        <DialogFooter>
          <Button
            variant="outline"
            size="sm"
            disabled={state.status !== "ready"}
            onClick={() => void copy()}
          >
            <Copy />
            {t("marketingPage.promptCopy")}
          </Button>
          <Button size="sm" onClick={() => onOpenChange(false)}>
            {t("marketingPage.okay")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** 发到画布确认：写清新画布的名字和会放进去的素材、镜头、成片数量 */
export function CanvasDialog({
  project,
  round,
  script,
  angles,
  busy,
  open,
  onOpenChange,
  onConfirm,
}: {
  project: Project;
  round: Round;
  script: Script;
  angles: AngleOption[];
  busy: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation("home");
  const materials =
    project.productAssets.length + (project.modelAsset ? 1 : 0) + (round.refVideo ? 1 : 0);
  const hasFinal = script.takes.some((take) => take.outputs.length > 0);
  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("marketingPage.sendToCanvas")}</DialogTitle>
          <DialogDescription>
            {t("marketingPage.newCanvas", {
              title: project.title,
              angle: angleName(script.angle, angles),
            })}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap gap-2 text-[13px]">
          <span className="bg-chrome-hover ring-chrome-border inline-flex h-7 items-center gap-1.5 rounded-full px-3 ring-1">
            <ImageIcon className="size-3.5" />
            {t("marketingPage.materialCount", { count: materials })}
          </span>
          <span className="bg-chrome-hover ring-chrome-border inline-flex h-7 items-center gap-1.5 rounded-full px-3 ring-1">
            <Video className="size-3.5" />
            {t("marketingPage.shotNum", { count: script.shots.length })}
          </span>
          {hasFinal && (
            <span className="bg-chrome-hover ring-chrome-border inline-flex h-7 items-center gap-1.5 rounded-full px-3 ring-1">
              <Film className="size-3.5" />
              {t("marketingPage.oneFinal")}
            </span>
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => onOpenChange(false)}>
            {t("marketingPage.cancel")}
          </Button>
          <Button size="sm" disabled={busy} onClick={onConfirm}>
            {busy && <Loader2 className="animate-spin" />}
            {t("marketingPage.createOpen")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** 发布确认：写清发到哪个平台、发哪一条成片、立即发布且标注 AI 生成；文案默认取脚本钩子，可改 */
export function PublishDialog({
  script,
  platformName,
  takeNo,
  busy,
  open,
  onOpenChange,
  onConfirm,
}: {
  script: Script;
  platformName: string;
  /** 要发布的是第几条成片（从 1 起） */
  takeNo: number;
  busy: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: (caption: string) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent className="flex max-h-[min(88svh,560px)] flex-col">
        <DialogSession open={open}>
          <PublishBody
            script={script}
            platformName={platformName}
            takeNo={takeNo}
            busy={busy}
            onCancel={() => onOpenChange(false)}
            onConfirm={onConfirm}
          />
        </DialogSession>
      </DialogContent>
    </Dialog>
  );
}

/** 发布确认的正文：每次打开重新取默认文案 */
function PublishBody({
  script,
  platformName,
  takeNo,
  busy,
  onCancel,
  onConfirm,
}: {
  script: Script;
  platformName: string;
  takeNo: number;
  busy: boolean;
  onCancel: () => void;
  onConfirm: (caption: string) => void;
}) {
  const { t } = useTranslation("home");
  const [caption, setCaption] = useState(() => defaultCaption(script));
  const empty = caption.trim() === "";
  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("marketingPage.publishTo", { platform: platformName })}</DialogTitle>
        <DialogDescription>{t("marketingPage.publishNow", { number: takeNo })}</DialogDescription>
      </DialogHeader>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
        <div className="flex flex-wrap gap-2 text-[13px]">
          <span className="bg-chrome-hover ring-chrome-border inline-flex h-7 items-center gap-1.5 rounded-full px-3 ring-1">
            <Film className="size-3.5" />
            {t("marketingPage.publishTake", { number: takeNo })}
          </span>
          <span className="bg-chrome-hover ring-chrome-border inline-flex h-7 items-center gap-1.5 rounded-full px-3 ring-1">
            <Bot className="size-3.5" />
            {t("marketingPage.publishAiLabel")}
          </span>
        </div>
        <Textarea
          aria-label={t("marketingPage.publishCaption")}
          value={caption}
          maxLength={CAPTION_MAX}
          disabled={busy}
          onChange={(event) => setCaption(event.target.value)}
          className="max-h-36 overflow-y-auto"
        />
      </div>
      <DialogFooter>
        <Button variant="ghost" size="sm" disabled={busy} onClick={onCancel}>
          {t("marketingPage.cancel")}
        </Button>
        <Button
          size="sm"
          disabled={busy || empty}
          title={empty ? t("marketingPage.publishCaptionEmpty") : undefined}
          onClick={() => onConfirm(caption.trim())}
        >
          {busy ? <Loader2 className="animate-spin" /> : <Send />}
          {t("marketingPage.publish")}
        </Button>
      </DialogFooter>
    </>
  );
}
