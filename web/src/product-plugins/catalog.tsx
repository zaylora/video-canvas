import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { listPluginContributions } from "@/api/product-plugins";
import type { PluginContribution } from "@/api/product-plugins/type";

const channelName = "canvas-product-plugins";
// 空数组表示个人画布尚无工具，null 表示当前不是可编辑的个人画布。
const Catalog = createContext<PluginContribution[] | null>(null);

/** 通知同一浏览器中已打开的画布刷新安装状态。 */
export function publishPluginChange() {
  if (typeof BroadcastChannel !== "function") return;
  const channel = new BroadcastChannel(channelName);
  channel.postMessage("changed");
  channel.close();
}

/** 只在普通个人画布挂载。前台定时更新以感知其他管理员的变更。 */
export function ProductPluginCatalog({
  enabled,
  children,
}: {
  enabled: boolean;
  children: ReactNode;
}) {
  const [plugins, setPlugins] = useState<PluginContribution[]>([]);
  useEffect(() => {
    if (!enabled) return;
    let current = 0;
    const refresh = async () => {
      const request = ++current;
      try {
        const items = await listPluginContributions();
        if (request === current) setPlugins(items);
      } catch {
        if (request === current) setPlugins([]);
      }
    };
    void refresh();
    const channel =
      typeof BroadcastChannel === "function" ? new BroadcastChannel(channelName) : null;
    if (channel) channel.onmessage = () => void refresh();
    const foreground = () => {
      if (!document.hidden) void refresh();
    };
    window.addEventListener("focus", foreground);
    document.addEventListener("visibilitychange", foreground);
    const timer = window.setInterval(foreground, 30_000);
    return () => {
      current++;
      channel?.close();
      window.clearInterval(timer);
      window.removeEventListener("focus", foreground);
      document.removeEventListener("visibilitychange", foreground);
    };
  }, [enabled]);
  return <Catalog.Provider value={enabled ? plugins : null}>{children}</Catalog.Provider>;
}

export const useProductPluginCatalog = () => useContext(Catalog) ?? [];
export const usePersonalPluginCanvas = () => useContext(Catalog) !== null;
