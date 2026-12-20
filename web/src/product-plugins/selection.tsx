import { useRef, type PointerEvent } from "react";
import { ViewportPortal, useStore } from "@xyflow/react";
import { useTranslation } from "react-i18next";
import type { Crop, ImageTransform } from "./result";
import { previewLayout } from "./preview";

type Corner = "nw" | "ne" | "sw" | "se" | "move";
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function dragCrop(crop: Crop, corner: Corner, dx: number, dy: number): Crop {
  if (corner === "move")
    return {
      ...crop,
      x: clamp(crop.x + dx, 0, 1 - crop.width),
      y: clamp(crop.y + dy, 0, 1 - crop.height),
    };
  const stopX = crop.x + crop.width;
  const stopY = crop.y + crop.height;
  const min = 0.02;
  const left = corner.endsWith("w") ? clamp(crop.x + dx, 0, Math.max(0, stopX - min)) : crop.x;
  const top = corner.startsWith("n") ? clamp(crop.y + dy, 0, Math.max(0, stopY - min)) : crop.y;
  const right = corner.endsWith("e") ? clamp(stopX + dx, Math.min(1, left + min), 1) : stopX;
  const bottom = corner.startsWith("s") ? clamp(stopY + dy, Math.min(1, top + min), 1) : stopY;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

const corners = {
  nw: "top-0 left-0 -translate-x-1/2 -translate-y-1/2 cursor-nwse-resize",
  ne: "top-0 right-0 translate-x-1/2 -translate-y-1/2 cursor-nesw-resize",
  sw: "bottom-0 left-0 -translate-x-1/2 translate-y-1/2 cursor-nesw-resize",
  se: "right-0 bottom-0 translate-x-1/2 translate-y-1/2 cursor-nwse-resize",
} as const;

type SelectionProps = {
  draft: ImageTransform;
  src: string;
  onChange: (next: Crop) => void;
  onStart: () => void;
  disabled: boolean;
};

/** 将选框放在画布节点上。弹窗使用同一套选框控件。 */
export function PluginSelection({ id, ...props }: SelectionProps & { id: string }) {
  const node = useStore((state) => state.nodeLookup.get(id));
  const zoom = useStore((state) => state.transform[2]);
  const width = node?.measured.width;
  const height = node?.measured.height;
  if (!node || !width || !height) return null;
  const { x, y } = node.internals.positionAbsolute;
  return (
    <ViewportPortal>
      <div
        className="pointer-events-none absolute"
        style={{
          left: x,
          top: y,
          width,
          height,
          zIndex: previewLayout(props.draft, width, height, zoom).zIndex,
        }}
      >
        <PluginCropLayer {...props} width={width} height={height} zoom={zoom} />
      </div>
    </ViewportPortal>
  );
}

/** 选框用原图比例坐标，拖拽时只改插件草稿。 */
export function PluginCropLayer({
  draft,
  src,
  onChange,
  onStart,
  disabled,
  width,
  height,
  zoom,
}: SelectionProps & { width: number; height: number; zoom: number }) {
  const { t } = useTranslation("canvas");
  const drag = useRef<{ corner: Corner; crop: Crop; x: number; y: number } | null>(null);
  const { crop } = draft;
  const layout = previewLayout(draft, width, height, zoom);
  const bounds = {
    left: crop.x * width,
    top: crop.y * height,
    width: crop.width * width,
    height: crop.height * height,
  };
  const start = (event: PointerEvent<HTMLElement>, corner: Corner) => {
    if (disabled || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    onStart();
    drag.current = { corner, crop, x: event.clientX, y: event.clientY };
  };
  const move = (event: PointerEvent) => {
    const old = drag.current;
    if (!old) return;
    onChange(
      dragCrop(
        old.crop,
        old.corner,
        (event.clientX - old.x) / width / zoom,
        (event.clientY - old.y) / height / zoom,
      ),
    );
  };
  return (
    <div className="pointer-events-none absolute inset-0">
      <div className="absolute inset-0 overflow-hidden rounded-lg">
        <div className="absolute shadow-[0_0_0_200vmax_var(--cover-scrim)]" style={bounds} />
      </div>
      <div
        className="nodrag nopan canvas-overlay-interactive absolute touch-none"
        style={{
          ...bounds,
          pointerEvents: disabled ? "none" : "auto",
          cursor: disabled ? undefined : "move",
        }}
        onPointerDown={(event) => start(event, "move")}
        onPointerMove={move}
        onLostPointerCapture={() => {
          drag.current = null;
        }}
      >
        {draft.rotation || draft.flipX || draft.flipY ? (
          <div className="pointer-events-none absolute inset-0 overflow-hidden bg-background">
            <div
              className="absolute inset-0 overflow-hidden"
              style={{ transform: layout.transform }}
            >
              <img
                alt=""
                draggable={false}
                src={src}
                className="absolute max-w-none"
                style={{ left: -bounds.left, top: -bounds.top, width, height }}
              />
            </div>
          </div>
        ) : null}
        <div className="pointer-events-none absolute inset-0 grid grid-cols-3 grid-rows-3 ring-2 ring-foreground shadow-md">
          {Array.from({ length: 9 }, (_, index) => (
            <span key={index} className="ring-foreground/40 ring-[0.5px]" />
          ))}
        </div>
        {Object.entries(corners).map(([corner, classes]) => (
          <button
            key={corner}
            type="button"
            aria-label={t("productPlugins.resize")}
            disabled={disabled}
            style={{ width: layout.handle, height: layout.handle }}
            className={`bg-foreground ring-background absolute rounded-full ring-1 shadow-md hover:scale-110 ${classes}`}
            onPointerDown={(event) => start(event, corner as Corner)}
            onPointerMove={(event) => {
              event.stopPropagation();
              move(event);
            }}
            onKeyDown={(event) => {
              const step = {
                ArrowLeft: [-0.01, 0],
                ArrowRight: [0.01, 0],
                ArrowUp: [0, -0.01],
                ArrowDown: [0, 0.01],
              }[event.key];
              if (!step) return;
              event.preventDefault();
              event.stopPropagation();
              onStart();
              onChange(dragCrop(crop, corner as Corner, step[0], step[1]));
            }}
          />
        ))}
      </div>
    </div>
  );
}
