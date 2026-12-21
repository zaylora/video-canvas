import { useLayoutEffect, useRef, useState } from "react";
import { LoaderCircle, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { PluginBundle } from "@/api/product-plugins/type";
import { ChromeButton } from "@/components/canvas/chrome/chrome";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { canvasDialogGuards } from "@/utils/canvas/dialog-guards";
import { mountCustomPlugin } from "./custom-runtime";

/** 宿主只提供弹窗外壳和隔离运行位置，窗口内部由插件自己绘制。 */
export function CustomPluginDialog({
  bundle,
  open,
  loadSource,
  context,
  onVideo,
  onCommit,
  onClose,
  onClosed,
}: {
  bundle: PluginBundle;
  open: boolean;
  loadSource: (signal: AbortSignal) => Promise<Blob>;
  context?: object;
  onVideo?: (method: string, input: unknown, progress: (ratio: number) => void) => Promise<unknown>;
  onCommit: (result: unknown) => Promise<void>;
  onClose: () => void;
  onClosed: () => void;
}) {
  const { t, i18n } = useTranslation("canvas");
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const callbacks = useRef({ loadSource, onCommit, onClose, context, onVideo });
  useLayoutEffect(() => {
    callbacks.current = { loadSource, onCommit, onClose, context, onVideo };
  }, [loadSource, onCommit, onClose, context, onVideo]);
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");
  const locale = i18n.language;
  useLayoutEffect(() => {
    const element = container;
    if (!element || !open) return;
    const controller = new AbortController();
    let runtime: ReturnType<typeof mountCustomPlugin> | undefined;
    void (async () => {
      try {
        const source = await callbacks.current.loadSource(controller.signal);
        controller.signal.throwIfAborted();
        runtime = mountCustomPlugin(element, bundle, {
          source,
          context: callbacks.current.context,
          onVideo: callbacks.current.onVideo,
          locale,
          theme: document.documentElement.classList.contains("dark") ? "dark" : "light",
          onCommit: (result) => callbacks.current.onCommit(result),
          onClose: () => callbacks.current.onClose(),
          onError: () => setStatus("failed"),
        });
        await runtime.ready;
        if (!controller.signal.aborted) setStatus("ready");
      } catch {
        if (!controller.signal.aborted) setStatus("failed");
      }
    })();
    return () => {
      controller.abort();
      runtime?.close();
    };
  }, [bundle, container, locale, open]);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      onOpenChangeComplete={(next) => {
        if (!next) onClosed();
      }}
    >
      <DialogContent
        variant="chrome"
        showCloseButton={false}
        {...canvasDialogGuards}
        className="h-[min(90dvh,920px)] w-[calc(100%-1.5rem)] max-w-none flex flex-col gap-0 overflow-hidden p-0 sm:max-w-[min(96vw,1480px)]"
      >
        <div className="border-chrome-border flex shrink-0 items-center justify-between border-b px-4 py-2">
          <DialogTitle>
            {bundle.manifest.contributions[0]?.label ?? bundle.manifest.title}
          </DialogTitle>
          <ChromeButton aria-label={t("productPlugins.close")} onClick={onClose}>
            <X />
          </ChromeButton>
        </div>
        <div className="relative min-h-0 flex-1">
          <div ref={setContainer} className="absolute inset-0" />
          {status !== "ready" && (
            <div
              role="status"
              className="bg-background absolute inset-0 grid place-content-center gap-2 text-center"
            >
              {status === "loading" && <LoaderCircle className="mx-auto size-5 animate-spin" />}
              <span>
                {t(status === "loading" ? "productPlugins.loading" : "productPlugins.failed")}
              </span>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
