import { Fragment } from "react";
import { useReactFlow, useStore } from "@xyflow/react";

import {
  ChromeButton,
  ChromePill,
  ChromeSegment,
  ChromeSeparator,
} from "@/components/canvas/chrome/chrome";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

import { viewportDuration } from "@/components/canvas-editor/viewport";
import { useSettingsStore } from "@/store";
import { CanvasActionButton } from "./action-button";
import { createCanvasViewActions, resolveCanvasActions } from "./canvas-actions";
import type { CanvasSessionState } from "./canvas-session";

function ZoomPercentage() {
  const percentage = useStore((state) => Math.round(state.transform[2] * 100));
  return <span className="tabular-nums">{percentage}%</span>;
}

/** 左下角的背景切换、缩放、小地图和快捷键。 */
export function ViewControls({
  state,
  minimap,
  onMinimapChange,
  onOpenShortcuts,
  onLocalViewChange,
}: {
  state: CanvasSessionState;
  minimap: boolean;
  onMinimapChange: (minimap: boolean) => void;
  onOpenShortcuts?: () => void;
  onLocalViewChange?: () => void;
}) {
  const { zoomIn, zoomOut, zoomTo, fitView } = useReactFlow();
  const background = useSettingsStore((state) => state.background);
  const updateSettings = useSettingsStore((state) => state.updateSettings);
  const changeView = (change: () => Promise<boolean>) => {
    onLocalViewChange?.();
    void change();
  };
  const catalog = createCanvasViewActions({
    background,
    changeBackground: (value) => updateSettings("background", value),
    minimap,
    toggleMinimap: () => onMinimapChange(!minimap),
    openShortcuts: onOpenShortcuts,
    zoom: {
      increase: () => changeView(() => zoomIn({ duration: viewportDuration("step") })),
      decrease: () => changeView(() => zoomOut({ duration: viewportDuration("step") })),
      fit: () =>
        changeView(() =>
          fitView({ duration: viewportDuration("fit"), padding: 0.2, includeHiddenNodes: true }),
        ),
      reset: () => changeView(() => zoomTo(1, { duration: viewportDuration("reset") })),
    },
  });
  const [backgroundAction] = resolveCanvasActions(state, catalog.segments, "view");
  const [zoomMenu] = resolveCanvasActions(state, catalog.menus, "view");
  const [map, shortcuts] = resolveCanvasActions(state, catalog.buttons, "view");
  const zoomActions = resolveCanvasActions(state, catalog.zoomActions, "view");

  return (
    <>
      <ChromePill>
        {backgroundAction?.control === "background" && (
          <>
            <ChromeSegment
              id={backgroundAction.id}
              value={backgroundAction.value}
              onValueChange={backgroundAction.onChange}
              items={backgroundAction.items}
              disabled={backgroundAction.disabled}
            />
            <ChromeSeparator />
          </>
        )}
        {zoomMenu && (
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger
              disabled={zoomMenu.disabled}
              render={
                <ChromeButton aria-label={zoomMenu.label} className="min-w-18 font-mono text-xs" />
              }
            >
              {zoomMenu.icon}
              <ZoomPercentage />
            </DropdownMenuTrigger>
            <DropdownMenuContent side="top" sideOffset={12} className="w-48">
              {zoomActions.map((action) => (
                <Fragment key={action.id}>
                  {action.id === "zoom-fit" && <DropdownMenuSeparator />}
                  <DropdownMenuItem disabled={action.disabled} onClick={action.invoke}>
                    {action.label}
                    {action.shortcut && (
                      <DropdownMenuShortcut>{action.shortcut}</DropdownMenuShortcut>
                    )}
                  </DropdownMenuItem>
                </Fragment>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {map && <CanvasActionButton action={map} />}
      </ChromePill>
      {shortcuts && (
        <ChromePill>
          <CanvasActionButton action={shortcuts} />
        </ChromePill>
      )}
    </>
  );
}
