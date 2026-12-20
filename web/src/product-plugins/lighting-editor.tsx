import { useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { Check, Lightbulb, Plus, RotateCcw, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { paintLighting, type ImageLight, type LightingPanel } from "./lighting";

const DEFAULT_LIGHT: ImageLight = {
  x: 0.75,
  y: 0.23,
  intensity: 0.75,
  softness: 0.6,
  color: "#FFFFFF",
};
const percent = (value: number) => Math.round(value * 100);
const clamp = (value: number) => Math.min(1, Math.max(0, value));

/** 在预览里使用与保存相同的绘制算法，拖动时直接更新小尺寸画布。 */
function LitImage({ src, lights }: { src: string; lights: ImageLight[] }) {
  const image = useRef<HTMLImageElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [ready, setReady] = useState(false);
  useLayoutEffect(() => {
    const img = image.current;
    const target = canvas.current;
    if (!ready || !img?.naturalWidth || !target) return;
    const scale = Math.min(1, 1000 / Math.max(img.naturalWidth, img.naturalHeight));
    target.width = Math.max(1, Math.round(img.naturalWidth * scale));
    target.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = target.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(img, 0, 0, target.width, target.height);
    paintLighting(ctx, target.width, target.height, lights);
  }, [ready, lights]);
  return (
    <div className="relative flex max-h-full max-w-full items-center justify-center">
      <img
        ref={image}
        src={src}
        alt=""
        onLoad={() => setReady(true)}
        className={cn(
          "max-h-[42vh] max-w-full rounded-lg object-contain shadow-2xl max-md:max-h-[26vh]",
          ready && "invisible",
        )}
      />
      {ready && (
        <canvas ref={canvas} className="absolute inset-0 size-full rounded-lg" aria-hidden />
      )}
    </div>
  );
}

/** 灯光位置画在可拖动的场景平面上，颜色和亮度反映当前设置。 */
export function LightingStage({
  src,
  lights,
  selected,
  onSelect,
  onMove,
  disabled,
}: {
  src: string;
  lights: ImageLight[];
  selected: number;
  onSelect: (index: number) => void;
  onMove: (index: number, x: number, y: number) => void;
  disabled: boolean;
}) {
  const { t } = useTranslation("canvas");
  const stage = useRef<HTMLDivElement>(null);
  const drag = useRef<number | null>(null);
  const move = (event: PointerEvent<HTMLButtonElement>) => {
    if (drag.current === null || !stage.current || disabled) return;
    const rect = stage.current.getBoundingClientRect();
    onMove(
      drag.current,
      clamp(((event.clientX - rect.left) / rect.width - 0.08) / 0.84),
      clamp(((event.clientY - rect.top) / rect.height - 0.08) / 0.84),
    );
  };
  return (
    <div className="relative flex size-full min-h-0 flex-col overflow-hidden rounded-lg">
      <div className="absolute inset-x-0 top-1/2 bottom-0 opacity-45 [perspective:420px] pointer-events-none">
        <div className="absolute inset-0 origin-top [transform:rotateX(62deg)] bg-[linear-gradient(to_right,var(--color-border)_1px,transparent_1px),linear-gradient(to_bottom,var(--color-border)_1px,transparent_1px)] bg-[length:36px_36px]" />
      </div>
      <div
        ref={stage}
        className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden"
      >
        <div className="pointer-events-none absolute inset-[16%] flex flex-col justify-center gap-[12%] opacity-55">
          {[0, 1, 2, 3].map((index) => (
            <div key={index} className="border-border h-[15%] w-full rounded-[50%] border" />
          ))}
        </div>
        <div className="pointer-events-none absolute inset-y-[10%] left-1/2 w-px bg-border/70" />
        <LitImage src={src} lights={lights} />
        <svg
          className="pointer-events-none absolute inset-0 size-full"
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          aria-hidden
        >
          {lights.map((light, index) => (
            <g key={index}>
              {index === selected && (
                <polygon
                  points={`${8 + 84 * light.x},${8 + 84 * light.y} 44,51 56,51`}
                  fill={light.color}
                  fillOpacity={light.intensity * 0.12}
                />
              )}
              <line
                x1={8 + 84 * light.x}
                y1={8 + 84 * light.y}
                x2={50}
                y2={50}
                stroke={light.color}
                strokeOpacity={index === selected ? 0.65 : 0.2}
                strokeWidth={0.24}
                strokeDasharray="1.8 1"
              />
            </g>
          ))}
        </svg>
        {lights.map((light, index) => (
          <button
            key={index}
            type="button"
            disabled={disabled}
            aria-label={t("productPlugins.lightNumber", { count: index + 1 })}
            aria-pressed={selected === index}
            className={cn(
              "absolute grid size-10 -translate-x-1/2 -translate-y-1/2 touch-none place-items-center rounded-full border ring-2 outline-none shadow-xl",
              selected === index
                ? "border-foreground ring-foreground/40"
                : "border-border ring-transparent",
            )}
            style={{
              left: `${8 + 84 * light.x}%`,
              top: `${8 + 84 * light.y}%`,
              color: light.color,
              backgroundColor: `${light.color}25`,
            }}
            onPointerDown={(event) => {
              if (event.button !== 0 || disabled) return;
              event.stopPropagation();
              event.currentTarget.setPointerCapture(event.pointerId);
              drag.current = index;
              onSelect(index);
            }}
            onPointerMove={move}
            onLostPointerCapture={() => {
              drag.current = null;
            }}
            onClick={() => onSelect(index)}
            onKeyDown={(event) => {
              const step = {
                ArrowLeft: [-0.02, 0],
                ArrowRight: [0.02, 0],
                ArrowUp: [0, -0.02],
                ArrowDown: [0, 0.02],
              }[event.key];
              if (!step || disabled) return;
              event.preventDefault();
              event.stopPropagation();
              onSelect(index);
              onMove(index, clamp(light.x + step[0]), clamp(light.y + step[1]));
            }}
          >
            <Lightbulb className="size-5" />
          </button>
        ))}
      </div>
      <div className="text-muted-foreground bg-background/65 relative self-center rounded-full px-3 py-1.5 text-xs">
        {t("productPlugins.lightingStage")}
      </div>
    </div>
  );
}

function LightRange({
  label,
  value,
  onChange,
  disabled,
}: {
  label: string;
  value: number;
  onChange: (value: number) => void;
  disabled: boolean;
}) {
  return (
    <label className="block space-y-3">
      <span className="flex items-center justify-between text-sm">
        <span>{label}</span>
        <span className="text-muted-foreground font-mono tabular-nums">{percent(value)}</span>
      </span>
      <input
        type="range"
        min={0}
        max={100}
        value={percent(value)}
        disabled={disabled}
        onChange={(event) => onChange(Number(event.target.value) / 100)}
        className="accent-foreground h-1.5 w-full cursor-pointer disabled:cursor-default"
      />
    </label>
  );
}

/** 预设与颜色由安装包提供，灯光编辑状态由宿主统一保存。 */
export function LightingControls({
  config,
  lights,
  selected,
  onSelect,
  onChange,
  disabled,
}: {
  config: LightingPanel;
  lights: ImageLight[];
  selected: number;
  onSelect: (index: number) => void;
  onChange: (lights: ImageLight[]) => void;
  disabled: boolean;
}) {
  const { t } = useTranslation("canvas");
  const current = lights[selected];
  const edit = (patch: Partial<ImageLight>) =>
    onChange(lights.map((light, index) => (index === selected ? { ...light, ...patch } : light)));
  const apply = (next: ImageLight[]) => {
    onSelect(0);
    onChange(next.map((light) => ({ ...light })));
  };
  return (
    <div className="space-y-6 py-2">
      <div className="space-y-3">
        <h3 className="text-muted-foreground text-xs font-medium">
          {t("productPlugins.lightingPresets")}
        </h3>
        <div className="grid grid-cols-3 gap-2">
          {config.presets.map((preset) => {
            const active = JSON.stringify(preset.lights) === JSON.stringify(lights);
            return (
              <button
                key={preset.label}
                type="button"
                disabled={disabled}
                aria-pressed={active}
                onClick={() => apply(preset.lights)}
                className={cn(
                  "h-10 rounded-full border text-xs font-medium transition-colors disabled:opacity-50",
                  active
                    ? "border-foreground/50 bg-chrome-hover text-foreground"
                    : "border-chrome-border text-muted-foreground hover:bg-chrome-hover hover:text-foreground",
                )}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
      </div>
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="font-medium">{t("productPlugins.lights")}</h3>
          <Button
            variant="ghost"
            size="icon-sm"
            disabled={disabled || lights.length >= 4}
            aria-label={t("productPlugins.addLight")}
            onClick={() => {
              onSelect(lights.length);
              onChange([...lights, { ...DEFAULT_LIGHT }]);
            }}
          >
            <Plus />
          </Button>
        </div>
        <div className="flex flex-wrap gap-2">
          {lights.map((light, index) => (
            <button
              key={index}
              type="button"
              disabled={disabled}
              onClick={() => onSelect(index)}
              aria-pressed={selected === index}
              className={cn(
                "flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs",
                index === selected
                  ? "border-foreground/50 bg-chrome-hover"
                  : "border-chrome-border text-muted-foreground",
              )}
            >
              <span
                className="size-2.5 rounded-full ring-1 ring-foreground/20"
                style={{ background: light.color }}
              />
              {t("productPlugins.lightNumber", { count: index + 1 })}
            </button>
          ))}
        </div>
      </div>
      {current && (
        <div className="space-y-5 border-t border-chrome-border pt-4">
          <div className="flex items-center justify-between">
            <h3 className="font-medium">
              {t("productPlugins.lightNumber", { count: selected + 1 })}
            </h3>
            <Button
              variant="ghost"
              size="icon-sm"
              disabled={disabled || lights.length <= 1}
              aria-label={t("productPlugins.removeLight")}
              onClick={() => {
                onSelect(Math.max(0, selected - 1));
                onChange(lights.filter((_, index) => index !== selected));
              }}
            >
              <X />
            </Button>
          </div>
          <div className="space-y-2">
            <div className="text-muted-foreground text-sm">{t("productPlugins.lightType")}</div>
            <div className="grid grid-cols-2 gap-1 rounded-full bg-background/60 p-1">
              {[
                { value: 0.2, label: t("productPlugins.hardLight") },
                { value: 0.85, label: t("productPlugins.softLight") },
              ].map((option) => (
                <button
                  key={option.value}
                  type="button"
                  disabled={disabled}
                  aria-pressed={Math.abs(current.softness - option.value) < 0.3}
                  onClick={() => edit({ softness: option.value })}
                  className={cn(
                    "rounded-full py-2 text-sm transition-colors",
                    Math.abs(current.softness - option.value) < 0.3
                      ? "bg-foreground text-background"
                      : "text-muted-foreground hover:bg-chrome-hover",
                  )}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
          <LightRange
            label={t("productPlugins.lightIntensity")}
            value={current.intensity}
            disabled={disabled}
            onChange={(intensity) => edit({ intensity })}
          />
          <LightRange
            label={t("productPlugins.lightSoftness")}
            value={current.softness}
            disabled={disabled}
            onChange={(softness) => edit({ softness })}
          />
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <span>{t("productPlugins.lightColor")}</span>
              <code className="text-xs text-muted-foreground">{current.color}</code>
            </div>
            <div className="grid grid-cols-8 gap-1.5">
              {config.colors.map((color) => (
                <button
                  key={color}
                  type="button"
                  disabled={disabled}
                  aria-label={color}
                  title={color}
                  aria-pressed={current.color.toUpperCase() === color.toUpperCase()}
                  style={{ backgroundColor: color }}
                  className={cn(
                    "grid aspect-square place-items-center rounded-md border border-foreground/20",
                    current.color.toUpperCase() === color.toUpperCase() &&
                      "ring-2 ring-foreground ring-offset-2 ring-offset-background",
                  )}
                  onClick={() => edit({ color })}
                >
                  {current.color.toUpperCase() === color.toUpperCase() && (
                    <Check className="size-4 text-black drop-shadow-[0_0_1px_white]" />
                  )}
                </button>
              ))}
            </div>
          </div>
          <LightRange
            label={t("productPlugins.lightHorizontal")}
            value={current.x}
            disabled={disabled}
            onChange={(x) => edit({ x })}
          />
          <LightRange
            label={t("productPlugins.lightVertical")}
            value={current.y}
            disabled={disabled}
            onChange={(y) => edit({ y })}
          />
        </div>
      )}
      <Button
        variant="outline"
        className="w-full"
        disabled={disabled}
        onClick={() => apply(config.presets[0].lights)}
      >
        <RotateCcw />
        {t("productPlugins.resetLighting")}
      </Button>
    </div>
  );
}
