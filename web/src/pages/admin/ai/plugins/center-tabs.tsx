import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate } from "react-router";
import { UnderlineTab, UnderlineTabs } from "@/components/admin-ui/underline-tabs";

/** 顶层按扩展类型注册。模型能力、来源和画布节点只属于各自的列表。 */
export const pluginCategories = [
  { id: "models", path: "ai/plugins", upload: "screens.uploadPlugin" },
  { id: "canvas", path: "ai/plugins/canvas", upload: "productPlugins.upload" },
] as const;
export type PluginCategory = (typeof pluginCategories)[number];
export type PluginPanelProps = {
  canWrite: boolean;
  uploadOpen: boolean;
  setUploadOpen: (open: boolean) => void;
};

export function PluginCenterTabs({ active }: { active: PluginCategory["id"] }) {
  const { t } = useTranslation("admin");
  const { search } = useLocation();
  const navigate = useNavigate();
  // 切换类别时恢复各自的筛选；历史前进、后退仍以 URL 为准。
  const queries = useRef(new Map<string, string>());
  useEffect(() => {
    queries.current.set(active, search);
  }, [active, search]);
  return (
    <UnderlineTabs aria-label={t("screens.plugins")} className="mb-4 shrink-0 overflow-x-auto px-0">
      {pluginCategories.map(({ id, path }) => (
        <UnderlineTab
          key={id}
          id={"tab-" + id}
          aria-controls={active === id ? "plugin-panel" : undefined}
          className="shrink-0"
          selected={active === id}
          onClick={() => {
            if (active !== id) navigate("/admin/" + path + (queries.current.get(id) ?? ""));
          }}
        >
          {t(`pluginCenter.${id}`)}
        </UnderlineTab>
      ))}
    </UnderlineTabs>
  );
}
