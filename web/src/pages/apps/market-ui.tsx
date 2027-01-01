import { type CSSProperties } from "react";

import { DURATION, EASE_OUT_CSS, ms } from "@/lib/motion";

/** 个人应用和实例工具在一个网格内共用卡片尺寸与状态位置。 */
export const marketCard =
  "@container/app flex min-w-0 flex-col gap-4 rounded-2xl bg-card/70 p-5 ring-1 ring-chrome-border [corner-shape:squircle] focus-within:ring-ring/50 md:p-6";
export const marketHeader = "flex flex-wrap items-center gap-3 @min-[24rem]/app:gap-4";
export const marketTitle =
  "truncate text-base font-semibold tracking-tight @min-[24rem]/app:text-[17px]";
export const marketStatus =
  "inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full bg-chrome-hover px-3 text-[13px] font-medium text-muted-foreground [&_svg]:size-3.5";

/** 弹层通过 Base UI 管理焦点、定位和退出，动画时长按项目的两档浮层区分。 */
export function panelMotion(dialog = false) {
  return {
    "--market-enter": ms(dialog ? DURATION.slow : DURATION.base),
    "--market-exit": ms(dialog ? DURATION.slowExit : DURATION.exit),
    animationTimingFunction: EASE_OUT_CSS,
  } as CSSProperties;
}

export const panelTiming =
  "duration-(--market-enter) data-closed:duration-(--market-exit) motion-reduce:animate-none";
