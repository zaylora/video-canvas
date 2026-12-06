import { expect, mock, spyOn, test } from "bun:test";
import { useState } from "react";

import type { StorageDeleteCheck, StorageView } from "@/api/admin/storage/type.d";
import { installDom, restoreDomAfterPendingEvents } from "@/tests/helpers/dom";

test("桶详情可设置和清除容量预算，并按预算展示分类占比", async () => {
  const dom = await installDom();
  const { BucketDetail } = await import("@/pages/admin/storage/bucket-detail");
  const { default: service } = await import("@/utils/requests/service");
  const storage = {
    id: 2,
    name: "素材桶",
    provider: "local",
    local_dir: "./data",
    version: 1,
    storage_usage: {
      used_bytes: "536870912",
      asset_count: 2,
      unknown_size_count: 0,
      breakdown: {
        categories: [
          { kind: "image", used_bytes: "536870912", asset_count: 2, unknown_size_count: 0 },
        ],
        external_reference_count: 4,
      },
    },
  } as StorageView;
  const refresh = mock(() => undefined);
  const get = spyOn(service, "get").mockResolvedValue({ deletable: true } as never);
  const put = spyOn(service, "put").mockImplementation(
    async (_path, body) =>
      ({
        budget_bytes: (body as { budget_bytes: string }).budget_bytes,
        version: (body as { version: number }).version + 1,
      }) as never,
  );
  const button = (label: string) =>
    [...document.querySelectorAll("button")].find((item) => item.textContent?.trim() === label);
  const card = () => document.querySelector('section[aria-label="存储用量"]');
  function TestDetail() {
    const [current, setCurrent] = useState(storage);
    return (
      <BucketDetail
        open
        storage={current}
        presets={[]}
        writable
        tab="summary"
        onTab={() => undefined}
        close={() => undefined}
        refresh={refresh}
        onBudgetSaved={(_id, budget) => {
          setCurrent((previous) => ({ ...previous, ...budget }));
          refresh();
        }}
        edit={() => undefined}
        rotate={() => undefined}
      />
    );
  }
  const view = await dom.mount(<TestDetail />);
  try {
    expect(card()?.textContent).toContain("占已登记用量");
    expect(card()?.textContent).toContain("未设置");
    await dom.click(button("设置容量预算"));
    const value = document.querySelector<HTMLInputElement>("#bucket-budget-value");
    await dom.type(value, "0");
    await dom.click(button("保存预算"));
    expect(put).not.toHaveBeenCalled();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("正数容量");
    await dom.type(value, "1");
    await dom.click(button("保存预算"));
    expect(put.mock.calls[0]?.slice(0, 2)).toEqual([
      "/admin/storages/2/budget",
      { version: 1, budget_bytes: "1073741824" },
    ]);
    expect(card()?.textContent).toContain("占容量预算");
    expect(card()?.querySelector("tbody")?.textContent).toContain("图片2 件512 MiB50%");
    expect(card()?.querySelector("tbody")?.textContent).toContain("预算剩余512 MiB50%");
    await dom.click(button("编辑容量预算"));
    await dom.click(button("清除预算"));
    expect(put.mock.calls[1]?.slice(0, 2)).toEqual([
      "/admin/storages/2/budget",
      { version: 2, budget_bytes: "0" },
    ]);
    expect(card()?.textContent).toContain("占已登记用量");
    expect(refresh).toHaveBeenCalledTimes(2);
  } finally {
    await view.unmount();
    get.mockRestore();
    put.mockRestore();
    await restoreDomAfterPendingEvents(dom);
  }
});

test.each([false, true])("用量暂不可用时仍可查看预算，编辑权限为 %s", async (writable) => {
  const dom = await installDom();
  const { BucketCapacity } = await import("@/pages/admin/storage/bucket-capacity");
  const storage = { id: 3, version: 2, budget_bytes: "1099511627776" } as StorageView;
  const view = await dom.mount(
    <BucketCapacity
      storage={storage}
      writable={writable}
      refresh={() => undefined}
      onSaved={() => undefined}
    />,
  );
  try {
    expect(view.container.textContent).toContain("用量暂不可用");
    expect(view.container.textContent).toContain("容量预算 1 TiB");
    expect(view.container.textContent?.includes("编辑容量预算")).toBe(writable);
  } finally {
    await view.unmount();
    await restoreDomAfterPendingEvents(dom);
  }
});

test.each([undefined, 2])("换桶或回切版本 %s 须确认，失败可用同一令牌重试", async (revision) => {
  const dom = await installDom();
  const { BucketSwitchDialog } = await import("@/pages/admin/storage/bucket-switch-dialog");
  const { default: service } = await import("@/utils/requests/service");
  const committed = mock(() => undefined);
  const close = mock(() => undefined);
  let attempts = 0;
  const post = spyOn(service, "post").mockImplementation(async (path) => {
    if (path.endsWith("/preview"))
      return {
        allowed: true,
        token: "switch-token",
        source_name: "主桶",
        target_name: "备用桶",
        source_usage: { used_bytes: "0", asset_count: 0, unknown_size_count: 0 },
        dependencies: {},
        expires_at: new Date(Date.now() + 60_000).toISOString(),
      } as never;
    if (++attempts === 1) throw new Error("确认结果未收到");
    return { revision: 3 } as never;
  });
  const view = await dom.mount(
    <BucketSwitchDialog
      target={{ id: 2, name: "备用桶", observedRevision: revision }}
      onChanged={() => undefined}
      onCommitted={committed}
      onClose={close}
    />,
  );
  const button = (name: string) =>
    [...document.querySelectorAll("button")].find((item) => item.textContent === name);
  const action = revision === undefined ? "切换" : "回切";
  try {
    await dom.click(button("运行预检"));
    expect(post.mock.calls[0]?.[1]).toEqual({
      target_id: 2,
      rollback: revision !== undefined,
      observed_revision: revision,
    });
    await dom.click(button(`核对${action}`));
    const confirmation = document.querySelector('[role="alertdialog"]');
    expect(confirmation?.textContent).toContain("主桶 → 备用桶");
    expect(confirmation?.textContent).toContain("历史素材留在原桶");
    await dom.click(confirmation?.querySelector('[data-slot="alert-dialog-cancel"]'));
    expect(post).toHaveBeenCalledTimes(1);
    await dom.click(button(`核对${action}`));
    await dom.click(button(`确认${action}`));
    expect(committed).not.toHaveBeenCalled();
    expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain("操作未确认");
    await dom.click(button(`确认${action}`));
    expect(post.mock.calls.slice(1).map((call) => call[1])).toEqual([
      { token: "switch-token" },
      { token: "switch-token" },
    ]);
    expect(committed).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
  } finally {
    await view.unmount();
    post.mockRestore();
    await restoreDomAfterPendingEvents(dom);
  }
});

test("退役前核对备份恢复记录，取消时保留输入且不提交", async () => {
  const dom = await installDom();
  const { BucketRetireDialog } = await import("@/pages/admin/storage/bucket-retire-dialog");
  const { default: service } = await import("@/utils/requests/service");
  const get = spyOn(service, "get").mockResolvedValue({ deletable: true } as never);
  const post = spyOn(service, "post").mockResolvedValue(undefined as never);
  const close = mock(() => undefined);
  const view = await dom.mount(
    <BucketRetireDialog
      target={{ id: 2, version: 3, name: "旧桶" }}
      onClose={close}
      onChanged={() => undefined}
    />,
  );
  const button = (name: string) =>
    [...document.querySelectorAll("button")].find((item) => item.textContent === name);
  try {
    const evidence = document.querySelector<HTMLInputElement>('[role="dialog"] input');
    await dom.type(evidence, "restore-42");
    await dom.click(button("核对退役"));
    const confirmation = document.querySelector('[role="alertdialog"]');
    expect(confirmation?.textContent).toContain("restore-42");
    await dom.click(confirmation?.querySelector('[data-slot="alert-dialog-cancel"]'));
    expect(post).not.toHaveBeenCalled();
    expect(evidence?.value).toBe("restore-42");
    await dom.click(button("核对退役"));
    await dom.click(button("确认退役"));
    expect(post.mock.calls[0]?.slice(0, 2)).toEqual([
      "/admin/storages/2/retire",
      { version: 3, evidence: "restore-42" },
    ]);
    expect(close).toHaveBeenCalledTimes(1);
  } finally {
    await view.unmount();
    get.mockRestore();
    post.mockRestore();
    await restoreDomAfterPendingEvents(dom);
  }
});

test("云存储列表从操作列打开详情，编辑取消后返回同一存储并保留搜索", async () => {
  const dom = await installDom();
  const { createMemoryRouter, RouterProvider } = await import("react-router");
  const { default: StoragePage } = await import("@/pages/admin/storage");
  const { useAdminStore } = await import("@/store/admin");
  const { default: service } = await import("@/utils/requests/service");
  const previous = useAdminStore.getState();
  useAdminStore.setState({ role: "super_admin", status: "ready" });
  const storage: StorageView = {
    id: 2,
    name: "测试 COS 桶",
    provider: "tencent_cos",
    builtin: false,
    account_id: "",
    endpoint: "example.test",
    region: "ap-shanghai",
    bucket: "test-bucket-1234567890",
    path_prefix: "",
    addressing: "virtual",
    use_ssl: true,
    access_key_id: "***",
    secret_set: true,
    public_base_url: "",
    access: "private",
    signed_ttl_sec: 3600,
    direct_upload: false,
    direct_method: "",
    is_default: false,
    asset_count: 0,
    locked: false,
    check: null,
    version: 1,
    created_at: "2026-12-04T00:00:00Z",
    updated_at: "2026-12-04T00:00:00Z",
  };
  const get = spyOn(service, "get").mockImplementation(async (path, params) => {
    if (path === "/admin/storages") {
      const { page = 1, purpose } = params as { page?: number; purpose?: string };
      return {
        list:
          purpose === "retired"
            ? [{ ...storage, id: 3, name: "退役桶", retired_at: storage.updated_at }]
            : [storage, { ...storage, id: 4, name: "内置磁盘", provider: "local", builtin: true }],
        total: purpose === "retired" ? 1 : 21,
        page,
        page_size: 20,
        default: { ...storage, id: 1, name: "当前生产桶", is_default: true },
      } as never;
    }
    if (path === "/admin/storages/2") return storage as never;
    if (path === "/admin/storages/2/delete-check")
      return { deletable: true, reason: "", asset_count: 0, pending_uploads: 0 } as never;
    if (path === "/admin/storages/overview")
      return {
        buckets: [
          {
            storage_id: 1,
            name: "当前生产桶",
            version: 1,
            purpose: "default",
            health: "unchecked",
            alerts: [],
            usage: { used_bytes: "0", asset_count: 0, unknown_size_count: 0 },
          },
          {
            storage_id: 2,
            name: storage.name,
            version: 1,
            purpose: "historical",
            health: "healthy",
            checked_at: storage.updated_at,
            alerts: ["capacity"],
            thresholds: { capacity_bytes: 1073741824, growth_bytes: 0 },
            usage: { used_bytes: "1073741824", asset_count: 12, unknown_size_count: 0 },
          },
        ],
        default_id: 1,
        previous_id: 2,
        revision: 3,
        checked_at: storage.updated_at,
        instances: [],
      } as never;
    return [] as never;
  });
  const router = createMemoryRouter(
    [{ path: "/admin/settings/storage", element: <StoragePage /> }],
    {
      initialEntries: ["/admin/settings/storage?section=buckets&q=COS&page=2"],
    },
  );
  const put = spyOn(service, "put").mockResolvedValue(storage as never);
  const post = spyOn(service, "post").mockRejectedValue(new Error("guarded test"));
  const view = await dom.mount(<RouterProvider router={router} />);
  const button = (label: string) =>
    [...document.querySelectorAll("button")].find((item) => item.textContent?.trim() === label);
  try {
    const heading = view.container.querySelector('h1[data-slot="page-header-title"]');
    expect(heading?.textContent).toBe("存储管理");
    expect(heading?.nextElementSibling?.textContent?.trim()).toBe("使用说明");
    expect(view.container.querySelectorAll('[role="tablist"]')).toHaveLength(0);
    expect(view.container.querySelector("main > div > h2")?.textContent).toBe("存储服务");
    const createButton = button("新建存储");
    expect(createButton).toBeDefined();
    await dom.click(createButton);
    expect(document.querySelector('[role="dialog"] h2')?.textContent).toBe("新建存储");
    await dom.click(
      [...document.querySelectorAll('[role="dialog"] button')].find(
        (button) => button.textContent === "取消",
      ),
    );
    const list = view.container.querySelector('[data-slot="storage-table"]');
    expect(list?.textContent).not.toContain("7 天净增长");
    expect(list?.firstElementChild?.getAttribute("data-storage-id")).toBe("1");
    const activeRow = () => view.container.querySelector(`[data-storage-id="${storage.id}"]`);
    const row = activeRow();
    const name = row?.querySelector("p");
    expect(name?.textContent).toBe(storage.name);
    expect(name?.tagName).toBe("P");
    expect(row?.textContent).toContain("ap-shanghai");
    expect(row?.textContent).toContain("12 件素材");
    expect(row?.textContent).toContain("连接正常");
    expect(row?.textContent).toContain("容量已达阈值");
    const actionsFor = (item: Element | null) => [
      ...(item?.querySelectorAll('[data-slot="storage-row-actions"] button') ?? []),
    ];
    const labelsFor = (item: Element | null) =>
      actionsFor(item).map((action) => action.getAttribute("aria-label"));
    const currentRow = () => view.container.querySelector('[data-storage-id="1"]');
    const detailLabel = `详情 ${storage.name}`;
    expect(labelsFor(currentRow())).toEqual(["详情 当前生产桶"]);
    expect(labelsFor(view.container.querySelector('[data-storage-id="4"]'))).toEqual([
      "详情 内置磁盘",
      "设为默认写入 内置磁盘",
    ]);
    expect(labelsFor(row)).toEqual([
      detailLabel,
      `回切至此桶 ${storage.name}`,
      `退役检查 ${storage.name}`,
    ]);
    for (const action of actionsFor(row)) {
      expect(action.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
      expect(action.textContent).toBe("");
    }
    const [, rollback, retire] = actionsFor(row);
    await dom.click(rollback);
    await dom.click(button("运行预检"));
    expect(post.mock.calls[0]?.[1]).toEqual({
      target_id: storage.id,
      rollback: true,
      observed_revision: 3,
    });
    await dom.click(button("取消"));
    expect(document.activeElement === rollback).toBe(true);
    await dom.click(retire);
    expect(document.querySelector('[role="dialog"] h2')?.textContent).toContain("退役检查");
    await dom.click(button("取消"));
    expect(document.activeElement === retire).toBe(true);
    await dom.click(button("查看退役记录"));
    expect(view.container.querySelector('[aria-label="退役记录"]')?.textContent).toContain(
      "退役桶",
    );
    expect(view.container.querySelector('[data-storage-id="1"]')).toBeNull();
    expect(labelsFor(view.container.querySelector('[data-storage-id="3"]'))).toEqual([
      "详情 退役桶",
    ]);
    expect(router.state.location.search).not.toContain("q=COS");
    await dom.click(button("返回云存储列表"));
    expect(router.state.location.search).toContain("q=COS");
    expect(router.state.location.search).toContain("page=2");
    await dom.act(async () => useAdminStore.setState({ role: "admin" }));
    expect(labelsFor(activeRow())).toEqual([detailLabel]);
    await dom.act(async () => useAdminStore.setState({ role: "super_admin" }));
    expect(view.container.querySelector('[data-slot="cloud-storage-list"]')?.textContent).toContain(
      storage.name,
    );
    await dom.click(activeRow()?.querySelector("p"));
    expect(document.querySelector('[data-slot="sheet-content"]')).toBeNull();
    const detail = activeRow()?.querySelector(`button[aria-label="详情 ${storage.name}"]`);
    expect(detail).toBeDefined();
    await dom.click(detail);
    expect(document.querySelector('[data-slot="sheet-content"] h2')?.textContent).toBe(
      storage.name,
    );
    await dom.click(
      [...document.querySelectorAll("button")].find((button) => button.textContent === "编辑配置"),
    );
    expect(document.querySelector('[role="dialog"] h2')?.textContent).toBe("编辑存储");
    await dom.click(
      [...document.querySelectorAll('[role="dialog"] button')].find(
        (button) => button.textContent === "取消",
      ),
    );
    expect(document.querySelector('[data-slot="sheet-content"] h2')?.textContent).toBe(
      storage.name,
    );
    expect(router.state.location.search).toContain("q=COS");
    expect(router.state.location.search).toContain("section=buckets");
    await dom.click(button("编辑配置"));
    const prefix = document.querySelector<HTMLInputElement>("#storage-prefix");
    await dom.type(prefix, "next-prefix");
    await dom.click(button("保存"));
    expect(put).not.toHaveBeenCalled();
    const confirm = document.querySelector('[role="alertdialog"]');
    expect(confirm?.textContent).toContain("确认更新存储配置");
    await dom.click(confirm?.querySelector('[data-slot="alert-dialog-cancel"]'));
    expect(prefix?.value).toBe("next-prefix");
    await dom.click(button("保存"));
    await dom.click(button("确认保存配置"));
    expect(put.mock.calls[0]?.[0]).toBe("/admin/storages/2");
    expect(put.mock.calls[0]?.[1]).toMatchObject({ version: 1, path_prefix: "next-prefix" });
  } finally {
    await view.unmount();
    router.dispose();
    useAdminStore.setState(previous);
    get.mockRestore();
    put.mockRestore();
    post.mockRestore();
    await restoreDomAfterPendingEvents(dom);
  }
});

test("桶详情保留配置与连接检测，移除切换和退役入口", async () => {
  const dom = await installDom();
  const { BucketDetail } = await import("@/pages/admin/storage/bucket-detail");
  const { default: service } = await import("@/utils/requests/service");
  const get = spyOn(service, "get").mockResolvedValue({ deletable: false } as never);
  const storage = { id: 2, version: 1, name: "备用桶", provider: "tencent_cos" } as StorageView;
  const onCheck = mock((_storage: StorageView) => undefined);
  function TestDetail() {
    const [tab, setTab] = useState("summary");
    return (
      <BucketDetail
        open
        storage={storage}
        presets={[]}
        writable
        tab={tab}
        onTab={setTab}
        close={() => undefined}
        refresh={() => undefined}
        onBudgetSaved={() => undefined}
        edit={() => undefined}
        rotate={() => undefined}
        onCheck={onCheck}
      />
    );
  }
  const view = await dom.mount(<TestDetail />);
  const find = (selector: string, label: string) =>
    [...document.querySelectorAll(selector)].find((item) => item.textContent?.trim() === label);
  try {
    expect(find('section[aria-label="基本配置"] button', "编辑配置")).toBeDefined();
    expect(find('section[aria-label="基本配置"] button', "替换凭证")).toBeDefined();
    expect(find('section[aria-label="存储用量"] button', "设置容量预算")).toBeDefined();
    expect(find("button", "测试连接")).toBeUndefined();
    expect(find("button", "退役检查")).toBeUndefined();
    expect(find('[data-slot="sheet-header"] button', "更多操作")).toBeUndefined();
    await dom.click(find('[role="tab"]', "分项健康"));
    await dom.click(find("button", "测试连接"));
    expect(onCheck).toHaveBeenCalledWith(storage);
  } finally {
    await view.unmount();
    get.mockRestore();
    await restoreDomAfterPendingEvents(dom);
  }
});

test("桶依赖未核对时使用原编辑入口并锁定定位字段", async () => {
  const dom = await installDom();
  const { BucketDetail } = await import("@/pages/admin/storage/bucket-detail");
  const { default: service } = await import("@/utils/requests/service");
  const pending = Promise.withResolvers<StorageDeleteCheck>();
  const get = spyOn(service, "get").mockImplementation(
    async () => (await pending.promise) as never,
  );
  const edit = mock((_storage: StorageView) => undefined);
  const storage = {
    id: 2,
    version: 1,
    name: "备用桶",
    provider: "tencent_cos",
    bucket: "backup",
    endpoint: "example.test",
    locked: false,
  } as StorageView;
  const view = await dom.mount(
    <BucketDetail
      open
      storage={storage}
      presets={[]}
      writable
      tab="summary"
      onTab={() => undefined}
      close={() => undefined}
      refresh={() => undefined}
      onBudgetSaved={() => undefined}
      edit={edit}
      rotate={() => undefined}
    />,
  );
  const button = () =>
    [...document.querySelectorAll("button")].find((row) => row.textContent === "编辑配置");
  try {
    await dom.click(button());
    expect(edit.mock.calls[0]?.[0].locked).toBe(true);
    await dom.act(async () => {
      pending.resolve({ deletable: true, reason: "", asset_count: 0, pending_uploads: 0 });
    });
    await dom.click(button());
    expect(edit.mock.calls[1]?.[0].locked).toBe(false);
  } finally {
    await view.unmount();
    get.mockRestore();
    await restoreDomAfterPendingEvents(dom);
  }
});
