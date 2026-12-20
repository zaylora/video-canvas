import { Puzzle } from "lucide-react";

import type { PluginContribution } from "@/api/product-plugins/type";
import type { ToolbarAction } from "@/constants/node-toolbar";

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
    actions.push({ id, label: action.label, icon: Puzzle });
    handlers[id] = () => onPick(entry);
  }
  return { actions, handlers };
}
