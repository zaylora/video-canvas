import { expect, spyOn, test } from "bun:test";

import type { BucketOperations, StorageOperationsOverview } from "@/api/admin/storage/operations.d";
import type { StorageView } from "@/api/admin/storage/type.d";
import type { QuotaPolicies } from "@/api/storage-quota";
import { installDom, restoreDomAfterPendingEvents } from "@/tests/helpers/dom";

function setDesktopSplitGeometry(win: Window & typeof globalThis) {
  const groupWidth = 1200;
  Object.defineProperty(win.HTMLElement.prototype, "offsetLeft", {
    configurable: true,
    get(this: HTMLElement) {
      const firstPanel = this.parentElement?.querySelector<HTMLElement>("[data-panel]");
      if (!firstPanel || firstPanel === this) return 0;
      return firstPanel.offsetWidth + (this.hasAttribute("data-panel") ? 1 : 0);
    },
  });
  Object.defineProperty(win.HTMLElement.prototype, "offsetWidth", {
    configurable: true,
    get(this: HTMLElement) {
      if (this.hasAttribute("data-group")) return groupWidth;
      if (this.hasAttribute("data-panel")) {
        const share = Number(this.style.flexGrow) || 50;
        return ((groupWidth - 1) * share) / 100;
      }
      return 1;
    },
  });
  win.HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    return new win.DOMRect(this.offsetLeft, 0, this.offsetWidth, 800);
  };
}

test("说明抽屉拖动时与存储工作台同步伸缩，切换分区后可继续查看", async () => {
  const dom = await installDom();
  setDesktopSplitGeometry(dom.win);
  const { createMemoryRouter, RouterProvider } = await import("react-router");
  const { default: StoragePage } = await import("@/pages/admin/storage");
  const { default: service } = await import("@/utils/requests/service");
  const overview = {
    default_id: 2,
    previous_id: 1,
    revision: 3,
    switched_at: null,
    checked_at: "2026-12-04T01:20:30Z",
    buckets: [],
    instances: [
      {
        id: "worker-01",
        hostname: "worker",
        worker: true,
        storage_id: 1,
        revision: 2,
        observed_at: "2026-12-04T01:20:25Z",
      },
    ],
  };
  const request = spyOn(service, "get").mockImplementation(async (path) => {
    if (path.endsWith("/storages/overview")) return overview as never;
    if (path.endsWith("/storages")) return { list: [], total: 0 } as never;
    if (path.endsWith("/stats")) {
      return { pending_bytes: "22", pending_count: 2, failed_count: 2 } as never;
    }
    if (path === "/admin/users") return { total: 3 } as never;
    if (path.endsWith("/policy")) return { mode: "observe" } as never;
    return [] as never;
  });
  const path = "/admin/settings/storage";
  const router = createMemoryRouter(
    [
      { path, element: <StoragePage /> },
      { path: "/admin/users", element: <div>用户管理</div> },
    ],
    { initialEntries: [path] },
  );
  const view = await dom.mount(<RouterProvider router={router} />);
  const button = (label: string) =>
    [...view.container.querySelectorAll("button")].find(
      (element) => element.textContent?.trim() === label,
    );
  try {
    const workspace = view.container.querySelector("main");
    const group = workspace?.closest("[data-group]");
    const trigger = button("使用说明");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(trigger?.getAttribute("aria-expanded")).toBe("false");
    await dom.click(trigger);
    const guide = view.container.querySelector("aside[aria-labelledby]");
    const separator = group?.querySelector<HTMLElement>('[role="separator"]');
    expect(trigger?.getAttribute("aria-expanded")).toBe("true");
    expect(trigger?.getAttribute("aria-controls")).toBe(guide?.id);
    expect(guide?.closest("[data-group]")).toBe(group);
    expect(separator?.tabIndex).toBe(0);
    expect(separator?.getAttribute("aria-orientation")).toBe("vertical");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(guide?.textContent).toContain("存储管理使用说明");
    expect(guide?.textContent).toContain("先看概览顶部的当前写入状态");
    expect(guide?.textContent).toContain("用户空间：查用量与额度");
    expect(guide?.textContent).toContain("云存储列表");
    expect(guide?.textContent).toContain("切换默认写入不会搬运历史素材");
    expect(guide?.textContent).toContain("提交前复核素材名称、账号、数量和处理方式");
    expect(guide?.textContent).toContain(
      "本页的云存储配置、配额策略、清理规则和空间释放等写操作需要 super_admin 权限",
    );
    expect(guide?.textContent).toContain("只有原文件经确认删除后才计为释放");
    const mainPanel = workspace?.closest<HTMLElement>("[data-panel]");
    const guidePanel = guide?.closest<HTMLElement>("[data-panel]");
    const originalMainShare = Number(mainPanel?.style.flexGrow);
    const originalGuideShare = Number(guidePanel?.style.flexGrow);
    const start = separator?.getBoundingClientRect().left ?? 0;
    await dom.act(async () => {
      separator?.dispatchEvent(
        new dom.win.PointerEvent("pointerdown", { bubbles: true, clientX: start, clientY: 20 }),
      );
      separator?.dispatchEvent(
        new dom.win.PointerEvent("pointermove", {
          bubbles: true,
          buttons: 1,
          clientX: start - 80,
          clientY: 20,
        }),
      );
    });
    expect(Number(mainPanel?.style.flexGrow)).toBeLessThan(originalMainShare);
    expect(Number(guidePanel?.style.flexGrow)).toBeGreaterThan(originalGuideShare);
    const draggedGuideShare = Number(guidePanel?.style.flexGrow);
    await dom.act(async () => {
      separator?.dispatchEvent(new dom.win.PointerEvent("pointerup", { bubbles: true }));
      separator?.dispatchEvent(new dom.win.KeyboardEvent("keydown", { key: "ArrowRight" }));
    });
    expect(Number(guidePanel?.style.flexGrow)).toBeLessThan(draggedGuideShare);
    await dom.flush();
    const statusAction = [
      ...(view.container.querySelector('[aria-label="需要处理"]')?.querySelectorAll("button") ??
        []),
    ].find((element) => element.textContent?.trim() === "查看切换进度");
    await dom.click(statusAction);
    expect(router.state.location.search).toContain("bucketView=instances");
    expect(view.container.querySelector("aside[aria-labelledby]")).toBe(guide);
    await dom.click(guide?.querySelector('[aria-label="关闭使用说明"]'));
    expect(trigger?.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger);
    expect(view.container.querySelector("aside[aria-labelledby]")).toBeNull();
    expect(group?.querySelector('[role="separator"]')).toBeNull();
    expect(view.container.querySelector("main")).toBe(workspace);
    expect(Number(mainPanel?.style.flexGrow)).toBe(100);
    expect(router.state.location.search).toContain("bucketView=instances");
    await dom.act(async () => router.navigate(-1));
    await dom.click(button("查看待重试的删除"));
    expect(router.state.location.search).toContain("section=reconciliation");
    expect(view.container.textContent).toContain("空间释放任务");
    expect(request.mock.calls.some(([url]) => url.endsWith("/deletion-tasks"))).toBe(true);
    await dom.act(async () => router.navigate(-1));
    const link = [...view.container.querySelectorAll("a")].find(
      (element) => element.textContent === "查看超额账号",
    );
    await dom.click(link);
    expect(router.state.location.pathname).toBe("/admin/users");
    expect(router.state.location.search).toContain("storage_filter=over_limit");
  } finally {
    await view.unmount();
    router.dispose();
    request.mockRestore();
    await restoreDomAfterPendingEvents(dom);
  }
});

const checkedAt = "2026-12-04T01:20:30Z";

function bucket(
  id: number,
  name: string,
  bytes: string,
  fields: Partial<BucketOperations> = {},
): BucketOperations {
  return {
    storage_id: id,
    name,
    provider: "s3",
    region: "us-east-1",
    version: 1,
    builtin: false,
    purpose: "historical",
    health: "healthy",
    checked_at: checkedAt,
    probe: null,
    usage: { used_bytes: bytes, asset_count: 1, unknown_size_count: 0 },
    last_write: null,
    net_growth: null,
    growth_from: null,
    failed_tasks: 0,
    thresholds: { capacity_bytes: 0, growth_bytes: 0 },
    alerts: [],
    ...fields,
  };
}

test("存储首页按影响列出待办，额度与存储入口直达并可返回", async () => {
  const dom = await installDom();
  const { createMemoryRouter, RouterProvider, Link, useLocation } = await import("react-router");
  const { default: StoragePage } = await import("@/pages/admin/storage");
  const { default: service } = await import("@/utils/requests/service");
  const { useAdminStore } = await import("@/store/admin");
  const previousRole = useAdminStore.getState().role;
  useAdminStore.setState({ role: "admin" });
  const current = {
    id: 1,
    name: "生产桶",
    provider: "s3",
    region: "us-east-1",
    is_default: true,
    asset_count: 1,
    path_prefix: "",
    check: null,
    version: 1,
  } satisfies Partial<StorageView>;
  const overview: StorageOperationsOverview = {
    default_id: 1,
    previous_id: 2,
    revision: 3,
    switched_at: checkedAt,
    checked_at: checkedAt,
    instances: [
      {
        id: "worker",
        hostname: "worker",
        worker: true,
        storage_id: 2,
        revision: 2,
        observed_at: checkedAt,
      },
    ],
    buckets: [
      bucket(5, "低用量桶", "1024", { health: "stale", alerts: ["stale"] }),
      bucket(2, "历史桶", "4294967296", { health: "failed", alerts: ["failed"] }),
      bucket(3, "增长桶", "2147483648", { alerts: ["growth"], net_growth: "1073741824" }),
      bucket(1, "生产桶", "8589934592", {
        purpose: "default",
        health: "failed",
        alerts: ["failed", "capacity"],
        net_growth: "-536870912",
      }),
      bucket(4, "备用桶", "1073741824"),
    ],
  };
  const request = spyOn(service, "get").mockImplementation(async (path, params) => {
    if (path === "/admin/storages/overview") return overview as never;
    if (path === "/admin/storages") return { list: [], total: 0, default: current } as never;
    if (path === "/admin/storages/1") return current as never;
    if (path.endsWith("/stats"))
      return {
        pending_bytes: "1024",
        pending_count: 7,
        failed_count: 2,
        oldest_pending: checkedAt,
      } as never;
    if (path === "/admin/storage-policies")
      return { active: { default_bytes: "10737418240" } } as never;
    if (path.endsWith("/policy")) return { mode: "manual", recycle_days: 15 } as never;
    if (path === "/admin/users") {
      const filter = (params as { storage_filter: string }).storage_filter;
      return { total: filter === "over_limit" ? 3 : filter === "grant_active" ? 2 : 0 } as never;
    }
    return [] as never;
  });
  const path = "/admin/settings/storage";
  function UsersReturn() {
    const { state } = useLocation();
    return (
      <Link to={path} state={state}>
        返回存储管理
      </Link>
    );
  }
  const router = createMemoryRouter(
    [
      { path, element: <StoragePage /> },
      { path: "/admin/users", element: <UsersReturn /> },
    ],
    { initialEntries: [path] },
  );
  const view = await dom.mount(<RouterProvider router={router} />);
  const region = (name: string) => view.container.querySelector(`section[aria-label="${name}"]`);
  const byText = (parent: ParentNode | null, label: string) =>
    [...(parent?.querySelectorAll("button, a") ?? [])].find((element) =>
      element.textContent?.includes(label),
    );
  try {
    const attention = region("需要处理");
    const writing = region("当前写入");
    expect(writing?.nextElementSibling === attention).toBe(true);
    expect(writing?.textContent).toContain("生产桶");
    expect(writing?.textContent).toContain("查看切换进度");
    expect(writing?.textContent).toContain("检测失败");
    expect(
      [...attention!.querySelectorAll("li")].map((row) => row.querySelector("p")?.textContent),
    ).toEqual([
      "生产桶",
      "写入切换待同步",
      "历史桶",
      "删除待重试",
      "用户超额 · 3 个账号",
      "临时扩容 · 2 个账号",
    ]);
    expect(attention?.textContent).toContain("存储链路失败 · 容量已达阈值");
    const entries = view.container.querySelector('[aria-label="存储管理单元"]');
    expect([...entries!.querySelectorAll("h3")].map((entry) => entry.textContent)).toEqual([
      "用户空间",
      "云空间",
      "清理与释放",
    ]);
    expect(view.container.querySelector('[role="tablist"]')).toBeNull();
    expect(region("存储用量")).toBeNull();
    expect(region("云空间")?.textContent).toContain("管理存储服务、默认写入位置与健康检查");
    expect(region("用户空间")?.textContent).toContain("额度来源和临时扩容");
    expect(region("用户空间")?.textContent).toContain("配额策略");
    expect(region("清理与释放")?.textContent).toContain("失败原因、处理进度和实际结算");
    expect(region("清理与释放")?.textContent).toContain("清理规则");
    expect(region("存储服务")).toBeNull();
    expect(region("配额策略")).toBeNull();
    expect(region("清理规则")).toBeNull();
    expect(region("当前写入")?.textContent).toContain("生产桶");
    expect(region("需要处理")?.textContent).toContain("用户超额 · 3 个账号");
    expect(
      request.mock.calls.filter(([url]) => url === "/admin/users").map(([, params]) => params),
    ).toEqual([
      { page: 1, page_size: 1, storage_filter: "over_limit" },
      { page: 1, page_size: 1, storage_filter: "grant_active" },
    ]);

    await dom.click(byText(attention, "下一页"));
    expect(attention?.textContent).toContain("低用量桶");
    expect(attention?.textContent).not.toContain("写入切换待同步");
    expect(document.activeElement?.textContent).toContain("第 2 / 2 页");
    await dom.click(byText(attention, "上一页"));

    const failure = byText(attention, "查看待重试的删除");
    await dom.click(failure);
    expect(router.state.location.search).toContain("section=reconciliation");
    expect(region("空间释放任务")).not.toBeNull();
    const backToOverview = () => dom.click(byText(view.container, "返回存储概览"));
    await backToOverview();
    expect(document.activeElement === failure).toBe(true);

    expect(region("当前写入")?.textContent).toContain("最近连接检测");
    expect(region("当前写入")?.textContent).toContain("已登记用量");
    await dom.click(byText(region("云空间"), "管理云空间"));
    expect(router.state.location.search).toContain("section=buckets");
    expect(view.container.querySelector('[aria-label="云存储视图"]')).toBeNull();
    const usage = region("全站已登记素材");
    expect(usage?.textContent).toContain("15 GiB");
    expect(region("云存储列表")?.querySelectorAll('[data-storage-id="1"]')).toHaveLength(1);
    await dom.act(async () => router.navigate("?section=buckets&bucketView=usage"));
    expect(document.activeElement).toBe(usage);
    const storage = region("云存储列表")?.querySelector('[aria-label="详情 生产桶"]');
    await dom.click(storage);
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("生产桶");
    await dom.click(document.querySelector('[data-slot="sheet-close"]'));
    expect(document.activeElement === storage).toBe(true);
    await backToOverview();

    await dom.click(byText(region("用户空间"), "配额策略"));
    expect(router.state.location.search).toContain("quotaView=edit");
    expect(view.container.querySelector('[aria-selected="true"]')?.textContent).toContain(
      "策略配置",
    );
    await backToOverview();

    await dom.click(byText(region("清理与释放"), "清理规则"));
    expect(router.state.location.search).toContain("lifecycleView=rules");
    expect(region("存储管理单元")?.closest("[hidden]")).not.toBeNull();
    await backToOverview();

    await dom.click(byText(attention, "查看临时扩容账号"));
    expect(router.state.location.search).toContain("storage_filter=grant_active");
    expect(router.state.location.search).toContain("sort=grant_expiry");
    await dom.click(byText(view.container, "返回存储管理"));
    expect(document.activeElement === byText(region("需要处理"), "查看临时扩容账号")).toBe(true);
  } finally {
    await view.unmount();
    router.dispose();
    useAdminStore.setState({ role: previousRole });
    request.mockRestore();
    await restoreDomAfterPendingEvents(dom);
  }
});

test("存储概览分区降级并保留快照，切换中不同桶的健康不会被误用", async () => {
  const dom = await installDom();
  const { createMemoryRouter, RouterProvider } = await import("react-router");
  const { default: StoragePage } = await import("@/pages/admin/storage");
  const { default: service } = await import("@/utils/requests/service");
  let phase = 0;
  let resolveAccountRead: (() => void) | undefined;
  const request = spyOn(service, "get").mockImplementation(async (path, params) => {
    if (path === "/admin/storages/overview") {
      if (phase !== 1) throw new Error("桶状态不可用");
      return {
        default_id: 1,
        checked_at: checkedAt,
        buckets: [bucket(1, "原写入桶", "1073741824")],
        instances: [
          { id: "old-worker", worker: true, storage_id: 2, revision: 0, observed_at: checkedAt },
        ],
      } as never;
    }
    if (path === "/admin/storages")
      return {
        default: { id: 2, name: "当前生产桶", provider: "local", asset_count: 0, check: null },
      } as never;
    if (path.endsWith("/stats"))
      return {
        pending_bytes: "0",
        pending_count: 0,
        failed_count: 0,
        oldest_pending: null,
      } as never;
    if (path.endsWith("/policy")) return { mode: "observe" } as never;
    if (path === "/admin/users") {
      if ((params as { storage_filter: string }).storage_filter === "over_limit") {
        if (phase === 2) throw new Error("配额统计不可用");
        if (phase === 3) {
          await new Promise<void>((resolve) => {
            resolveAccountRead = resolve;
          });
          return { total: 6 } as never;
        }
      }
      return { total: phase === 1 ? 5 : 0 } as never;
    }
    return [] as never;
  });
  const path = "/admin/settings/storage";
  const router = createMemoryRouter([{ path, element: <StoragePage /> }], {
    initialEntries: [path],
  });
  const view = await dom.mount(<RouterProvider router={router} />);
  const region = (name: string) => view.container.querySelector(`section[aria-label="${name}"]`);
  const refresh = () =>
    dom.click(
      [...view.container.querySelectorAll("button")].find(
        (entry) => entry.textContent?.trim() === "刷新概览",
      ),
    );
  try {
    expect(region("需要处理")?.textContent).not.toContain("暂无待处理");
    expect(region("当前写入")?.textContent).toContain("当前生产桶");
    expect(region("当前写入")?.textContent).toContain("检测状态暂不可用");
    expect(region("清理与释放")?.textContent).toContain("清理规则");
    expect(region("配额策略")).toBeNull();
    phase = 1;
    await refresh();
    expect(region("当前写入")?.textContent).toContain("未检测");
    expect(region("当前写入")?.textContent).not.toContain("检测通过");
    expect(region("云空间")?.textContent).toContain("健康检查");
    await dom.act(async () => router.navigate(`${path}?section=buckets&bucketView=instances`));
    const switchReport = region("切换进度");
    expect(switchReport?.textContent).toContain("等待当前写入位置的服务报告");
    expect(switchReport?.textContent).not.toContain("未切换");
    await dom.act(async () => router.navigate(-1));
    phase = 2;
    await refresh();
    expect(region("需要处理")?.textContent).toContain("上次采集");
    expect(region("需要处理")?.textContent).toContain("用户超额 · 5 个账号");
    expect(region("需要处理")?.textContent).toContain("刷新失败，显示上次结果");
    phase = 3;
    await dom.act(async () => router.navigate(`${path}?section=buckets`));
    await dom.act(async () => router.navigate(-1));
    const refreshButton = [...view.container.querySelectorAll("button")].find(
      (button) => button.textContent === "正在刷新…",
    );
    expect(refreshButton?.getAttribute("aria-disabled")).toBe("true");
    expect(region("需要处理")?.textContent).toContain("用户超额 · 5 个账号");
    await dom.act(async () => resolveAccountRead?.());
    expect(region("需要处理")?.textContent).toContain("用户超额 · 6 个账号");
  } finally {
    await view.unmount();
    router.dispose();
    request.mockRestore();
    await restoreDomAfterPendingEvents(dom);
  }
});

test("存储搜索和翻页只显示对应查询的结果，刷新失败时标明旧数据", async () => {
  const dom = await installDom();
  const { createMemoryRouter, RouterProvider } = await import("react-router");
  const { default: StoragePage } = await import("@/pages/admin/storage");
  const { default: service } = await import("@/utils/requests/service");
  const current = { id: 1, name: "生产桶", provider: "s3", is_default: true, version: 1 };
  const other = { id: 2, name: "备用桶", provider: "s3", is_default: false, version: 1 };
  let available = true;
  const request = spyOn(service, "get").mockImplementation(async (path, params) => {
    if (path.endsWith("/storages/overview")) return { buckets: [], instances: [] } as never;
    if (path.endsWith("/storages")) {
      if (!available) throw new Error("offline");
      const { page = 1 } = params as { page?: number };
      return {
        default: current,
        list: page === 1 ? [other] : [],
        total: 1,
        page,
        page_size: 20,
      } as never;
    }
    return [] as never;
  });
  const path = "/admin/settings/storage";
  const router = createMemoryRouter([{ path, element: <StoragePage /> }], {
    initialEntries: [`${path}?section=buckets&page=2`],
  });
  const view = await dom.mount(<RouterProvider router={router} />);
  const listing = () => view.container.querySelector('[data-slot="cloud-storage-list"]');
  const refresh = () =>
    dom.click(
      [...view.container.querySelectorAll("button")].find(
        (button) => button.textContent?.trim() === "刷新" && !button.closest("[hidden]"),
      ),
    );
  try {
    expect(listing()?.textContent).toContain("备用桶");
    expect(router.state.location.search).not.toContain("page=2");
    available = false;
    await refresh();
    expect(listing()?.textContent).toContain("列表刷新失败，显示上次结果");
    expect(listing()?.textContent).toContain("备用桶");
    await dom.act(async () => router.navigate(`${path}?section=buckets&q=新搜索`));
    expect(listing()?.textContent).toContain("无法读取其他存储");
    expect(listing()?.textContent).not.toContain("备用桶");
    expect(view.container.querySelector('[aria-label="当前写入位置"]')?.textContent).toContain(
      "生产桶",
    );
    await dom.act(async () => router.navigate(`${path}?section=buckets&purpose=retired`));
    expect(listing()?.textContent).toContain("无法读取退役记录");
    expect(listing()?.textContent).not.toContain("暂无退役记录");
    expect(listing()?.textContent).not.toContain("生产桶");
  } finally {
    await view.unmount();
    router.dispose();
    request.mockRestore();
    await restoreDomAfterPendingEvents(dom);
  }
});

test("配额策略返回概览前保护未保存编辑，取消后可继续编辑", async () => {
  const dom = await installDom();
  const { createMemoryRouter, RouterProvider } = await import("react-router");
  const { default: StoragePage } = await import("@/pages/admin/storage");
  const { default: service } = await import("@/utils/requests/service");
  const { useAdminStore } = await import("@/store/admin");
  const previousRole = useAdminStore.getState().role;
  useAdminStore.setState({ role: "super_admin" });
  const policy: QuotaPolicies = {
    active: {
      id: 1,
      state: "published",
      base_id: 0,
      default_bytes: "1073741824",
      plans: {},
      actor_id: 1,
      reason: "初始额度",
      effective_at: null,
    },
    draft: null,
    pending: null,
    history: [],
  };
  const request = spyOn(service, "get").mockImplementation(async (path) => {
    if (path === "/admin/storage-policies") return policy as never;
    if (path === "/admin/storages/overview") return { instances: [], buckets: [] } as never;
    if (path === "/admin/storages") return { list: [], total: 0 } as never;
    if (path.endsWith("/policy")) return { mode: "observe" } as never;
    return [] as never;
  });
  const path = "/admin/settings/storage";
  const router = createMemoryRouter([{ path, element: <StoragePage /> }], {
    initialEntries: [`${path}?section=quota&quotaView=edit`],
  });
  const view = await dom.mount(<RouterProvider router={router} />);
  const button = (label: string) =>
    [...document.querySelectorAll("button")].find((entry) => entry.textContent?.trim() === label);
  const limit = () => document.querySelector<HTMLInputElement>('input[aria-label="默认额度"]');
  const back = () => dom.click(button("返回存储概览"));
  try {
    await dom.type(limit(), "12");
    await back();
    expect(router.state.location.search).toContain("section=quota");
    expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain("尚未保存");
    await dom.click(button("取消"));
    expect(limit()?.value).toBe("12");
    await back();
    await dom.click(button("放弃修改并离开"));
    expect(router.state.location.search).toBe("");
    expect(view.container.querySelector('[aria-label="需要处理"]')?.textContent).toContain(
      "尚未采集完整",
    );
    await dom.click(button("配额策略"));
    expect(limit()?.value).toBe("1");
  } finally {
    await view.unmount();
    router.dispose();
    useAdminStore.setState({ role: previousRole });
    request.mockRestore();
    await restoreDomAfterPendingEvents(dom);
  }
});
