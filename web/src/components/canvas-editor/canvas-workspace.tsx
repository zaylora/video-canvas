import { MiniMap, ReactFlow, type ReactFlowProps } from "@xyflow/react";
import { useMemo, type ComponentProps, type ReactNode } from "react";

import { CanvasBackgroundLayer } from "@/components/canvas/canvas-background";
import { ANIMATED_EDGE_OPTIONS } from "@/constants/canvas";
import {
  audioIdsOfNodes,
  CanvasAudioAvailability,
  useAudioAvailability,
} from "@/hooks/use-audio-availability";
import { cn } from "@/lib/utils";
import { useSettingsStore } from "@/store";
import type { CanvasEdge, CanvasNode, FlowNode } from "@/types";

import { CutEditorProvider } from "./cut-editor";
import { CanvasZoomRuler } from "./canvas-zoom-ruler";
import { CanvasFilingProvider } from "./canvas-filing";
import { canvasEdgeTypes, canvasNodeTypes } from "./renderers";
import { CANVAS_MIN_ZOOM } from "./viewport";
import { useCanvasWheel } from "./use-canvas-wheel";

export function CanvasWorkspace({
  containerClassName,
  tool,
  aside,
  contentNodes,
  filing,
  children,
  ...rootProps
}: ComponentProps<"div"> & {
  containerClassName?: string;
  tool?: string;
  aside?: ReactNode;
  contentNodes?: CanvasNode[];
  filing?: { nodes: FlowNode[]; locate: (id: string) => boolean };
}) {
  const audioIds = useMemo(() => audioIdsOfNodes(contentNodes ?? []), [contentNodes]);
  const unavailableAudio = useAudioAvailability(audioIds, contentNodes !== undefined);
  return (
    <CanvasAudioAvailability.Provider value={unavailableAudio}>
      <div className={cn("relative flex overflow-hidden", containerClassName ?? "h-svh w-svw")}>
        <div
          {...rootProps}
          data-tool={tool}
          data-canvas-root
          className="bg-canvas relative h-full min-w-0 flex-1 overflow-hidden"
        >
          <CutEditorProvider>
            {filing ? (
              <CanvasFilingProvider {...filing}>{children}</CanvasFilingProvider>
            ) : (
              children
            )}
          </CutEditorProvider>
        </div>
        {aside}
      </div>
    </CanvasAudioAvailability.Provider>
  );
}

export function CanvasFlowSurface({
  minimap,
  overviewActive,
  onMiniMapInteraction,
  children,
  ...props
}: ReactFlowProps<FlowNode, CanvasEdge> & {
  minimap: boolean;
  /** 显示 GPU 图层时，近景元素可以留在 DOM 中待用。 */
  overviewActive?: boolean;
  onMiniMapInteraction?: () => void;
}) {
  const background = useSettingsStore((state) => state.background);
  const wheel = useCanvasWheel(props.onMoveStart, props.onMoveEnd);
  return (
    <ReactFlow
      {...props}
      {...wheel}
      data-gpu-overview={overviewActive || undefined}
      proOptions={{ hideAttribution: true }}
      nodeTypes={canvasNodeTypes}
      edgeTypes={canvasEdgeTypes}
      defaultEdgeOptions={ANIMATED_EDGE_OPTIONS}
      minZoom={props.minZoom ?? CANVAS_MIN_ZOOM}
      panOnScroll={false}
      zoomOnScroll={false}
      zoomActivationKeyCode={null}
      preventScrolling={false}
      zoomOnDoubleClick={false}
    >
      <CanvasBackgroundLayer background={background} />
      <CanvasZoomRuler />
      {children}
      {minimap && (
        <div
          className="contents"
          onPointerDownCapture={onMiniMapInteraction}
          onWheelCapture={onMiniMapInteraction}
        >
          <MiniMap
            position="bottom-left"
            pannable
            zoomable
            className="canvas-overlay-interactive !bottom-16 !left-[76px] overflow-hidden rounded-xl shadow-lg ring-1 ring-chrome-border"
            nodeColor="var(--muted-foreground)"
            nodeBorderRadius={12}
          />
        </div>
      )}
    </ReactFlow>
  );
}
