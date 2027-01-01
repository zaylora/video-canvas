import { CanvasPlugins } from "@/pages/admin/ai/plugins/canvas-plugin-table";
import { ManifestDetails } from "@/pages/admin/ai/plugins/canvas-plugin-upload";
import { expect, spyOn, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Routes, Route, useLocation } from "react-router";
import { installDom, installStaticMotionDom } from "@/tests/helpers/dom";
import { findNav } from "@/pages/admin/admin-nav";
import { useAdminStore } from "@/store/admin";
import service from "@/utils/requests/service";
import i18n from "i18next";
import { I18nextProvider } from "react-i18next";
import type { PluginInstallation, PluginManifest } from "@/api/product-plugins/type";
import { PluginCenterTabs, pluginCategories } from "@/pages/admin/ai/plugins/center-tabs";
import { canvasPluginPage } from "@/pages/admin/ai/plugins/canvas-list";

const manifest: PluginManifest = {
  schemaVersion: 1,
  sdkVersion: 1,
  hostRange: "=0.8.5",
  title: "图片工具",
  pluginId: "example.image",
  version: "1.0.0",
  permissions: ["canvas.image.read"],
  contributions: [
    {
      panel: "tool",
      actionId: "rename",
      label: "改名",
      nodeTypes: ["image"],
    },
  ],
};
const author = { name: "当前版本作者", url: "https://example.org/creator/" };
const row: PluginInstallation = {
  pluginId: manifest.pluginId,
  active: manifest.version,
  enabled: true,
  revision: 1,
  versions: [
    {
      version: "2.0.0",
      digest: "other",
      manifest: {
        ...manifest,
        title: "旧版名称",
        author: { name: "其他版本作者" },
        version: "2.0.0",
        contributions: [],
      },
    },
    { version: manifest.version, digest: "current", manifest },
  ],
};
test("插件中心只有一层类型标签，原模型深链与画布地址各自选中", () => {
  expect(pluginCategories.map((c) => c.path)).toEqual(["ai/plugins", "ai/plugins/canvas"]);
  for (const [index, category] of pluginCategories.entries()) {
    const html = renderToStaticMarkup(
      <MemoryRouter initialEntries={["/admin/" + category.path + "?kind=audio&source=builtin"]}>
        <PluginCenterTabs active={category.id} />
      </MemoryRouter>,
    );
    expect(html.match(/role="tab"/g)).toHaveLength(2);
    expect(html).toContain("插件中心");
    expect(html).toContain("模型插件");
    expect(html).toContain("画布应用");
    expect(html.match(/aria-selected="true"[^>]*>([^<]*)</)?.[1]).toBe(
      index === 0 ? "模型插件" : "画布应用",
    );
  }
});
test("画布按生效版本搜索名称、ID、动作，节点与启用筛选只作用于该版本", () => {
  const select = (search: string) => canvasPluginPage([row], new URLSearchParams(search), 20);
  for (const query of [
    "q=图片",
    "q=IMAGE",
    "q=改名&node=image&status=on",
    "node=image&kind=audio&source=builtin",
  ]) {
    const page = select(query);
    expect(page.total).toBe(1);
    expect(page.items[0]?.current.digest).toBe("current");
  }
  for (const query of ["q=旧版名称", "node=video", "status=off"])
    expect(select(query).total).toBe(0);
});
test("卸载记录不占行，筛选后自动收回越界页码", () => {
  const list = canvasPluginPage(
    [
      { ...row, active: "", versions: [] },
      row,
      { ...row, pluginId: "test.second", enabled: false },
    ],
    new URLSearchParams("page=3"),
    1,
  );
  expect(list.total).toBe(2);
  expect(list.page).toBe(2);
  expect(list.items[0]?.row.pluginId).toBe("test.second");
});
test("普通管理员直达画布类别时仅提示权限，不展示清单与安装入口", () => {
  const html = renderToStaticMarkup(
    <CanvasPlugins canWrite={false} uploadOpen setUploadOpen={() => {}} />,
  );
  expect(html).toContain("仅超级管理员");
  expect(html).not.toContain('type="file"');
  expect(html).not.toContain("table");
});
test("预检与详情展示同一份节点、权限、版本和摘要", () => {
  const html = renderToStaticMarkup(<ManifestDetails manifest={manifest} digest="test-digest" />);
  for (const text of ["图片工具", "v1.0.0", "改名", "图片", "canvas.image.read", "test-digest"])
    expect(html).toContain(text);
});

test("安装页只对有效的自报作者提供外链，不改变未认证提示", () => {
  for (const [url, valid] of [
    [author.url, true],
    ["http://example.org/", false],
    ["https://user@example.org/", false],
  ] as const) {
    const html = renderToStaticMarkup(
      <ManifestDetails
        manifest={{ ...manifest, author: { ...author, url } }}
        digest="test-digest"
      />,
    );
    expect(html).toContain("发布者未认证");
    expect(html).toContain(valid ? "作者（自报）" : "未署名");
    expect(html.includes("href=")).toBe(valid);
    if (valid) {
      expect(html).toContain('target="_blank"');
      expect(html).toContain('rel="noopener noreferrer"');
    }
  }
});

test("预检与详情按语言解释已知权限，多动作共享的标识与未映射权限均只显示一次", async () => {
  const repeated = {
    ...manifest,
    permissions: ["canvas.image.read", "other.capability"] as typeof manifest.permissions,
    contributions: [
      ...manifest.contributions,
      { ...manifest.contributions[0], actionId: "rename2", label: "再次改名" },
    ],
  };
  for (const [lng, label] of [
    ["zh-CN", "读取当前图片"],
    ["en-US", "Read the current image"],
  ]) {
    const locale = i18n.cloneInstance({ lng });
    await locale.changeLanguage(lng);
    const html = renderToStaticMarkup(
      <I18nextProvider i18n={locale}>
        <ManifestDetails manifest={repeated} digest="test-digest" />
      </I18nextProvider>,
    );
    expect(html).toContain(label);
    for (const code of repeated.permissions) expect(html.split(code)).toHaveLength(2);
  }
});

test("从音频内置模型切到画布不会带入来源，切回恢复原筛选", async () => {
  const dom = await installDom();
  function Current() {
    const location = useLocation();
    return <output>{location.pathname + location.search}</output>;
  }
  const original = "/admin/ai/plugins?kind=audio&source=builtin";
  try {
    const view = await dom.mount(
      <MemoryRouter initialEntries={[original]}>
        <Routes>
          {pluginCategories.map((c) => (
            <Route
              key={c.id}
              path={"/admin/" + c.path}
              element={<PluginCenterTabs active={c.id} />}
            />
          ))}
        </Routes>
        <Current />
      </MemoryRouter>,
    );
    try {
      const route = () => view.container.querySelector("output")?.textContent;
      await dom.click(view.container.querySelector("#tab-canvas"));
      expect(route()).toBe("/admin/ai/plugins/canvas");
      await dom.click(view.container.querySelector("#tab-models"));
      expect(route()).toBe(original);
    } finally {
      await view.unmount();
    }
  } finally {
    dom.restore();
  }
});

test("画布应用属于插件中心，系统设置中的原有画布插件保持独立", async () => {
  const app = findNav("/admin/ai/plugins/canvas");
  const original = findNav("/admin/product-plugins");
  expect([app?.group.label, app?.item.label]).toEqual(["ai", "plugins"]);
  expect([original?.group.label, original?.item.label]).toEqual(["settings", "productPlugins"]);
  for (const lng of ["zh-CN", "en-US"]) {
    const t = i18n.getFixedT(lng, "admin");
    expect(t("pluginCenter.canvas")).not.toBe(t("nav.productPlugins"));
  }
  const dom = await installStaticMotionDom();
  const originalRole = useAdminStore.getState().role;
  const signed: PluginInstallation = {
    ...row,
    pluginId: "example.signed",
    versions: row.versions.map((entry) => ({
      ...entry,
      manifest: {
        ...entry.manifest,
        pluginId: "example.signed",
        ...(entry.version === row.active ? { author } : {}),
      },
    })),
  };
  const read = spyOn(service, "get").mockResolvedValue([signed, row] as never);
  useAdminStore.setState({ role: "super_admin" });
  try {
    const { default: PluginsPage } = await import("@/pages/admin/ai/plugins");
    const view = await dom.mount(
      <MemoryRouter initialEntries={["/admin/ai/plugins/canvas"]}>
        <PluginsPage category={pluginCategories[1]} />
      </MemoryRouter>,
    );
    try {
      await dom.flush();
      expect(view.container.querySelector('[aria-selected="true"]')?.textContent).toBe("画布应用");
      expect(view.container.textContent).toContain("上传安装包");
      expect(read.mock.calls.map(([path]) => path)).toEqual(["/admin/product-plugins"]);
      expect(view.container.textContent).toContain("1 个动作");
      const credits = view.container.querySelectorAll('tbody [data-slot="plugin-author"]');
      expect(credits).toHaveLength(2);
      expect(credits[0]?.textContent).toContain(author.name);
      expect(credits[1]?.textContent).toContain("未署名");
      expect(view.container.textContent).not.toContain("其他版本作者");
      expect(view.container.querySelector('tbody [data-slot="plugin-author"] a')).toBeNull();
      await dom.click(credits[0]);
      expect(
        document
          .querySelector('[role="dialog"] [data-slot="plugin-author"] a')
          ?.getAttribute("href"),
      ).toBe(author.url);
      expect(document.querySelector('[role="dialog"]')?.textContent).toContain("共 1 项权限");
      expect(document.querySelector('[role="dialog"]')?.textContent).toContain("canvas.image.read");
    } finally {
      await view.unmount();
    }
  } finally {
    read.mockRestore();
    useAdminStore.setState({ role: originalRole });
    dom.restore();
  }
});

test("早期图片清单未标注节点时，仍按画布实际支持的图片类型筛选", () => {
  const current = {
    ...manifest,
    contributions: [{ ...manifest.contributions[0]!, nodeTypes: undefined }],
  };
  const list = canvasPluginPage(
    [{ ...row, versions: [{ version: current.version, digest: "tag", manifest: current }] }],
    new URLSearchParams("node=image"),
    20,
  );
  expect(list.total).toBe(1);
});

test("安装前先核对和试加载，旧宿主不传分发方式，试加载失败或撤权后不安装", async () => {
  const dom = await installStaticMotionDom();
  const { CanvasPluginUpload } = await import("@/pages/admin/ai/plugins/canvas-plugin-upload");
  const runtime = await import("@/product-plugins/runtime");
  const previous = useAdminStore.getState().role;
  const trial = spyOn(runtime, "trialPlugin").mockResolvedValue(undefined);
  const preflight = spyOn(service, "upload");
  const write = spyOn(service, "post").mockResolvedValue({} as never);
  try {
    for (const behavior of ["legacy", "personal", "failure", "revoked"]) {
      useAdminStore.setState({ role: "super_admin" });
      trial.mockClear();
      write.mockClear();
      preflight.mockResolvedValue({
        package: {
          manifest: behavior === "legacy" ? manifest : { ...manifest, author },
          digest: "reviewed",
        },
        expectedRevision: 0,
        addedPermissions: manifest.permissions,
        uploadId: "draft",
        supportsPersonal: behavior === "personal",
      } as never);
      const mounted = await dom.mount(
        <CanvasPluginUpload open onClose={() => {}} onInstalled={() => {}} />,
      );
      try {
        const input = document.querySelector('input[type="file"]')!;
        Object.defineProperty(input, "files", { value: [new File(["fixture"], "check.zip")] });
        await dom.act(async () => {
          input.dispatchEvent(new dom.win.Event("change", { bubbles: true }));
        });
        await dom.flush();
        const credit = document.querySelector('[role="dialog"] [data-slot="plugin-author"]');
        if (behavior === "legacy") {
          expect(credit?.textContent).toContain("未署名");
          expect(credit?.querySelector("a")).toBeNull();
        } else {
          expect(credit?.textContent).toContain(author.name);
          expect(credit?.querySelector("a")?.getAttribute("href")).toBe(author.url);
        }
        expect(trial).not.toHaveBeenCalled();
        expect(write).not.toHaveBeenCalled();
        const choice = document.querySelector('[role="checkbox"]');
        if (behavior === "personal") {
          expect(choice).toBeTruthy();
          await dom.click(choice);
        } else expect(choice).toBeNull();
        if (behavior === "failure") trial.mockRejectedValueOnce(new Error("trial failed"));
        if (behavior === "revoked")
          trial.mockImplementationOnce(async () => {
            useAdminStore.setState({ role: "admin" });
          });
        await dom.click(
          Array.from(document.querySelectorAll("button")).find(
            (b) => b.textContent === "安装并启用",
          ),
        );
        expect(trial).toHaveBeenCalledTimes(1);
        if (behavior === "failure" || behavior === "revoked") expect(write).not.toHaveBeenCalled();
        else
          expect(write.mock.calls[0]).toEqual([
            "/admin/product-plugins/install",
            {
              uploadId: "draft",
              digest: "reviewed",
              expectedRevision: 0,
              acceptedPermissions: manifest.permissions,
              ...(behavior === "personal" ? { personal: true } : {}),
            },
          ]);
      } finally {
        await mounted.unmount();
      }
    }
  } finally {
    preflight.mockRestore();
    write.mockRestore();
    trial.mockRestore();
    useAdminStore.setState({ role: previous });
    dom.restore();
  }
});
