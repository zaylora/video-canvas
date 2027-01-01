import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { ScanLine } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { useCanvasAudioAvailability, currentAudioId } from "@/hooks/use-audio-availability";
import { useMeStore } from "@/store/me";
import { getCurrentUserId } from "@/utils/storage/user-id";
import type { CanvasNodeData } from "@/types";
import { inspectAsset, mediaSource, reportRows, type InspectionSource } from "./asset";
import type { MediaInspection } from "./index";

function watchLogin(update: () => void) {
  window.addEventListener("storage", update);
  window.addEventListener("focus", update);
  return () => {
    window.removeEventListener("storage", update);
    window.removeEventListener("focus", update);
  };
}
const inactive = () => () => {};
const noUser = () => null;

type Session = InspectionSource & { id: string; owner: string; src: string };

/** 原生入口只在当前用户自己的编辑会话启用，换节点、账号、素材版本或权限后即卸载。 */
export function useMediaInspection(id: string, data: CanvasNodeData, personal: boolean) {
  const { t } = useTranslation("canvas");
  const owner = useMeStore((s) => (s.status === "ready" ? s.me?.id : undefined));
  const unavailable = useCanvasAudioAvailability();
  const activeAudio = currentAudioId(data);
  const missing = activeAudio && (activeAudio !== data.assetId || unavailable.has(activeAudio));
  const candidate = mediaSource(data, personal && !!owner && !missing);
  const signedIn = useSyncExternalStore(
    candidate ? watchLogin : inactive,
    candidate ? getCurrentUserId : noUser,
    noUser,
  );
  const source = signedIn === owner ? candidate : null;
  const [session, setSession] = useState<Session | null>(null);
  const current =
    session &&
    source &&
    session.id === id &&
    source.kind === session.kind &&
    source.assetId === session.assetId &&
    session.src === data.src &&
    owner === session.owner;
  if (session && !current) setSession(null);
  const close = useCallback(() => setSession(null), []);
  const open = () => {
    const account = getCurrentUserId();
    if (owner && account === owner && source && data.src)
      setSession({ ...source, id, owner, src: data.src });
  };
  return {
    action: source
      ? { id: "builtin/media-inspect", label: t("mediaInspection.inspect"), icon: ScanLine }
      : null,
    open,
    panel: current && session ? <InspectionPanel session={session} close={close} /> : null,
  };
}

function InspectionPanel({ session, close }: { session: Session; close: () => void }) {
  const { t } = useTranslation("canvas");
  const label = (k: string) => t("mediaInspection." + k);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<MediaInspection | null>(null);
  const [error, setError] = useState("");
  const [copyState, setCopyState] = useState("");
  useEffect(() => {
    const ctl = new AbortController();
    const check = () => {
      if (getCurrentUserId() === session.owner) return true;
      ctl.abort();
      close();
      return false;
    };
    if (!check()) return;

    void inspectAsset(session, ctl.signal).then(
      (value) => {
        if (!ctl.signal.aborted && check()) setResult(value);
      },
      (err: unknown) => {
        if (!ctl.signal.aborted && check())
          setError(
            err instanceof RangeError
              ? "size"
              : err instanceof Error && err.name === "TimeoutError"
                ? "timeout"
                : "failure",
          );
      },
    );
    return () => {
      ctl.abort();
    };
  }, [session, attempt, close]);
  const rows = result ? reportRows(result, label) : [];
  const note = result
    ? result.kind === "video"
      ? label("videoNote")
      : result.pcm
        ? label("audioNote")
        : ""
    : "";
  const copy = async () => {
    if (getCurrentUserId() !== session.owner) return close();
    try {
      await navigator.clipboard.writeText(
        [label(session.kind + "Title"), ...rows.map(([k, v]) => k + "  " + v), note]
          .filter(Boolean)
          .join("\n"),
      );
      setCopyState("copied");
    } catch {
      setCopyState("copyFailed");
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent
        className="sm:max-w-md"
        onPointerDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <DialogHeader>
          <DialogTitle>{label(session.kind + "Title")}</DialogTitle>
          <DialogDescription>{label("local")}</DialogDescription>
        </DialogHeader>
        <div className="nowheel max-h-[55dvh] overflow-auto" aria-live="polite">
          {result ? (
            <>
              <dl className="divide-y rounded-lg border px-3">
                {rows.map(([k, v]) => (
                  <div
                    key={k}
                    className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-2"
                  >
                    <dt className="text-muted-foreground">{k}</dt>
                    <dd className="whitespace-pre-line text-right font-medium tabular-nums">{v}</dd>
                  </div>
                ))}
              </dl>
              {note && <p className="mt-3 text-xs leading-relaxed text-muted-foreground">{note}</p>}
            </>
          ) : (
            <p role={error ? "alert" : "status"} className="py-3">
              {label(error || "busy")}
            </p>
          )}
          {copyState && <p className="mt-2 text-xs">{label(copyState)}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={close}>
            {label("close")}
          </Button>
          {error && (
            <Button
              onClick={() => {
                setError("");
                setAttempt((n) => n + 1);
              }}
            >
              {label("retry")}
            </Button>
          )}
          {result && <Button onClick={() => void copy()}>{label("copy")}</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
