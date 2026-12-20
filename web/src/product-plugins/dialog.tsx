import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { ChromeButton } from "@/components/canvas/chrome/chrome";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { canvasDialogGuards } from "@/utils/canvas/dialog-guards";
import { cn } from "@/lib/utils";
import { PluginCropLayer } from "./selection";
import type { Crop, ImageTransform } from "./result";

/** 保持原图比例，将可编辑区域限制在预览面板内。 */
export function fitPluginPreview(
  box: { width: number; height: number },
  image: { w: number; h: number },
) {
  const scale = Math.min(box.width / image.w, box.height / image.h);
  return { width: image.w * scale, height: image.h * scale };
}

export function PluginDialogBody({
  title,
  preview,
  controls,
  footer,
  close,
  wideControls = false,
}: {
  title: string;
  preview: ReactNode;
  controls: ReactNode;
  footer: ReactNode;
  close?: ReactNode;
  wideControls?: boolean;
}) {
  return (
    <div
      className={cn(
        "grid min-h-0 flex-1 gap-3 max-md:grid-rows-[minmax(0,1fr)_minmax(0,1fr)]",
        wideControls ? "md:grid-cols-[minmax(0,1fr)_24rem]" : "md:grid-cols-[minmax(0,1fr)_20rem]",
      )}
    >
      <section className="bg-background/75 relative min-h-0 min-w-0 overflow-hidden rounded-xl p-5">
        {preview}
      </section>
      <aside className="bg-muted/40 flex min-h-0 flex-col rounded-xl">
        <div className="flex items-center justify-between gap-3 px-4 py-3">
          <h2 className="text-base font-semibold">{title}</h2>
          {close}
        </div>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-2">{controls}</div>
        <div className="border-chrome-border shrink-0 space-y-2 border-t p-4">{footer}</div>
      </aside>
    </div>
  );
}

/** 弹窗的预览和原节点共享同一份裁切草稿，包括拖动选框和撤销。 */
export function PluginDialogPreview({
  src,
  natural,
  draft,
  selection,
  busy,
  onStart,
  onChange,
}: {
  src: string;
  natural: { w: number; h: number };
  draft: ImageTransform;
  selection: boolean;
  busy: boolean;
  onStart: () => void;
  onChange: (crop: Crop) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = container.current;
    if (!element) return;
    const measure = () => setBox({ width: element.clientWidth, height: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const size = fitPluginPreview(box, natural);
  return (
    <div ref={container} className="grid size-full place-items-center">
      {size.width > 0 && size.height > 0 && (
        <div className="relative" style={size}>
          <img src={src} alt="" draggable={false} className="size-full rounded-lg object-contain" />
          {selection && (
            <PluginCropLayer
              src={src}
              draft={draft}
              disabled={busy}
              onStart={onStart}
              onChange={onChange}
              {...size}
              zoom={1}
            />
          )}
        </div>
      )}
    </div>
  );
}

export function PluginEditorDialog({
  title,
  preview,
  controls,
  footer,
  open,
  onClose,
  onClosed,
  wideControls = false,
}: {
  title: string;
  preview: ReactNode;
  controls: ReactNode;
  footer: ReactNode;
  open: boolean;
  onClose: () => void;
  onClosed: () => void;
  wideControls?: boolean;
}) {
  const { t } = useTranslation("canvas");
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
        className="h-[min(88dvh,880px)] w-[calc(100%-1.5rem)] max-w-none flex flex-col gap-0 p-3 sm:max-w-[min(96vw,1440px)]"
        {...canvasDialogGuards}
      >
        <DialogTitle className="sr-only">{title}</DialogTitle>
        <PluginDialogBody
          title={title}
          preview={preview}
          controls={controls}
          footer={footer}
          wideControls={wideControls}
          close={
            <ChromeButton
              aria-label={t("productPlugins.close")}
              title={t("productPlugins.close")}
              onClick={onClose}
            >
              <X />
            </ChromeButton>
          }
        />
      </DialogContent>
    </Dialog>
  );
}
