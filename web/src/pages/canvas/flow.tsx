import { memo, type Ref } from "react";

import { CanvasEditor } from "@/components/canvas-editor/canvas-editor";
import type { CanvasDetailDto } from "@/api/canvas/type";
import type { TakeoverState } from "@/hooks/use-canvas-lock";
import type { Recovery } from "@/utils/canvas/draft-reconcile";
import { usePersonalGraphAdapter } from "@/hooks/use-personal-graph-adapter";

import { buildAddNodeItems } from "@/components/canvas-workbench/add-node-items";
import { ProductPluginCatalog } from "@/product-plugins/catalog";
import { PersonalWorkbench } from "./personal-workbench";
import { useEditableCanvasShortcuts } from "./editable-canvas-workbench";

/**
 * 无限画布页面：用 CanvasEditor 组装顶栏、底栏、Agent 这些页面专属的外壳。
 * 编辑器本体（节点、保存、撤销、弹窗……）在 components/canvas-editor，别的页面（如短剧资产画布）也这样各自组装。
 * 必须放在 ReactFlowProvider 里。
 */
export const Flow = memo(function Flow({
  canvas,
  recovery,
  readOnly,
  takeoverState,
  onTakeover,
  saveRef,
  onConflict,
}: {
  canvas: CanvasDetailDto;
  /** 打开时本地草稿的对账结果：restored 是已用草稿恢复，conflict 是草稿基于的版本已过期 */
  recovery: Recovery | null;
  /** 同一张画布已在另一个标签页打开：这里只能看 */
  readOnly?: boolean;
  /** 「接管编辑」的进度 */
  takeoverState?: TakeoverState;
  onTakeover?: () => void;
  /** 把编辑器的「立即保存」交出去：被要求让位前要先存盘 */
  saveRef?: Ref<() => Promise<boolean>>;
  onConflict: (canvas: CanvasDetailDto) => void;
}) {
  const graphAdapter = {
    ...usePersonalGraphAdapter(canvas, readOnly ?? false),
    virtualizeLargeGraph: true,
  };
  const shortcuts = useEditableCanvasShortcuts();
  return (
    <ProductPluginCatalog enabled={!readOnly}>
      <CanvasEditor
        canvas={canvas}
        gpuOverview
        recovery={recovery}
        onConflict={onConflict}
        graphAdapter={graphAdapter}
        takeoverState={takeoverState}
        onTakeover={onTakeover}
        saveRef={saveRef}
        menuItems={buildAddNodeItems}
        onOpenShortcuts={shortcuts.openShortcuts}
        sessionHost={<PersonalWorkbench shortcuts={shortcuts} />}
      />
    </ProductPluginCatalog>
  );
});
