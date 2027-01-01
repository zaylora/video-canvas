import { expect, spyOn, test } from "bun:test";

import { useAdminStore } from "@/store/admin";
import { installDom } from "@/tests/helpers/dom";
import service from "@/utils/requests/service";

test("画布插件页直接显示已安装列表，不加载商城目录", async () => {
  const dom = await installDom();
  const { default: ProductPluginsPage } = await import("@/pages/admin/product-plugins");
  const previousRole = useAdminStore.getState().role;
  const read = spyOn(service, "get").mockImplementation(async (path) => {
    if (path.endsWith("/binding")) return { bound: true, account: "admin" } as never;
    if (path.endsWith("/catalog")) return { items: [] } as never;
    return [
      { pluginId: "example.lighting", active: "1.0.0", enabled: true, versions: [] },
      {
        pluginId: "example.frames",
        active: "1.1.0",
        enabled: true,
        versions: [
          { version: "0.9.0", manifest: { title: "挑帧" } },
          { version: "1.0.0", manifest: { title: "挑帧", author: { name: "旧版作者" } } },
          {
            version: "1.1.0",
            manifest: {
              title: "挑帧",
              author: { name: "quchenchen", url: "https://github.com/quchenchen/" },
            },
          },
        ],
      },
    ] as never;
  });
  useAdminStore.setState({ role: "super_admin" });
  const mounted = await dom.mount(<ProductPluginsPage />);
  try {
    await dom.flush();
    expect(mounted.container.textContent).not.toContain("插件商城");
    expect(mounted.container.textContent).toContain("已安装");
    expect(mounted.container.textContent).toContain("example.lighting");
    const [legacy, current] = mounted.container.querySelectorAll("li");
    expect(legacy.textContent).toContain("未署名");
    expect(legacy.querySelector("a")).toBeNull();
    const author = current.querySelector('[data-slot="plugin-author"]');
    expect(author?.textContent).toContain("作者（自报）");
    expect(author?.textContent).toContain("quchenchen");
    expect(author?.querySelector("a")?.getAttribute("href")).toBe("https://github.com/quchenchen/");
    const options = current.querySelectorAll("option");
    expect(options[1].textContent).toContain("0.9.0 · 未署名");
    expect(options[2].textContent).toContain("1.0.0 · 作者（自报） 旧版作者");
    expect(options[2].value).toBe("1.0.0");
    expect(read.mock.calls.some(([path]) => path.endsWith("/catalog"))).toBe(false);
  } finally {
    await mounted.unmount();
    useAdminStore.setState({ role: previousRole });
    read.mockRestore();
    dom.restore();
  }
});
