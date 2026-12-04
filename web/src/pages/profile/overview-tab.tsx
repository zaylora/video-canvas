import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import NumberFlow from "@number-flow/react";
import { RotateCcw } from "lucide-react";

import { getMePeriodSummary, getMeStats } from "@/api/me";
import type { ActivityPeriod, ActivityPeriodDto, MeStatsDto } from "@/api/me/type";
import { Segmented } from "@/components/home/segmented";
import { ActivityHeatmap } from "@/components/profile/activity-heatmap";
import { formatActivityRange } from "@/components/profile/period-heatmap";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { DURATION, EASE_OUT_CSS, ms } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { useCreditsStore } from "@/store/credits";
import { successRate } from "@/utils/profile/profile-rules";

import { PeriodUsageBreakdown } from "./period-usage";
import { StorageUsageCard } from "./storage-usage-card";

/** 加载中旧内容变淡的过渡：只动 opacity */
const DIM_TRANSITION = { transition: `opacity ${ms(DURATION.base)} ${EASE_OUT_CSS}` };
const PERIOD_REFRESH_MS = 30_000;

const isRollingBucket = (period: ActivityPeriod, index: number) =>
  period === "24h" || (period === "30d" && index === 0);

const periodOptions = [
  { value: "today", label: "今天" },
  { value: "24h", label: "最近 24 小时" },
  { value: "week", label: "本周" },
  { value: "month", label: "本月" },
  { value: "30d", label: "近 30 天" },
  { value: "recent", label: "最近一年" },
] as const;

/**
 * 一张统计卡片
 * @param label 标题
 * @param value 主数字；null 表示没有数据，显示「—」
 * @param hint 副文案
 */
function StatCard({
  label,
  value,
  hint,
}: {
  label: string;
  value: ReactNode | null;
  hint?: ReactNode;
}) {
  return (
    <div className="bg-card ring-foreground/10 grid gap-1 rounded-xl p-4 ring-1">
      <span className="text-muted-foreground text-xs">{label}</span>
      <span className="text-2xl font-semibold tracking-tight tabular-nums">{value ?? "—"}</span>
      <span className="text-muted-foreground min-h-4 text-xs tabular-nums">{hint}</span>
    </div>
  );
}

/** 4 张统计卡片：累计生成、成功率、画布、累计消耗积分（设计 §6.3） */
function StatCards() {
  const [stats, setStats] = useState<MeStatsDto | null>(null);
  /** 重试计数：变了就重新请求 */
  const [attempt, setAttempt] = useState(0);
  /** 最近一次落定的请求：第几次、是否失败；与 attempt 不同就是在加载中 */
  const [settled, setSettled] = useState<{ attempt: number; error: boolean } | null>(null);
  const credits = useCreditsStore((s) => s.credits);
  const refreshCredits = useCreditsStore((s) => s.refresh);
  const state =
    settled?.attempt !== attempt ? "loading" : settled.error ? "error" : ("ready" as const);

  useEffect(() => {
    let stale = false;
    getMeStats()
      .then((next) => {
        if (stale) return;
        setStats(next);
        setSettled({ attempt, error: false });
      })
      .catch(() => {
        if (!stale) setSettled({ attempt, error: true });
      });
    return () => {
      stale = true;
    };
  }, [attempt]);

  useEffect(() => {
    void refreshCredits();
  }, [refreshCredits]);

  if (state === "loading" && !stats) {
    return (
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" aria-busy>
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className="bg-card ring-foreground/10 grid gap-2.5 rounded-xl p-4 ring-1">
            <Skeleton className="h-3 w-1/2" />
            <Skeleton className="h-7 w-2/3" />
            <Skeleton className="h-3 w-3/4" />
          </div>
        ))}
      </div>
    );
  }

  const failed = state === "error";
  const s = failed ? null : stats;
  const rate = s ? successRate(s) : null;
  return (
    <div className="grid gap-2">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard
          label="累计生成"
          value={s ? <NumberFlow value={s.total} /> : null}
          hint={s && `近 7 天 ${s.last7d} 次`}
        />
        <StatCard label="成功率" value={rate} hint={s && `成功 ${s.success} · 失败 ${s.failed}`} />
        <StatCard
          label="画布"
          value={s ? <NumberFlow value={s.canvasCount} /> : null}
          hint={s && "未删除的画布数"}
        />
        <StatCard
          label="累计消耗积分"
          value={s ? <NumberFlow value={s.spentCredits} /> : null}
          hint={s && credits && `当前可用 ${credits.available.toLocaleString()}`}
        />
      </div>
      {failed && (
        <div className="text-muted-foreground flex items-center gap-2 text-xs">
          统计加载失败
          <Button variant="outline" size="xs" onClick={() => setAttempt((n) => n + 1)}>
            <RotateCcw />
            重试
          </Button>
        </div>
      )}
    </div>
  );
}

/** 热力图筛选决定下方积分明细的统计范围。 */
function ActivityCard() {
  const [period, setPeriod] = useState<ActivityPeriod>("recent");
  const [selectedStart, setSelectedStart] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<{ period: ActivityPeriod; summary: ActivityPeriodDto }>();
  const [attempt, setAttempt] = useState(0);
  const usageTitle = useRef<HTMLHeadingElement>(null);
  const periodTrack = useRef<HTMLDivElement>(null);
  const summaryRequest = useRef<AbortController | null>(null);
  const requestKey = `${period}:${attempt}`;
  const [settled, setSettled] = useState<{ key: string; error: boolean }>({
    key: "",
    error: false,
  });
  const loading = settled.key !== requestKey;
  const error = !loading && settled.error;
  const summary = loaded?.summary;
  const current = loaded?.period === period ? summary : undefined;
  const index = current?.buckets.findIndex((item) => item.start === selectedStart) ?? -1;
  const selected = index < 0 ? null : index;
  const bucket = selected === null ? undefined : current?.buckets[selected];
  const rollingSelection = selected !== null && isRollingBucket(period, selected);
  const range = bucket ?? current;
  const credits = bucket?.credits ?? current?.total_credits;
  const updateSummary = useCallback((next: ActivityPeriodDto) => {
    setLoaded((previous) =>
      previous?.summary.as_of === next.as_of ? { ...previous, summary: next } : previous,
    );
  }, []);

  useEffect(() => {
    const abort = new AbortController();
    summaryRequest.current = abort;
    getMePeriodSummary(period, abort.signal)
      .then((next) => {
        if (abort.signal.aborted) return;
        setLoaded({ period, summary: next });
        setSelectedStart((start) =>
          next.buckets.some((bucket) => bucket.start === start) ? start : null,
        );
        setSettled({ key: requestKey, error: false });
      })
      .catch(() => {
        if (!abort.signal.aborted) setSettled({ key: requestKey, error: true });
      });
    return () => {
      abort.abort();
      summaryRequest.current = null;
    };
  }, [period, requestKey]);

  useEffect(() => {
    if (rollingSelection) return;
    const refreshVisible = () => {
      if (!loading && document.visibilityState === "visible") setAttempt((value) => value + 1);
    };
    const timer = setInterval(refreshVisible, PERIOD_REFRESH_MS);
    window.addEventListener("focus", refreshVisible);
    document.addEventListener("visibilitychange", refreshVisible);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", refreshVisible);
      document.removeEventListener("visibilitychange", refreshVisible);
    };
  }, [loading, rollingSelection]);

  const clearSelection = () => {
    setSelectedStart(null);
    if (rollingSelection && !loading) setAttempt((value) => value + 1);
  };

  const selectBucket = (index: number) => {
    const start = current?.buckets[index]?.start;
    if (!start) return;
    if (start === selectedStart) {
      clearSelection();
      return;
    }
    if (loading && isRollingBucket(period, index)) {
      summaryRequest.current?.abort();
      setSettled({ key: requestKey, error: false });
    }
    setSelectedStart(start);
  };

  const years = [...(summary?.years ?? [])].sort((a, b) => b - a);
  const options = [
    ...periodOptions,
    ...years.map((item) => ({ value: `${item}` as const, label: `${item} 年` })),
  ];

  useLayoutEffect(() => {
    const track = periodTrack.current;
    const selectedTab = track?.querySelector('[role="tab"][aria-selected="true"]');
    if (!track || !selectedTab) return;
    const revealSelection = () => {
      const viewport = track.getBoundingClientRect();
      const tab = selectedTab.getBoundingClientRect();
      if (tab.right > viewport.right) track.scrollLeft += tab.right - viewport.right;
      else if (tab.left < viewport.left) track.scrollLeft -= viewport.left - tab.left;
    };
    revealSelection();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(revealSelection);
    observer.observe(track);
    return () => observer.disconnect();
  }, [period, options.length]);

  return (
    <>
      <section className="bg-card ring-foreground/10 grid min-w-0 gap-3 rounded-xl p-4 ring-1">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
          <h2 className="text-sm font-semibold">生成活跃度</h2>
          <div ref={periodTrack} className="min-w-0 max-w-full overflow-x-auto sm:ml-auto">
            <Segmented<ActivityPeriod>
              variant="track"
              label="统计周期"
              className="w-max"
              value={period}
              onChange={(value) => {
                if (value !== period) {
                  setSelectedStart(null);
                  setPeriod(value);
                } else if (loading) return;
                setAttempt((existing) => existing + 1);
              }}
              options={options}
            />
          </div>
        </div>
        {error && (
          <div className="text-muted-foreground flex items-center gap-2 text-sm">
            {current ? "热力图待刷新" : "热力图加载失败"}
            <Button variant="outline" size="sm" onClick={() => setAttempt((n) => n + 1)}>
              <RotateCcw />
              重试
            </Button>
          </div>
        )}
        {loaded && (!error || current) ? (
          <div
            aria-busy={loading}
            inert={loading && !current}
            style={DIM_TRANSITION}
            className={cn("grid min-w-0 gap-3", loading && !current && "opacity-50")}
          >
            <p className="text-muted-foreground text-xs tabular-nums">
              {formatActivityRange(loaded.summary.start, loaded.summary.end)} · {loaded.summary.tz}
            </p>
            <ActivityHeatmap
              data={loaded.summary}
              period={loaded.period}
              selectedBucket={selected}
              onSelect={selectBucket}
            />
          </div>
        ) : !error ? (
          <Skeleton className="h-[136px] w-full" aria-busy />
        ) : null}
      </section>
      <section
        id="profile-period-usage"
        aria-labelledby="profile-period-usage-title"
        className="bg-card ring-foreground/10 min-w-0 overflow-hidden rounded-xl ring-1"
      >
        <div className="space-y-1 p-4">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-2">
            <h2
              ref={usageTitle}
              tabIndex={-1}
              id="profile-period-usage-title"
              className="text-sm font-semibold"
            >
              积分消耗
            </h2>
            <div className="font-mono text-xl font-semibold tabular-nums" aria-live="polite">
              {credits === undefined ? "—" : `${credits.toLocaleString("zh-CN")} 积分`}
            </div>
            {bucket && (
              <Button
                variant="outline"
                size="sm"
                className="ml-auto"
                onClick={() => {
                  clearSelection();
                  usageTitle.current?.focus({ preventScroll: true });
                }}
              >
                返回整个周期
              </Button>
            )}
          </div>
          {range && (
            <p className="text-muted-foreground text-xs tabular-nums">
              {bucket ? "已选时段" : "整个周期"} · {formatActivityRange(range.start, range.end)}
            </p>
          )}
        </div>
        {current ? (
          <PeriodUsageBreakdown
            key={`${period}:${bucket?.start ?? "all"}`}
            period={period}
            tz={current.tz}
            asOf={current.as_of}
            bucket={selected}
            onSummary={updateSummary}
          />
        ) : error ? (
          <p className="text-muted-foreground px-4 pb-4 text-sm">请重试加载热力图</p>
        ) : (
          <div className="grid gap-2 px-4 pb-4" aria-busy>
            <Skeleton className="h-5 w-full" />
            <Skeleton className="h-5 w-2/3" />
          </div>
        )}
      </section>
    </>
  );
}

/** 概览 tab：统计卡片 + 活跃热力图 */
export function OverviewTab() {
  return (
    <div className="grid min-w-0 gap-3">
      <StatCards />
      <StorageUsageCard />
      <ActivityCard />
    </div>
  );
}
