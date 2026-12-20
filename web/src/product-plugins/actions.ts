import {
  Crop,
  FlipHorizontal,
  FlipVertical,
  Lightbulb,
  Proportions,
  Puzzle,
  RotateCcw,
  RotateCw,
  Scissors,
  type LucideIcon,
} from "lucide-react";

import type { PluginContribution } from "@/api/product-plugins/type";
import type { ToolbarAction } from "@/constants/node-toolbar";

/** 可选图标与后端安装包校验支持的名称一致。 */
const icons = new Map<string, LucideIcon>([
  ["crop", Crop],
  ["flip-horizontal", FlipHorizontal],
  ["flip-vertical", FlipVertical],
  ["lightbulb", Lightbulb],
  ["proportions", Proportions],
  ["puzzle", Puzzle],
  ["rotate-ccw", RotateCcw],
  ["rotate-cw", RotateCw],
  ["scissors", Scissors],
]);

/** 将声明的名称解析为画布自己的图标。 */
export const pluginIcon = (name?: string) => (name ? icons.get(name) : undefined);

/** 按当前安装版本标识插件，切换版本后不再打开旧动作。 */
export const pluginKey = (item: PluginContribution) =>
  `${item.manifest.pluginId}/${item.digest}/${item.revision}`;

/** 把插件贡献转换成与内置工具相同的按钮，并隔离两类动作的标识。 */
export function pluginToolbarActions(
  entries: PluginContribution[],
  onPick: (entry: PluginContribution) => void,
) {
  const actions: ToolbarAction[] = [];
  const handlers: Record<string, () => void> = {};
  for (const entry of entries) {
    const action = entry.manifest.contributions[0];
    if (!action) continue;
    const id = `plugin:${pluginKey(entry)}/${action.actionId}`;
    actions.push({ id, label: action.label, icon: pluginIcon(action.icon) ?? Puzzle });
    handlers[id] = () => onPick(entry);
  }
  return { actions, handlers };
}
