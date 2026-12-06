import { ArrowLeftRight, ChartNoAxesColumnIncreasing, Layers3, UserRound } from "lucide-react";
import { useReducedMotion } from "motion/react";
import { useRef, useState } from "react";

import type {
  CanvasCreditView,
  ProjectCreditKind,
  ProjectCreditScope,
  ProjectCreditUsage,
} from "@/api/project-credit-usage/type";
import { VendorAvatar } from "@/components/admin-ui/vendor-avatar";
import {
  ChromeButton,
  ChromePill,
  ChromeSeparator,
  ChromeTooltip,
} from "@/components/canvas/chrome/chrome";
import { Segmented } from "@/components/home/segmented";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

import { useProjectCreditUsage } from "./use-project-credit-usage";

const categories = [
  ["image", "图片"],
  ["video", "视频"],
  ["text", "文本"],
  ["audio", "音频"],
  ["other", "其他"],
] as const;
const categoryNames = Object.fromEntries(categories);
const number = new Intl.NumberFormat("zh-CN");

/** 消耗面板的模型分类筛选。 */
type Filter = "all" | ProjectCreditKind;

/** 积分消耗入口的对象与刷新范围。 */
type UsageProps = {
  /** 用于区分本画布和全剧。 */
  scope: ProjectCreditScope;
  /** 当前对象 ID。 */
  projectId: string;
  /** 需要接收任务变化的协作画布房间。 */
  room?: string;
  /** 已开启协作的画布里，决定可用口径及默认视图的成员身份。 */
  collaborationRole?: "owner" | "editor";
  /** 用于隔离切换账号前后的结果。 */
  accountId?: string;
};

/** 画布和短剧顶栏共用的积分消耗入口。 */
export function ProjectCreditUsagePill(props: UsageProps) {
  return (
    <CreditUsagePill
      key={JSON.stringify([props.scope, props.projectId, props.accountId, props.collaborationRole])}
      {...props}
    />
  );
}

function CreditUsagePill({ scope, projectId, room, collaborationRole }: UsageProps) {
  const [view, setView] = useState<CanvasCreditView>(
    collaborationRole === "editor" ? "personal" : "canvas",
  );
  const [filter, setFilter] = useState<Filter>("all");
  const pill = useRef<HTMLDivElement>(null);
  const switcher = useRef<HTMLButtonElement>(null);
  const reducedMotion = useReducedMotion();
  const isDrama = scope === "drama";
  const canSwitch = !isDrama && !!collaborationRole;
  const { usage, failed, denied, refresh } = useProjectCreditUsage(
    scope,
    projectId,
    room,
    canSwitch ? view : undefined,
  );
  if (denied) return null;

  const personal = canSwitch && view === "personal";
  const subject = isDrama ? "全剧" : "本画布";
  const title = canSwitch
    ? personal
      ? "我在本画布的积分消耗"
      : "画布总消耗"
    : `${subject}积分消耗`;
  const badge = usage ? number.format(usage.totalCredits) : failed ? "暂不可用" : "—";
  const stale = !!usage && failed;
  const summary = canSwitch ? title : `${subject}消耗`;
  const label = `${summary} ${badge}${usage ? " 积分" : ""}${stale ? "（待刷新）" : ""}`;
  const switchLabel = personal ? "切换到画布总消耗" : "切换到我的消耗";
  const Icon = personal ? UserRound : ChartNoAxesColumnIncreasing;

  return (
    <ChromePill ref={pill} className="shrink-0">
      <Popover
        onOpenChange={(open, details) => {
          const target =
            details.reason === "focus-out" && "relatedTarget" in details.event
              ? details.event.relatedTarget
              : details.reason === "outside-press"
                ? details.event.target
                : null;
          if (!open && target instanceof Node && switcher.current?.contains(target)) {
            details.cancel();
            return;
          }
          if (!open) return;
          setFilter("all");
          refresh();
        }}
      >
        <ChromeTooltip label={label} side="bottom">
          <PopoverTrigger
            render={
              <ChromeButton
                aria-label={label}
                className="text-foreground data-popup-open:bg-chrome-hover max-md:gap-1"
              />
            }
          >
            <Icon aria-hidden className="text-muted-foreground" />
            <span className="font-mono text-sm font-semibold tabular-nums">{badge}</span>
            {stale && <span className="text-muted-foreground text-xs">待刷新</span>}
          </PopoverTrigger>
        </ChromeTooltip>
        <PopoverContent
          anchor={canSwitch ? pill : undefined}
          align="end"
          sideOffset={10}
          collisionPadding={12}
          className={cn(
            "bg-chrome text-foreground ring-chrome-border max-h-[calc(100dvh-6rem)] w-96 max-w-[calc(100vw-24px)] gap-0 overflow-auto rounded-2xl p-0 shadow-lg ring-1 backdrop-blur-xl backdrop-saturate-150 motion-reduce:animate-none [corner-shape:squircle]",
            isDrama && "drama-theme",
          )}
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2 px-4 pt-4 pb-3">
            <PopoverTitle className="text-muted-foreground text-sm">{title}</PopoverTitle>
            {usage && (
              <span className="font-mono text-xl font-semibold tabular-nums">
                {number.format(usage.totalCredits)} 积分
              </span>
            )}
          </div>
          <CreditUsageBody
            usage={usage}
            filter={filter}
            onFilter={setFilter}
            failed={failed}
            retry={refresh}
          />
        </PopoverContent>
      </Popover>
      {canSwitch && (
        <>
          <ChromeSeparator />
          <ChromeTooltip label={switchLabel} side="bottom">
            <ChromeButton
              ref={switcher}
              aria-label={switchLabel}
              className="text-muted-foreground w-8 px-0"
              {...(reducedMotion ? { whileTap: undefined } : {})}
              onClick={() => setView(personal ? "canvas" : "personal")}
            >
              <ArrowLeftRight aria-hidden />
            </ChromeButton>
          </ChromeTooltip>
        </>
      )}
    </ChromePill>
  );
}

export function CreditUsageBody({
  usage,
  filter,
  onFilter,
  failed,
  retry,
}: {
  usage: ProjectCreditUsage | null;
  filter: Filter;
  onFilter: (filter: Filter) => void;
  failed: boolean;
  retry: () => void;
}) {
  if (!usage && !failed) {
    return (
      <div role="status" aria-label="正在加载积分消耗" className="space-y-2 px-4 pb-4">
        <Skeleton className="h-5 w-full" />
        <Skeleton className="h-5 w-2/3" />
      </div>
    );
  }
  return (
    <>
      {usage && <UsageBreakdown usage={usage} filter={filter} onFilter={onFilter} />}
      {usage?.partialHistory && (
        <p className="text-muted-foreground border-border border-t px-4 py-3 text-xs">
          已核实积分。历史归属可能不完整。
        </p>
      )}
      {failed && (
        <div
          role="status"
          className="border-border flex items-center justify-between border-t px-4 py-2"
        >
          <span className="text-muted-foreground text-xs">{usage ? "待刷新" : "暂不可用"}</span>
          <Button variant="ghost" size="sm" onClick={retry}>
            重试
          </Button>
        </div>
      )}
    </>
  );
}

function UsageBreakdown({
  usage,
  filter,
  onFilter,
}: {
  usage: ProjectCreditUsage;
  filter: Filter;
  onFilter: (filter: Filter) => void;
}) {
  if (usage.models.length === 0) {
    return (
      <p className="text-muted-foreground border-border border-t px-4 py-4 text-sm">
        {usage.partialHistory ? "暂无可核实的已结算积分" : "暂无已结算的积分消耗"}
      </p>
    );
  }
  const totals = new Map(usage.categories.map(({ kind, credits }) => [kind, credits]));
  const visibleKinds = categories.filter(
    ([kind]) => kind !== "other" || totals.has(kind) || filter === kind,
  );
  const models = usage.models.filter((row) => filter === "all" || filter === row.kind);
  return (
    <>
      <dl className="border-border grid grid-cols-2 gap-x-3 gap-y-2 border-t px-4 py-3 text-xs">
        {visibleKinds.map(([kind, title]) => (
          <div key={kind} className="flex flex-wrap items-center justify-between gap-x-1">
            <dt className="text-muted-foreground shrink-0">{title}</dt>
            <dd className="font-mono tabular-nums">{number.format(totals.get(kind) ?? 0)} 积分</dd>
          </div>
        ))}
      </dl>
      <Segmented<Filter>
        variant="chrome"
        label="按消费类型筛选模型"
        value={filter}
        onChange={onFilter}
        options={[
          { value: "all", label: "全部" },
          ...visibleKinds.map(([value, label]) => ({ value, label })),
        ]}
        className="mx-4 mb-2 max-w-[calc(100%-2rem)] self-start overflow-x-auto [&_button]:h-7! [&_button]:px-2.5"
      />
      <ul aria-label="模型积分消耗" className="max-h-[min(16rem,35vh)] overflow-y-auto px-4 pb-2">
        {models.map((row) => (
          <li
            key={`${row.kind}:${row.modelKey}`}
            className="border-border grid min-h-11 grid-cols-[1.75rem_minmax(0,1fr)_auto] items-center gap-2.5 border-t py-2"
          >
            {row.modelName ? (
              <VendorAvatar
                vendor={row.modelVendor}
                name={row.modelName}
                seed={row.modelKey}
                className="size-7 rounded-lg text-xs"
              />
            ) : (
              <span className="bg-chrome-hover text-muted-foreground grid size-7 place-items-center rounded-lg">
                <Layers3 aria-hidden className="size-4" />
              </span>
            )}
            <div className="min-w-0">
              <span className="block text-[13px] leading-[1.35] font-medium wrap-anywhere">
                {row.modelName || "模型未记录"}
              </span>
              {filter === "all" && (
                <span className="text-muted-foreground mt-0.5 block text-xs">
                  {categoryNames[row.kind]}
                </span>
              )}
            </div>
            <span className="text-credit text-right font-mono text-xs font-medium whitespace-nowrap tabular-nums">
              {number.format(row.credits)} 积分
            </span>
          </li>
        ))}
        {models.length === 0 && (
          <li className="text-muted-foreground border-border border-t py-3 text-xs">
            该类型暂无消耗
          </li>
        )}
      </ul>
    </>
  );
}
