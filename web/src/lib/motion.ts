import type { Transition } from "motion/react";

/**
 * 画布动效的统一参数（设计稿 docs/design/画布UI设计 第 7 节）：
 * 三档时长 + 一条弹簧，动效只做 transform 与 opacity，退出比进入快。
 */
export const EASE_OUT = [0.2, 0, 0, 1] as const;

export const DURATION = {
  /** hover、按下反馈 */
  fast: 0.12,
  /** 菜单、浮条、面板出现 */
  base: 0.18,
  /** 菜单、浮条等 base 动效的退出：约为进入的 70% */
  exit: 0.126,
  /** 抽屉、对话框 */
  slow: 0.24,
  /** 抽屉、对话框的退出：约为 slow 的 70% */
  slowExit: 0.168,
  /** 登录页背景作品之间的交叉溶解：是内容转场不是交互反馈，不受 250ms 上限约束 */
  dissolve: 1,
} as const;

/** CSS transition / animation 要的毫秒字符串，如 ms(DURATION.base) = "180ms" */
export const ms = (seconds: number) => `${Math.round(seconds * 1000)}ms`;

/** EASE_OUT 的 CSS 写法，给 Tailwind 的 ease-(--motion-ease) 用 */
export const EASE_OUT_CSS = `cubic-bezier(${EASE_OUT.join(", ")})`;

/** layoutId 滑块、面板变宽、进度条 */
export const SPRING: Transition = { type: "spring", stiffness: 500, damping: 38, mass: 0.8 };

/** 流光文字扫过一遍的周期（秒）：生成中的状态指示，循环播放 */
export const SHIMMER = 1.6;

/** 按钮按下的回弹 */
export const TAP = { scale: 0.96 } as const;

/** 整张卡片被按下的回弹：卡片面积大，用按钮的 0.96 会晃眼，压得更浅 */
export const TAP_CARD = { scale: 0.985 } as const;

/** 列表卡片依次入场的间隔（秒），超过 STAGGER_MAX 张后不再往后错开，免得长列表等太久 */
export const STAGGER = 0.03;
export const STAGGER_MAX = 6;

/** 节点内容加载占位要等这么久才出现：缓存命中等很快返回的场景不该闪一块灰 */
export const SKELETON_DELAY = 0.15;

/** React Flow 主动定位时长（毫秒）。连续缩放的单步比跨画布定位更短。 */
export const VIEWPORT_DURATION_MS = {
  /** 放大或缩小一步。 */
  step: 160,
  /** 恢复原始比例。 */
  reset: 200,
  /** 适应整个画布。 */
  fit: 220,
} as const;
