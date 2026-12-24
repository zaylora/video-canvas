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
    ] as never;
  });
  useAdminStore.setState({ role: "super_admin" });
  const mounted = await dom.mount(<ProductPluginsPage />);
  try {
    await dom.flush();
    expect(mounted.container.textContent).not.toContain("插件商城");
    expect(mounted.container.textContent).toContain("已安装");
    expect(mounted.container.textContent).toContain("example.lighting");
    expect(read.mock.calls.some(([path]) => path.endsWith("/catalog"))).toBe(false);
  } finally {
    await mounted.unmount();
    useAdminStore.setState({ role: previousRole });
    read.mockRestore();
    dom.restore();
  }
});
