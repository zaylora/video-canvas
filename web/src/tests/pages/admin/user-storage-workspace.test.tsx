import { expect, spyOn, test } from "bun:test";

import { installDom, restoreDomAfterPendingEvents } from "@/tests/helpers/dom";

test("行尾打开指定账号，清理任务保留来路，返回列表还原位置和焦点", async () => {
  const dom = await installDom();
  const { createMemoryRouter, RouterProvider } = await import("react-router");
  const { default: UsersPage } = await import("@/pages/admin/users");
  const { default: service } = await import("@/utils/requests/service");
  const accounts = [
    { id: 42, username: "林间工作室" },
    { id: 43, username: "山野工作室" },
  ].map((account) => ({
    ...account,
    role: "user",
    status: "active",
    email: `${account.id}@example.test`,
    created_at: "2026-12-04T00:00:00Z",
  }));
  const request = spyOn(service, "get").mockImplementation(async (path) => {
    if (path === "/admin/users") return { list: accounts, total: 42 } as never;
    if (path === "/admin/users/42" || path === "/admin/users/43") {
      return accounts.find(({ id }) => path.endsWith(`/${id}`)) as never;
    }
    if (path.endsWith("/storage")) throw new Error("配额暂不可用");
    if (path.endsWith("/items")) {
      return [{ asset_id: "501", state: "deleted", byte_size: "20", kind: "video" }] as never;
    }
    if (path.endsWith("/stats")) {
      return {
        pending_bytes: "0",
        released_bytes: "20",
        pending_count: 0,
        failed_count: 0,
      } as never;
    }
    return [] as never;
  });
  const listState = { storagePosition: { view: "items", cursors: [null, "900"] } };
  const router = createMemoryRouter(
    [
      { path: "/admin/users", element: <UsersPage /> },
      { path: "/admin/settings/storage", element: <p>原删除任务</p> },
    ],
    {
      initialEntries: [{ pathname: "/admin/users", search: "?q=工作室&page=2", state: listState }],
    },
  );
  const view = await dom.mount(<RouterProvider router={router} />);
  const button = (label: string) =>
    [...view.container.querySelectorAll("button")].find(
      (element) => element.textContent?.trim() === label,
    );
  const heading = () => view.container.querySelector("#account-storage-heading");
  try {
    const trigger = view.container.querySelector<HTMLButtonElement>(
      'button[data-user-storage="42"]',
    );
    const body = view.container.querySelector<HTMLElement>('[data-slot="data-panel-body"]')!;
    expect(view.container.querySelectorAll("[data-user-storage]")).toHaveLength(2);
    expect(trigger?.getAttribute("aria-label")).toBe("管理 林间工作室 的存储");
    expect(trigger?.querySelector("svg")).not.toBeNull();
    expect(trigger?.textContent?.trim()).toBe("");
    body.scrollTop = 110;
    body.scrollLeft = 50;
    await dom.click(trigger);
    expect(heading()?.textContent).toBe("林间工作室");
    expect(document.activeElement).toBe(heading());
    await dom.click(button("清理进度"));
    expect(request.mock.calls.findLast(([path]) => path.endsWith("/items"))?.[1]).toMatchObject({
      user_id: 42,
    });
    const task = view.container.querySelector<HTMLAnchorElement>('a[href*="reconcileAsset"]');
    expect(task?.getAttribute("href")).toContain("reconcileUser=42&reconcileAsset=501");
    await dom.click(button("返回用户列表"));
    expect(new URLSearchParams(router.state.location.search).get("page")).toBe("2");
    expect(new URLSearchParams(router.state.location.search).get("q")).toBe("工作室");
    expect(document.activeElement).toBe(trigger);
    expect([body.scrollTop, body.scrollLeft]).toEqual([110, 50]);
    await dom.click(view.container.querySelector('[data-user-storage="43"]'));
    expect(heading()?.textContent).toBe("山野工作室");
    expect(heading()?.parentElement?.textContent).not.toContain("42@example.test");
    await dom.click(button("清理进度"));
    const originSearch = router.state.location.search;
    await dom.click(view.container.querySelector('a[href*="reconcileAsset"]'));
    expect(router.state.location.state).toMatchObject({
      accountStorageSearch: originSearch,
      accountStorageState: listState,
    });
  } finally {
    await view.unmount();
    request.mockRestore();
    await restoreDomAfterPendingEvents(dom);
  }
});

test("素材筛选保留最新结果，历史素材的未知大小不会显示成零占用", async () => {
  const dom = await installDom();
  const { MemoryRouter } = await import("react-router");
  const { UserStorageMaterials } = await import("@/pages/admin/users/user-storage-materials");
  const { default: service } = await import("@/utils/requests/service");
  const { promise: older, resolve: resolveOlder } = Promise.withResolvers<never>();
  const { promise: newer, resolve: resolveNewer } = Promise.withResolvers<never>();
  const get = spyOn(service, "get").mockImplementation((_path, params) =>
    params?.kind ? newer : older,
  );
  const originalFormData = globalThis.FormData;
  globalThis.FormData = dom.win.FormData;
  const material = {
    asset_id: "42",
    byte_size: "0",
    kind: "video",
    storage_name: "旧素材桶",
    source: "upload",
    state: "protected",
    reason: "unknown_location",
    created_at: "2026-12-04T00:00:00Z",
  };
  const view = await dom.mount(
    <MemoryRouter>
      <UserStorageMaterials userId={42} writable={false} />
    </MemoryRouter>,
  );
  try {
    const select = view.container.querySelector<HTMLSelectElement>('select[name="kind"]')!;
    select.value = "video";
    await dom.click(view.container.querySelector('button[type="submit"]'));
    expect(get.mock.calls.at(-1)?.[1]).toMatchObject({ kind: "video" });
    await dom.act(async () => {
      resolveNewer({ items: [material], has_more: false } as never);
    });
    await dom.act(async () => {
      resolveOlder({
        items: [{ ...material, asset_id: "41", storage_name: "过期请求的桶" }],
        has_more: false,
      } as never);
    });
    expect(view.container.textContent).not.toContain("过期请求的桶");
    expect(view.container.textContent).toContain("视频 · 大小待核实");
  } finally {
    await view.unmount();
    globalThis.FormData = originalFormData;
    get.mockRestore();
    await restoreDomAfterPendingEvents(dom);
  }
});
