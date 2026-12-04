import { useState, type ReactNode } from "react";
import { Check, ChevronDown, Pencil } from "lucide-react";

import type { DramaRatio, DramaStyles } from "@/api/drama/type";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Input } from "@/components/ui/input";
import { RatioIcon } from "@/components/ratio-icon";
import { cn } from "@/lib/utils";
import {
  CUSTOM_STYLE_KEY,
  EPISODE_SECOND_OPTIONS,
  MAX_EPISODE_SECONDS,
  MIN_EPISODE_SECONDS,
  RATIOS,
} from "@/utils/drama/options";

import { DramaPoster } from "./poster";

/** 浮层里的小标题 */
export function MenuLabel({ children }: { children: ReactNode }) {
  return <div className="text-muted-foreground px-1.5 pt-1 text-xs">{children}</div>;
}

/** 浮层里的一个选项行 */
export function OptionRow({
  active,
  disabled,
  title,
  onClick,
  children,
}: {
  active?: boolean;
  disabled?: boolean;
  title?: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      title={title}
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        "hover:bg-muted focus-visible:ring-ring/50 flex min-h-8 w-full items-center gap-2 rounded-md px-2 text-left text-sm outline-none focus-visible:ring-2 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent",
        active && "bg-muted font-medium",
      )}
    >
      {children}
    </button>
  );
}

/**
 * 带浮层的选择按钮：创作卡底部的「题材 / 画风 / 比例 / 集数」和工作台顶栏共用。
 * 选完用 close 关掉浮层；set 表示已有值（高亮）。
 */
export function ChipPopover({
  icon,
  label,
  showChevron = true,
  set = true,
  variant = "chip",
  tone,
  size = "default",
  disabled,
  title,
  ariaLabel,
  width,
  contentClassName,
  onOpen,
  onClose,
  children,
}: {
  icon?: ReactNode;
  label: string;
  showChevron?: boolean;
  set?: boolean;
  /**
   * chip 带边框的胶囊；bar 工具栏里的平按钮；chrome 放在半透明胶囊（ChromePill）里的圆按钮；
   * field 半透明面板里的表单项胶囊（开拍设置、提示词设置）
   */
  variant?: "chip" | "bar" | "chrome" | "field";
  /** warn 描边警示（如还没确认原文类型） */
  tone?: "warn";
  /** lg 加高一档、字和图标放大（放在主操作按钮旁边时用） */
  size?: "default" | "lg";
  disabled?: boolean;
  title?: string;
  /** 按钮上的字说不清用途时（如只显示取值）给读屏用的名称 */
  ariaLabel?: string;
  width?: string;
  /** 弹层额外的样式，如限高滚动 */
  contentClassName?: string;
  /** 弹层打开时同步浮层内的草稿值 */
  onOpen?: () => void;
  /** 弹层收起前执行一次，用于提交浮层内的草稿值 */
  onClose?: () => void;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen && !open) onOpen?.();
    if (!nextOpen && open) onClose?.();
    setOpen(nextOpen);
  };
  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger
        disabled={disabled}
        title={title}
        aria-label={ariaLabel}
        className={cn(
          "focus-visible:ring-ring/50 inline-flex items-center gap-1.5 text-[13px] outline-none focus-visible:ring-2 disabled:cursor-not-allowed disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0",
          variant === "chip"
            ? "hover:bg-muted h-8 rounded-full border px-3"
            : variant === "chrome"
              ? "hover:bg-chrome-hover h-8 rounded-full px-3 transition-colors duration-150"
              : variant === "field"
                ? "bg-chrome-hover ring-chrome-border hover:bg-chrome-hover/70 h-9 rounded-full px-3.5 ring-1 transition-colors duration-150"
                : "hover:bg-muted h-8 rounded-lg px-2.5",
          tone === "warn" && "ring-status-warning text-status-warning",
          variant === "chip" && !set && "text-muted-foreground",
          size === "lg" && "h-9 gap-2 px-3 text-sm [&_svg]:size-5",
        )}
      >
        {icon}
        <span className={cn("truncate", variant === "field" ? "max-w-72" : "max-w-40")}>
          {label}
        </span>
        {showChevron && <ChevronDown className="opacity-50" />}
      </PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={6}
        className={cn("gap-1", width ?? "w-64", contentClassName)}
      >
        {children(() => setOpen(false))}
      </PopoverContent>
    </Popover>
  );
}

/** 题材：三列网格，可以不指定 */
export function GenreList({
  genres,
  value,
  onPick,
  onCustom,
  language = "zh",
}: {
  genres: DramaStyles["genres"];
  value: string;
  onPick: (key: string) => void;
  /** 列表里没有合适的题材：打开填写弹窗，留空等于不指定 */
  onCustom?: () => void;
  /** 成片语言：切到 English 时显示英文题材名，key 不变 */
  language?: "zh" | "en";
}) {
  const label = (genre: DramaStyles["genres"][number]) =>
    language === "en" && genre.nameEn ? genre.nameEn : genre.name;
  return (
    <>
      <div className="grid grid-cols-3 gap-0.5">
        {genres.map((genre) => (
          <OptionRow
            key={genre.key}
            active={value === genre.key || value === genre.name || value === genre.nameEn}
            onClick={() => onPick(genre.key)}
          >
            {label(genre)}
          </OptionRow>
        ))}
      </div>
      <OptionRow onClick={() => onCustom?.()}>
        <span className="text-muted-foreground">自定义…</span>
      </OptionRow>
    </>
  );
}

/** 语言的中文显示名；预检认不出时给「未识别」，不猜 */
export function languageName(lang: string): string {
  if (lang === "en") return "English";
  if (lang === "zh") return "中文";
  return "未识别";
}

/** 成片语言：中文剧 / 英文剧。逐句的外语台词由剧本里的语言标记处理，不在这里选 */
export function LanguageList({
  value,
  onPick,
}: {
  value: "zh" | "en";
  onPick: (key: "zh" | "en") => void;
}) {
  const items: { key: "zh" | "en"; name: string }[] = [
    { key: "zh", name: "中文" },
    { key: "en", name: "English" },
  ];
  return (
    <div className="grid grid-cols-2 gap-0.5">
      {items.map((item) => (
        <OptionRow key={item.key} active={value === item.key} onClick={() => onPick(item.key)}>
          {item.name}
        </OptionRow>
      ))}
    </div>
  );
}

/**
 * 画风分类页签；空 key 是「全部」。分类由后台给，未知分类只出现在「全部」里。
 * 61 条画风平铺两屏，按媒介分页之后每页只有十几条。
 */
const STYLE_GROUPS: { key: string; label: string }[] = [
  { key: "", label: "全部" },
  { key: "live", label: "真人" },
  { key: "3d", label: "3D" },
  { key: "2d", label: "2D" },
  { key: "art", label: "艺术" },
];

/** 画风：分类 + 卡片网格 + 自定义（自定义走弹窗填写） */
export function StyleGrid({
  styles,
  value,
  custom,
  onPick,
  onCustom,
  note,
  language = "zh",
}: {
  styles: DramaStyles["styles"];
  value: string;
  /** 已填的自定义描述，选中「自定义」时显示在卡片下方 */
  custom: string;
  onPick: (key: string) => void;
  /** 点「自定义」：打开填写弹窗（在浮层外，收起浮层再弹） */
  onCustom: () => void;
  note?: string;
  /** 成片语言：英文项目显示英文画风名与英文描述，key 不变 */
  language?: "zh" | "en";
}) {
  const label = (style: DramaStyles["styles"][number]) =>
    language === "en" && style.nameEn ? style.nameEn : style.name;
  const desc = (style: DramaStyles["styles"][number]) =>
    language === "en" && style.promptEn ? style.promptEn : style.prompt;
  const [group, setGroup] = useState("");
  // 只有分类数据真的存在时才显示页签：老接口不返回 category 时只剩「全部」，没有意义
  const groups = styles.some((style) => style.category)
    ? STYLE_GROUPS.filter(
        (item) => !item.key || styles.some((style) => style.category === item.key),
      )
    : [];
  const visible = group ? styles.filter((style) => style.category === group) : styles;
  return (
    <>
      {groups.length > 1 && (
        <div className="mb-1 flex flex-wrap gap-1">
          {groups.map((item) => (
            <button
              key={item.key || "all"}
              type="button"
              aria-pressed={group === item.key}
              onClick={() => setGroup(item.key)}
              className={cn(
                "focus-visible:ring-ring/50 rounded-full px-2 py-0.5 text-xs outline-none focus-visible:ring-2",
                group === item.key
                  ? "bg-muted text-foreground"
                  : "text-muted-foreground hover:bg-muted/60",
              )}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
        {visible.map((style) => (
          <button
            key={style.key}
            type="button"
            aria-pressed={value === style.key}
            title={desc(style)}
            onClick={() => onPick(style.key)}
            className={cn(
              "focus-visible:ring-ring/50 group flex flex-col gap-1 rounded-lg p-1 text-left text-xs outline-none focus-visible:ring-2",
              value === style.key ? "bg-muted" : "hover:bg-muted/60",
            )}
          >
            <DramaPoster seed={style.key} className="aspect-16/10 w-full rounded-lg">
              {/* 预览图由后台给地址：没配图的画风（后台新建但还没上传）走渐变占位 */}
              {style.previewUrl && (
                <img
                  src={style.previewUrl}
                  alt={`${style.name}风格预览`}
                  width={640}
                  height={400}
                  loading="lazy"
                  decoding="async"
                  className="absolute inset-0 size-full object-cover"
                  // 新增画风还没有预览图：加载失败就退回底下的渐变占位，不显示破图
                  onError={(event) => {
                    event.currentTarget.style.visibility = "hidden";
                  }}
                />
              )}
            </DramaPoster>
            <span className="truncate px-0.5">{label(style)}</span>
          </button>
        ))}
        <button
          type="button"
          aria-pressed={value === CUSTOM_STYLE_KEY}
          onClick={onCustom}
          className={cn(
            "focus-visible:ring-ring/50 flex flex-col gap-1 rounded-lg p-1 text-left text-xs outline-none focus-visible:ring-2",
            value === CUSTOM_STYLE_KEY ? "bg-muted" : "hover:bg-muted/60",
          )}
        >
          <span className="bg-muted text-muted-foreground grid aspect-16/10 w-full place-items-center rounded-lg">
            <Pencil className="size-4" />
          </span>
          <span className="px-0.5">自定义…</span>
        </button>
      </div>
      {value === CUSTOM_STYLE_KEY && (
        <div className="text-muted-foreground mt-1 line-clamp-2 text-xs">
          {custom || "还没有填写画风描述，点上面的「自定义…」补上"}
        </div>
      )}
      {note && <div className="text-muted-foreground px-1.5 pb-1 text-xs">{note}</div>}
    </>
  );
}

/** 比例：已有锁定集时除当前值外全部禁用 */
export function RatioList({
  value,
  onPick,
  fixed,
  hint,
}: {
  value: DramaRatio;
  onPick: (ratio: DramaRatio) => void;
  /** 比例已固定（已有资产按当前比例生成） */
  fixed?: boolean;
  hint?: string;
}) {
  return (
    <>
      <MenuLabel>成片比例{hint ? ` · ${hint}` : ""}</MenuLabel>
      {RATIOS.map((ratio) => (
        <OptionRow
          key={ratio.key}
          active={value === ratio.key}
          disabled={!!fixed && value !== ratio.key}
          title={fixed && value !== ratio.key ? "已有资产按当前比例生成" : undefined}
          onClick={() => onPick(ratio.key)}
        >
          <RatioIcon ratio={ratio.key} />
          {ratio.key}
          {value === ratio.key && <Check className="ml-auto size-4" />}
        </OptionRow>
      ))}
      {fixed && (
        <div className="text-muted-foreground px-1.5 pb-1 text-xs">已拆解资产，比例已固定</div>
      )}
    </>
  );
}

/** 单集时长：预设档位或直接输入 30–180 秒 */
export function SecondsList({
  seconds,
  onSeconds,
}: {
  seconds: number;
  onSeconds: (n: number) => void;
}) {
  const [customSeconds, setCustomSeconds] = useState(String(seconds));
  const parsedSeconds = Number(customSeconds);
  const validCustomSeconds =
    Number.isInteger(parsedSeconds) &&
    parsedSeconds >= MIN_EPISODE_SECONDS &&
    parsedSeconds <= MAX_EPISODE_SECONDS;

  return (
    <>
      <div className="grid gap-1">
        {EPISODE_SECOND_OPTIONS.map((n) => (
          <OptionRow
            key={n}
            active={seconds === n}
            onClick={() => {
              setCustomSeconds(String(n));
              onSeconds(n);
            }}
          >
            <span className="whitespace-nowrap tabular-nums">{n} 秒 / 集</span>
            {seconds === n && <Check className="ml-auto size-4" />}
          </OptionRow>
        ))}
      </div>
      <div className="border-border mt-2 grid gap-2 border-t px-2 pt-3">
        <label htmlFor="custom-episode-seconds" className="text-muted-foreground text-xs">
          自定义时长
          <span className="ml-1 tabular-nums">
            {MIN_EPISODE_SECONDS}–{MAX_EPISODE_SECONDS} 秒
          </span>
        </label>
        <div className="flex items-center gap-2">
          <Input
            id="custom-episode-seconds"
            aria-label="自定义单集时长（秒）"
            aria-invalid={customSeconds.length > 0 && !validCustomSeconds}
            type="number"
            min={MIN_EPISODE_SECONDS}
            max={MAX_EPISODE_SECONDS}
            step={1}
            value={customSeconds}
            onChange={(event) => {
              const value = event.target.value;
              setCustomSeconds(value);
              const nextSeconds = Number(value);
              if (
                Number.isInteger(nextSeconds) &&
                nextSeconds >= MIN_EPISODE_SECONDS &&
                nextSeconds <= MAX_EPISODE_SECONDS
              ) {
                onSeconds(nextSeconds);
              }
            }}
            className="bg-chrome-hover border-chrome-border h-10 w-28 shrink-0 rounded-xl px-2 text-base font-medium tabular-nums"
          />
          <span className="text-muted-foreground text-sm">秒 / 集</span>
        </div>
        {customSeconds.length > 0 && !validCustomSeconds && (
          <p className="text-destructive text-xs">请输入 30–180 的整数</p>
        )}
      </div>
    </>
  );
}
