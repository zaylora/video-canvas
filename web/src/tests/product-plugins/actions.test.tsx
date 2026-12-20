import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { PluginContribution } from "@/api/product-plugins/type";
import { NodeActionBar } from "@/components/canvas/node-action-bar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { NODE_TOOLBAR } from "@/constants/node-toolbar";
import { pluginToolbarActions } from "@/product-plugins/actions";

const crop: PluginContribution = {
  digest: "digest",
  revision: 1,
  manifest: {
    schemaVersion: 1,
    sdkVersion: 1,
    pluginId: "example.image-tools",
    version: "1.0.0",
    hostRange: ">=0.8.5",
    title: "图片工具箱",
    permissions: [],
    contributions: [{ actionId: "crop", label: "图片裁切", panel: "crop" }],
  },
};

test("插件动作显示在内置加工按钮后、下载按钮前，并可直接打开对应插件", () => {
  const picked: PluginContribution[] = [];
  const { actions, handlers } = pluginToolbarActions([crop], (entry) => picked.push(entry));
  const config = { ...NODE_TOOLBAR.image, actions: [...NODE_TOOLBAR.image.actions, ...actions] };
  const out = renderToStaticMarkup(
    <TooltipProvider>
      <NodeActionBar
        config={config}
        label="图"
        gate={{ visible: true, actionsDisabled: false }}
        onAction={handlers}
      />
    </TooltipProvider>,
  );
  expect(out.indexOf('aria-label="图片裁切"')).toBeGreaterThan(
    out.indexOf('aria-label="宫格切分"'),
  );
  expect(out.indexOf('aria-label="图片裁切"')).toBeLessThan(out.indexOf('aria-label="下载"'));
  expect(out).not.toContain('aria-label="插件"');
  handlers[actions[0].id]();
  expect(picked).toEqual([crop]);
});

test("按插件贡献指定的名称渲染图标，旧包使用拼图图标", () => {
  const configured = {
    ...crop,
    manifest: {
      ...crop.manifest,
      contributions: [{ ...crop.manifest.contributions[0], icon: "crop" }],
    },
  };
  const { actions } = pluginToolbarActions([configured, crop], () => {});
  const ConfiguredIcon = actions[0].icon;
  const DefaultIcon = actions[1].icon;
  expect(renderToStaticMarkup(<ConfiguredIcon />)).toContain("lucide-crop");
  expect(renderToStaticMarkup(<DefaultIcon />)).toContain("lucide-puzzle");
});
