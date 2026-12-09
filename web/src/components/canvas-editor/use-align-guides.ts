import { useCallback, useEffect, useRef } from "react";
import { useReactFlow, useStoreApi, type NodeChange, type OnNodeDrag } from "@xyflow/react";

import { useAlignGuidesStore } from "@/store/align-guides";
import { useSettingsStore } from "@/store/settings";
import type { CanvasEdge, FlowNode } from "@/types";
import { adjustForAlign, startAlignSession, type AlignSession } from "@/utils/canvas/align-session";

/**
 * 拖动节点时的智能对齐与磁吸（设计稿 docs/design/画布对齐线）。协作编辑可按本机偏好关闭。
 * 拖动开始建会话（只有单个普通节点才建），拖动中 adjustChanges 改写被拖节点的位置变更，
 * 只吸附当前画面里看得见的节点，
 * 辅助线写进独立 store，只有覆盖层订阅，所以拖动时 FlowCanvas 不会因为它重渲染。
 * 三个回调的引用都是稳定的。把 adjustChanges 放在 onNodesChange 里、applyNodesChange 之前调用。
 */
export function useAlignGuides(collaborating = false) {
  const { getNodes } = useReactFlow<FlowNode, CanvasEdge>();
  const storeApi = useStoreApi();
  const sessionRef = useRef<AlignSession | null>(null);

  useEffect(() => () => useAlignGuidesStore.getState().clear(), []);

  const onNodeDragStart = useCallback<OnNodeDrag<FlowNode>>(
    (_, __, dragged) => {
      sessionRef.current =
        !collaborating || useSettingsStore.getState().collaborationAlignment
          ? startAlignSession(getNodes(), dragged)
          : null;
    },
    [collaborating, getNodes],
  );

  const onNodeDragStop = useCallback(() => {
    sessionRef.current = null;
    useAlignGuidesStore.getState().clear();
  }, []);

  const adjustChanges = useCallback(
    (changes: NodeChange<FlowNode>[]) => {
      const session = sessionRef.current;
      if (!session) return changes;
      // 当前画面在画布坐标里的范围：拖到边缘会自动平移，所以每帧取
      const { transform, width, height } = storeApi.getState();
      const [tx, ty, zoom] = transform;
      const scale = Math.max(zoom, 0.01);
      const visible = {
        x: -tx / scale,
        y: -ty / scale,
        width: width / scale,
        height: height / scale,
      };
      const out = adjustForAlign(session, changes, zoom, visible);
      if (out.guides) useAlignGuidesStore.getState().setGuides(out.guides);
      return out.changes;
    },
    [storeApi],
  );

  return { onNodeDragStart, onNodeDragStop, adjustChanges };
}
