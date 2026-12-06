import { expect, spyOn, test } from "bun:test";

import type {
  StorageInstanceObservation,
  StorageOperationsOverview,
} from "@/api/admin/storage/operations.d";
import { installDom, restoreDomAfterPendingEvents } from "@/tests/helpers/dom";

test("实例应用区分待同步与过期上报，刷新时保留上次观测", async () => {
  const dom = await installDom();
  const { createMemoryRouter, RouterProvider } = await import("react-router");
  const { default: StoragePage } = await import("@/pages/admin/storage");
  const { default: service } = await import("@/utils/requests/service");
  const overview: StorageOperationsOverview = {
    default_id: 2,
    previous_id: 1,
    revision: 3,
    switched_at: null,
    checked_at: "2026-12-04T01:20:30Z",
    buckets: [],
    instances: [
      {
        id: "current",
        hostname: "current-host",
        worker: false,
        storage_id: 2,
        revision: 3,
        observed_at: "2026-12-04T01:20:25Z",
      },
      {
        id: "waiting",
        hostname: "waiting-host",
        worker: true,
        storage_id: 1,
        revision: 3,
        observed_at: "2026-12-04T01:20:24Z",
      },
      {
        id: "expired",
        hostname: "expired-host",
        worker: false,
        storage_id: 2,
        revision: 3,
        observed_at: "2026-12-04T01:19:00Z",
      },
    ],
  };
  const pending = Promise.withResolvers<StorageOperationsOverview>();
  let requests = 0;
  const get = spyOn(service, "get").mockImplementation(async (path) => {
    if (path.endsWith("/storages/overview"))
      return (++requests === 1 ? overview : await pending.promise) as never;
    if (path.endsWith("/storages"))
      return {
        list: [],
        total: 0,
        default: { id: 2, name: "当前桶", provider: "s3", version: 1 },
      } as never;
    return [] as never;
  });
  const router = createMemoryRouter(
    [{ path: "/admin/settings/storage", element: <StoragePage /> }],
    {
      initialEntries: ["/admin/settings/storage?section=buckets&bucketView=instances"],
    },
  );
  const view = await dom.mount(<RouterProvider router={router} />);
  try {
    const current = view.container.querySelector('[aria-label="云存储列表"] [data-storage-id="2"]');
    expect(current).toBe(document.activeElement);
    expect(current?.textContent).toContain("还有 1 个服务未切换");
    expect(current?.textContent).toContain("未检测");
    const active = view.container.querySelector('[aria-label="近期有更新的服务"]');
    const rows = [...(active?.querySelectorAll("li") ?? [])];
    expect(view.container.textContent).not.toContain("expired-host");
    expect(rows[0]?.textContent).not.toContain("waiting-host");
    expect(rows[0]?.textContent).toContain("待同步");
    expect(rows[1]?.textContent).toContain("已同步");
    await dom.click(rows[0]?.querySelector("button"));
    expect(rows[0]?.textContent).toContain("waiting-host");
    expect(rows[0]?.textContent).toContain("实例标识");
    const refresh = [...view.container.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "刷新" && !button.closest("[hidden]"),
    );
    await dom.click(refresh);
    expect(view.container.textContent).toContain("正在刷新");
    expect(view.container.textContent).toContain("waiting-host");
    await dom.act(async () => pending.reject(new Error("offline")));
    expect(view.container.textContent).toContain("显示上次采集结果");
    expect(view.container.textContent).toContain("waiting-host");
  } finally {
    pending.resolve(overview);
    await view.unmount();
    router.dispose();
    get.mockRestore();
    await restoreDomAfterPendingEvents(dom);
  }
});

test("近期和过期记录各自按十条分页，切换时只显示一个列表", async () => {
  const dom = await installDom();
  const storage = await import("@/pages/admin/storage/storage-instances-panel");
  const observations = (prefix: string, observedAt: string): StorageInstanceObservation[] =>
    Array.from({ length: 12 }, (_, index) => ({
      id: `${prefix}-${index}`,
      hostname: `${prefix}-host-${index}`,
      worker: false,
      storage_id: 2,
      revision: 3,
      observed_at: observedAt,
    }));
  const view = await dom.mount(
    <storage.StorageInstancesPanel
      overview={{
        default_id: 2,
        previous_id: 0,
        revision: 3,
        switched_at: null,
        checked_at: "2026-12-04T01:20:30Z",
        buckets: [],
        instances: [
          ...observations("recent", "2026-12-04T01:20:25Z"),
          ...observations("expired", "2026-12-04T01:19:00Z"),
        ],
      }}
      loading={false}
      failed={false}
      initiallyOpen
    />,
  );
  const button = (label: string) =>
    [...view.container.querySelectorAll("button")].find((element) => element.textContent === label);
  const list = (label: string) => view.container.querySelector(`ul[aria-label="${label}"]`);
  try {
    expect(button("查看历史记录（12）")).toBeDefined();
    expect(list("近期有更新的服务")?.children).toHaveLength(10);
    expect(list("暂无法确认的记录")).toBeNull();
    await dom.click(button("下一页"));
    expect(list("近期有更新的服务")?.children).toHaveLength(2);
    await dom.click(button("查看历史记录（12）"));
    expect(list("近期有更新的服务")).toBeNull();
    expect(list("暂无法确认的记录")?.children).toHaveLength(10);
    expect(view.container.textContent).toContain("超过 30 秒未更新");
    await dom.click(button("下一页"));
    const history = list("暂无法确认的记录");
    expect(history?.children).toHaveLength(2);
    expect(history?.querySelector("li")?.textContent).toContain("暂无法确认");
    expect(history?.querySelector("time")?.textContent).toContain("最后更新于");
    expect(history?.textContent).not.toContain("expired-host-10");
    await dom.click(history?.querySelector("button"));
    expect(history?.textContent).toContain("expired-host-10");
    expect(history?.textContent).toContain("最后记录的写入桶");
    expect(history?.textContent).toContain("最后记录的版本 / 当前配置版本");
    expect(history?.textContent).not.toContain("上报");
    await dom.click(button("返回服务状态"));
    expect(list("暂无法确认的记录")).toBeNull();
    expect(list("近期有更新的服务")?.children).toHaveLength(10);
  } finally {
    await view.unmount();
    await restoreDomAfterPendingEvents(dom);
  }
});
