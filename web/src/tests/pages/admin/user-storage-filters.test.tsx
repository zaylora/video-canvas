import { expect, spyOn, test } from "bun:test";

import { installDom } from "@/tests/helpers/dom";

test("用户列表从 URL 读取配额筛选与排序，清除后回到第一页", async () => {
  const dom = await installDom();
  const { MemoryRouter } = await import("react-router");
  const { useUsers } = await import("@/pages/admin/users/use-users");
  const { default: service } = await import("@/utils/requests/service");
  const request = spyOn(service, "get").mockResolvedValue({ list: [], total: 3 } as never);
  function Users() {
    const list = useUsers();
    return <button onClick={list.clearFilters}>重置</button>;
  }
  const view = await dom.mount(
    <MemoryRouter
      initialEntries={["/admin/users?storage_filter=over_limit&sort=storage_used&page=2"]}
    >
      <Users />
    </MemoryRouter>,
  );
  try {
    expect(request.mock.calls[0]?.[1]).toMatchObject({
      storage_filter: "over_limit",
      sort: "storage_used",
      page: 2,
    });
    await dom.click(view.container.querySelector("button"));
    expect(request.mock.calls.at(-1)?.[1]).toEqual({ page: 1, page_size: 20 });
  } finally {
    await view.unmount();
    request.mockRestore();
    dom.restore();
  }
});

test("回收记录的深链接进入账号存储空间，返回时保留原列表筛选", async () => {
  const dom = await installDom();
  const { MemoryRouter, useLocation } = await import("react-router");
  const { useUsers } = await import("@/pages/admin/users/use-users");
  const { default: service } = await import("@/utils/requests/service");
  const request = spyOn(service, "get").mockResolvedValue({ list: [], total: 3 } as never);
  function Users() {
    const list = useUsers();
    const { search } = useLocation();
    return (
      <button
        onClick={list.closeStorage}
      >{`${list.storageUserId}:${list.storageTab}:${search}`}</button>
    );
  }
  const view = await dom.mount(
    <MemoryRouter initialEntries={["/admin/users?storageUser=42&sort=storage_used"]}>
      <Users />
    </MemoryRouter>,
  );
  try {
    expect(view.container.textContent).toContain("42:usage:");
    await dom.click(view.container.querySelector("button"));
    expect(view.container.textContent).toBe("null:usage:?sort=storage_used");
  } finally {
    await view.unmount();
    request.mockRestore();
    dom.restore();
  }
});

test("用户列表行尾入口打开独立空间并保留分页和搜索", async () => {
  const dom = await installDom();
  const { MemoryRouter, useLocation } = await import("react-router");
  const { useUsers } = await import("@/pages/admin/users/use-users");
  const { default: service } = await import("@/utils/requests/service");
  const request = spyOn(service, "get").mockResolvedValue({ list: [], total: 0 } as never);
  function Users() {
    const list = useUsers();
    const { search } = useLocation();
    return (
      <button
        onClick={() => list.openStorage(42)}
      >{`${list.userId}:${list.storageUserId}:${search}`}</button>
    );
  }
  const view = await dom.mount(
    <MemoryRouter initialEntries={["/admin/users?q=林间&page=2"]}>
      <Users />
    </MemoryRouter>,
  );
  try {
    await dom.click(view.container.querySelector("button"));
    expect(view.container.textContent).toBe("null:42:?q=%E6%9E%97%E9%97%B4&page=2&storageUser=42");
  } finally {
    await view.unmount();
    request.mockRestore();
    dom.restore();
  }
});
