export type Axis = "x" | "y";
/** 0 = 起点（左/上），1 = 中心，2 = 终点（右/下） */
export type AnchorIndex = 0 | 1 | 2;

export type Rect = { x: number; y: number; width: number; height: number };
export type SnapTarget = { id: string; rect: Rect };

/** 一条辅助线：axis 为 x 是竖线（x = value），y 是横线；from/to 是线沿另一轴的起止 */
export type Guide = { axis: Axis; value: number; from: number; to: number };

/** 上一帧吸住的是谁的哪个锚点：已吸住时用更大的释放距离判断，边界附近才不会来回跳 */
export type AxisLock = { targetId: string; movingAnchor: AnchorIndex; value: number };

export type AxisSnap = {
  /** 要加到原始坐标上的修正量 */
  delta: number;
  lock: AxisLock;
};

/** 进入吸附、释放吸附的距离，都是屏幕像素，用时除以缩放换成画布坐标 */
export const ENTER_PX = 4;
export const RELEASE_PX = 8;
/** 两个锚点相差不到这么多（画布坐标）就算对齐，吸附后的浮点误差在这之内 */
const ALIGNED_EPSILON = 0.5;

const ANCHORS: readonly AnchorIndex[] = [0, 1, 2];

export function anchorValue(rect: Rect, axis: Axis, anchor: AnchorIndex): number {
  const start = axis === "x" ? rect.x : rect.y;
  const size = axis === "x" ? rect.width : rect.height;
  return anchor === 0 ? start : anchor === 2 ? start + size : start + size / 2;
}

/** 两个矩形沿另一条轴的间隔：有重叠或贴着是 0 */
function crossGap(moving: Rect, target: Rect, axis: Axis): number {
  const along = axis === "x" ? "y" : "x";
  const size = axis === "x" ? "height" : "width";
  const m0 = moving[along];
  const t0 = target[along];
  return Math.max(0, t0 - (m0 + moving[size]), m0 - (t0 + target[size]));
}

/** 两个矩形有没有重叠（贴着不算） */
export function rectsIntersect(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

/**
 * 另一条轴上每隔一个单位的间隔，折合成多少个单位的对齐差：代价 = 对齐差 + 间隔 × 这个权重。
 * 两项都是画布坐标，缩放对两项一样，所以换成屏幕像素比例不变：隔 400 屏幕像素，就相当于对齐差多了 4 像素
 * （正好是整个进入距离），所以远处的节点要明显更准才争得过近处的，隔得很远时近的几乎总是优先。
 */
export const GAP_WEIGHT = 0.01;

/**
 * 在一条轴上找吸附：被拖矩形的左/中/右（上/中/下）对其他节点的左/中/右，取代价最小的一对。
 * - 可以吸的条件：对齐差严格小于 enter；目标隔多远都行（屏幕外的由调用方先排除）；
 * - 代价 = 对齐差 + 另一条轴上的间隔 × GAP_WEIGHT：近的优先，远的要明显更准才争得过；
 *   代价相同取先遇到的（目标按传入顺序，锚点按 起点、中心、终点）；
 * - 已有锁、目标还在、差不超过 release：保持，除非换一个目标明显更好（代价比现在的小 enter/2 以上），
 *   这样先蹭到的目标不会一直黏住，又不会在两个差不多的目标之间来回跳；
 * moving 必须是原始（未吸附）的位置，别在已吸附的位置上再算，否则会越吸越偏。
 */
export function findAxisSnap(
  moving: Rect,
  targets: readonly SnapTarget[],
  axis: Axis,
  enter: number,
  release: number,
  lock?: AxisLock,
): AxisSnap | null {
  const penalties = new Map<string, number>();
  for (const target of targets) {
    penalties.set(target.id, crossGap(moving, target.rect, axis) * GAP_WEIGHT);
  }

  let best: AxisSnap | null = null;
  let bestCost = Infinity;
  for (const target of targets) {
    const penalty = penalties.get(target.id)!;
    for (const movingAnchor of ANCHORS) {
      const from = anchorValue(moving, axis, movingAnchor);
      for (const targetAnchor of ANCHORS) {
        const value = anchorValue(target.rect, axis, targetAnchor);
        const delta = value - from;
        const distance = Math.abs(delta);
        if (distance >= enter) continue;
        const cost = distance + penalty;
        if (cost >= bestCost) continue;
        bestCost = cost;
        best = { delta, lock: { targetId: target.id, movingAnchor, value } };
      }
    }
  }

  const lockedPenalty = lock && penalties.get(lock.targetId);
  if (lock && lockedPenalty !== undefined) {
    const delta = lock.value - anchorValue(moving, axis, lock.movingAnchor);
    if (Math.abs(delta) <= release) {
      const better =
        best !== null &&
        best.lock.targetId !== lock.targetId &&
        bestCost + enter / 2 < Math.abs(delta) + lockedPenalty;
      return better ? best : { delta, lock };
    }
  }
  return best;
}

/**
 * 吸附之后要画的线：被拖节点和目标在这条轴上所有对齐的锚点各一条（顶/中/底同时对齐就是三条）。
 * 线只画在两个节点之间的空隙里，不贯穿节点；另一轴上有重叠就画重叠的那一段；贴着没有空隙就不画。
 * moving 要传吸附修正之后的位置。
 */
export function alignmentGuides(moving: Rect, target: Rect, axis: Axis): Guide[] {
  const along = axis === "x" ? "y" : "x";
  const size = axis === "x" ? "height" : "width";
  const m0 = moving[along];
  const m1 = m0 + moving[size];
  const t0 = target[along];
  const t1 = t0 + target[size];
  const from = m1 < t0 ? m1 : t1 < m0 ? t1 : Math.max(m0, t0);
  const to = m1 < t0 ? t0 : t1 < m0 ? m0 : Math.min(m1, t1);
  if (to <= from) return [];

  const values: number[] = [];
  for (const movingAnchor of ANCHORS) {
    const mine = anchorValue(moving, axis, movingAnchor);
    for (const targetAnchor of ANCHORS) {
      const value = anchorValue(target, axis, targetAnchor);
      if (Math.abs(value - mine) <= ALIGNED_EPSILON && !values.includes(value)) values.push(value);
    }
  }
  return values.sort((a, b) => a - b).map((value) => ({ axis, value, from, to }));
}
