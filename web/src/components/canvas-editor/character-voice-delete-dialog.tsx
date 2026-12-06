import { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  AudioLines,
  Loader2,
  RotateCcw,
  Trash2,
  UserRound,
  Video,
} from "lucide-react";
import { toast } from "sonner";

import { deleteAsset, getAssetReferences, mapAssetReferences } from "@/api/asset";
import type {
  AssetReferenceDto,
  AssetReferenceListDto,
  BackendAssetReferenceListDto,
} from "@/api/asset/type";
import { DialogSession } from "@/components/dialog-session";
import { recordDeletedAudio } from "@/hooks/use-audio-availability";
import { ApiError } from "@/utils/requests/request";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

/** 音色引用类别转换成确认视图里的中文分组名。 */
function categoryOf(type: string): string {
  const normalized = type.toLowerCase().replaceAll(/[-_\s]/g, "");
  if (normalized.includes("character") || normalized.includes("role") || type.includes("角色"))
    return "角色卡";
  if (
    normalized.includes("shot") ||
    normalized.includes("segment") ||
    normalized.includes("camera") ||
    type.includes("镜头")
  )
    return "镜头位置";
  if (normalized.includes("audio") || type.includes("音频")) return "音频节点";
  return type || "其他引用";
}

/** 按引用类别分组，类别内保持后端返回顺序。 */
function groupReferences(references: AssetReferenceDto[]): Array<[string, AssetReferenceDto[]]> {
  const grouped = new Map<string, AssetReferenceDto[]>();
  for (const reference of references) {
    const category = categoryOf(reference.type);
    const rows = grouped.get(category) ?? [];
    rows.push(reference);
    grouped.set(category, rows);
  }
  const preferred = ["角色卡", "音频节点", "镜头位置"];
  return [...grouped.entries()].sort(([left], [right]) => {
    const leftIndex = preferred.indexOf(left);
    const rightIndex = preferred.indexOf(right);
    return (
      (leftIndex < 0 ? preferred.length : leftIndex) -
      (rightIndex < 0 ? preferred.length : rightIndex)
    );
  });
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/** 从删除冲突的错误响应中取出后端刚生成的引用快照。 */
function conflictSnapshotOf(error: ApiError): AssetReferenceListDto | null {
  const data = error.body?.data;
  if (!isRecord(data)) return null;
  const hasToken =
    Object.prototype.hasOwnProperty.call(data, "confirmation_token") ||
    Object.prototype.hasOwnProperty.call(data, "confirmationToken");
  const token = data.confirmation_token ?? data.confirmationToken;
  if (
    !hasToken ||
    (token !== undefined && token !== null && typeof token !== "string") ||
    (data.items !== undefined && data.items !== null && !Array.isArray(data.items))
  )
    return null;
  try {
    return mapAssetReferences(data as BackendAssetReferenceListDto);
  } catch {
    return null;
  }
}

/** 音色永久删除前查询影响范围并要求明确确认。 */
export function AssetDeleteDialog({
  open,
  assetId,
  voiceName,
  onClose,
  onDeleted,
}: {
  /** 弹窗是否打开。 */
  open: boolean;
  /** 待删除音色的素材 ID。 */
  assetId: string;
  /** 音色展示名。 */
  voiceName: string;
  /** 关闭确认弹窗。 */
  onClose: () => void;
  /** 删除成功后通知调用方刷新引用状态。 */
  onDeleted?: (assetId: string, referenceCount: number) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="bg-chrome ring-chrome-border flex max-h-[min(88svh,680px)] flex-col gap-0 overflow-hidden rounded-2xl p-0 shadow-2xl backdrop-blur-2xl backdrop-saturate-150 [corner-shape:squircle] sm:max-w-[38rem]">
        <DialogSession open={open}>
          <VoiceDeleteSession
            open={open}
            assetId={assetId}
            voiceName={voiceName}
            onClose={onClose}
            onDeleted={onDeleted}
          />
        </DialogSession>
      </DialogContent>
    </Dialog>
  );
}

function VoiceDeleteSession({
  open,
  assetId,
  voiceName,
  onClose,
  onDeleted,
}: {
  open: boolean;
  assetId: string;
  voiceName: string;
  onClose: () => void;
  onDeleted?: (assetId: string, referenceCount: number) => void;
}) {
  const [references, setReferences] = useState<AssetReferenceDto[]>([]);
  const [confirmationToken, setConfirmationToken] = useState("");
  const [phase, setPhase] = useState<
    "loading" | "ready" | "load-error" | "refreshing" | "refresh-error" | "confirming" | "deleting"
  >("loading");
  const [attempt, setAttempt] = useState(0);
  const groups = useMemo(() => groupReferences(references), [references]);

  useEffect(() => {
    if (!open || !assetId) return;
    let alive = true;
    setPhase("loading");
    getAssetReferences(assetId)
      .then(({ items, confirmationToken: nextToken }) => {
        if (!alive) return;
        setReferences(items);
        setConfirmationToken(nextToken);
        setPhase("ready");
      })
      .catch(() => {
        if (alive) setPhase("load-error");
      });
    return () => {
      alive = false;
    };
  }, [assetId, attempt, open]);

  const refreshAfterConflict = async (error?: ApiError) => {
    if (error) {
      const snapshot = conflictSnapshotOf(error);
      if (snapshot) {
        setReferences(snapshot.items);
        setConfirmationToken(snapshot.confirmationToken);
        setPhase("confirming");
        return;
      }
    }
    setPhase("refreshing");
    try {
      const snapshot = await getAssetReferences(assetId);
      setReferences(snapshot.items);
      setConfirmationToken(snapshot.confirmationToken);
      setPhase("confirming");
    } catch {
      setPhase("refresh-error");
    }
  };

  const remove = async () => {
    const requiresConfirmation = phase === "confirming";
    if (phase !== "ready" && !requiresConfirmation) return;
    setPhase("deleting");
    try {
      await deleteAsset(assetId, {
        confirmationToken,
        ...(requiresConfirmation ? {} : { silent: true }),
      });
      const referenceCount = references.length;
      recordDeletedAudio(assetId);
      onDeleted?.(assetId, referenceCount);
      toast.success("已提交删除，可在「我的空间 → 回收站」查看释放记录");
      onClose();
    } catch (error) {
      if (error instanceof ApiError && String(error.code) === "40016") {
        await refreshAfterConflict(error);
        return;
      }
      setPhase(requiresConfirmation ? "confirming" : "ready");
      if (!requiresConfirmation) {
        toast.error(error instanceof Error ? error.message : "删除音色失败");
      }
    }
  };

  return (
    <>
      <DialogHeader className="border-chrome-border shrink-0 border-b px-5 py-4 pr-12 text-left">
        <DialogTitle className="text-[15px]">删除「{voiceName}」？</DialogTitle>
        <DialogDescription className="sr-only">
          确认删除音色并查看受影响的引用位置
        </DialogDescription>
      </DialogHeader>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        {phase === "confirming" && (
          <p className="bg-status-warning/10 text-status-warning mb-4 rounded-xl px-3.5 py-3 text-xs leading-5">
            该音色仍被引用。可以查看使用位置，处理引用后再提交删除。
          </p>
        )}
        {phase === "loading" || phase === "refreshing" ? (
          <div className="text-muted-foreground flex min-h-24 items-center justify-center gap-2 text-sm">
            <Loader2 className="size-4 animate-spin" />
            {phase === "refreshing" ? "正在刷新引用" : "正在查询引用"}
          </div>
        ) : phase === "load-error" || phase === "refresh-error" ? (
          <div className="flex min-h-24 flex-col items-center justify-center gap-3 text-center">
            <p className="text-muted-foreground text-sm">
              {phase === "refresh-error" ? "引用刷新失败" : "引用查询失败"}
            </p>
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                phase === "refresh-error"
                  ? void refreshAfterConflict()
                  : setAttempt((value) => value + 1)
              }
            >
              <RotateCcw />
              重试
            </Button>
          </div>
        ) : references.length === 0 ? (
          <div className="bg-chrome-hover ring-chrome-border flex min-h-20 items-center gap-3 rounded-2xl p-4 ring-1 [corner-shape:squircle]">
            <span className="text-status-success grid size-9 shrink-0 place-items-center rounded-full bg-status-success/10">
              <AudioLines className="size-4" />
            </span>
            <div>
              <p className="text-sm font-medium">未发现引用</p>
              <p className="text-muted-foreground mt-0.5 text-xs">
                没有角色卡、音频节点或镜头使用这段音色
              </p>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            {groups.map(([category, rows]) => {
              const Icon =
                category === "角色卡"
                  ? UserRound
                  : category === "音频节点"
                    ? AudioLines
                    : category === "镜头位置"
                      ? Video
                      : AlertCircle;
              return (
                <section key={category} className="flex flex-col gap-1.5">
                  <h3 className="text-muted-foreground flex items-center gap-2 px-1 text-xs font-medium">
                    <Icon className="size-3.5" />
                    {category}
                    <span className="tabular-nums">{rows.length}</span>
                  </h3>
                  <ul className="flex flex-col gap-1">
                    {rows.map((reference, index) => (
                      <li
                        key={`${reference.nodeId ?? reference.title}-${index}`}
                        className="bg-chrome-hover ring-chrome-border flex min-h-14 flex-col justify-center rounded-xl px-3.5 py-2 ring-1 [corner-shape:squircle]"
                      >
                        <span className="truncate text-sm font-medium">{reference.title}</span>
                        <span className="text-muted-foreground mt-0.5 break-words text-xs">
                          {reference.location}
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
              );
            })}
            <p className="text-status-warning flex items-start gap-2 rounded-xl bg-status-warning/10 px-3.5 py-3 text-xs leading-5">
              <AlertCircle className="mt-0.5 size-4 shrink-0" />
              删除后引用位置会保留，该音色将无法用于后续生成。
            </p>
          </div>
        )}
      </div>
      <DialogFooter className="border-chrome-border shrink-0 border-t bg-transparent px-5 py-3">
        <Button variant="ghost" disabled={phase === "deleting"} onClick={onClose}>
          取消
        </Button>
        <Button
          variant="destructive"
          disabled={phase !== "ready" && phase !== "confirming"}
          onClick={() => void remove()}
        >
          {phase === "deleting" ? <Loader2 className="animate-spin" /> : <Trash2 />}
          {phase === "deleting"
            ? "正在删除音色…"
            : phase === "confirming"
              ? "确认删除并使引用失效"
              : "确认删除"}
        </Button>
      </DialogFooter>
    </>
  );
}

/** 已知引用类别的图标映射供详情组件复用。 */
export function voiceReferenceIcon(type: string) {
  const category = categoryOf(type);
  if (category === "角色卡") return UserRound;
  if (category === "音频节点") return AudioLines;
  if (category === "镜头位置") return Video;
  return AlertCircle;
}

/** 按类别显示名，供纯逻辑测试复用。 */
export { categoryOf, groupReferences };

/** 声音删除 API 的已规范化引用类型。 */
export type { AssetReferenceDto };
