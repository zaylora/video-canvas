import { expect, spyOn, test } from "bun:test";

import type { LifecycleItem, LifecyclePolicy } from "@/api/storage-lifecycle";
import { installDom, restoreDomAfterPendingEvents, type DomEnv } from "@/tests/helpers/dom";

async function typeSearch(dom: DomEnv, input: HTMLInputElement, value: string) {
  await dom.act(async () => {
    input.focus();
    Object.getOwnPropertyDescriptor(dom.win.HTMLInputElement.prototype, "value")?.set?.call(
      input,
      value,
    );
    input.dispatchEvent(
      new dom.win.InputEvent("input", { bubbles: true, inputType: "insertText" }),
    );
  });
}

test("清理检查直接按用户名和实际桶名筛选，查询只使用选中的对象", async () => {
  const dom = await installDom();
  const { LifecycleDialog } = await import("@/pages/admin/storage/lifecycle-dialog");
  const { default: service } = await import("@/utils/requests/service");
  const stale = Promise.withResolvers<void>();
  const get = spyOn(service, "get").mockImplementation(async (path, query) => {
    if (path.endsWith("/policy")) return { ...manualPolicy, mode: "observe" } as never;
    if (path.endsWith("/storages/options"))
      return [{ id: 2, name: "视频归档", bucket: "video-archive" }] as never;
    if (path === "/admin/users" && query?.q === "lan@example.test")
      return { list: [{ id: 17, username: "小岚", email: "lan@example.test" }] } as never;
    if (path === "/admin/users" && query?.q === "旧结果") {
      await stale.promise;
      return { list: [{ id: 18, username: "旧结果" }] } as never;
    }
    return [] as never;
  });
  const view = await dom.mount(<LifecycleDialog open writable initialPanel="preview" />);
  const option = (text: string) =>
    [...document.querySelectorAll('[role="option"]')].find((item) =>
      item.textContent?.includes(text),
    );
  try {
    expect(view.container.textContent).toContain("按规则清理已关闭");
    expect(view.container.textContent).not.toContain("更多筛选");
    const user = view.container.querySelector<HTMLInputElement>('input[aria-label="所属用户"]')!;
    const bucket = view.container.querySelector<HTMLInputElement>('input[aria-label="存储桶"]')!;
    expect(user).not.toBeNull();
    expect(bucket).not.toBeNull();
    await typeSearch(dom, user, "旧结果");
    await dom.flush(350);
    expect(
      get.mock.calls.some(([path, query]) => path === "/admin/users" && query?.q === "旧结果"),
    ).toBe(true);
    await typeSearch(dom, user, "lan@example.test");
    await dom.flush(350);
    expect(option("小岚")?.textContent).toContain("lan@example.test");
    await dom.act(async () => stale.resolve());
    expect(option("旧结果")).toBeUndefined();
    await dom.click(option("小岚"));
    expect(user.value).toBe("小岚");
    await typeSearch(dom, bucket, "video-archive");
    expect(option("视频归档")).toBeDefined();
    await dom.click(option("视频归档"));
    expect(bucket.value).toBe("视频归档");
    const issued = () => get.mock.calls.findLast(([path]) => path.endsWith("/preview"))?.[1];
    expect(issued()).not.toHaveProperty("user_id");
    await dom.click(bucket.form?.querySelector('button[type="submit"]'));
    expect(issued()).toMatchObject({ user_id: "17", storage_id: "2", before: undefined });
  } finally {
    stale.resolve();
    await view.unmount();
    get.mockRestore();
    await restoreDomAfterPendingEvents(dom);
  }
});

test("从账号配额返回时恢复回收页游标，改筛选重新从第一页查询", async () => {
  const dom = await installDom();
  const { LifecycleDialog } = await import("@/pages/admin/storage/lifecycle-dialog");
  const { default: service } = await import("@/utils/requests/service");
  const request = spyOn(service, "get").mockResolvedValue([] as never);
  const view = await dom.mount(
    <LifecycleDialog
      open
      writable
      restoredPosition={{
        view: "items",
        size: 50,
        query: {},
        cursors: [undefined, "9007199254740999"],
      }}
    />,
  );
  const queueQuery = () =>
    request.mock.calls.filter(([path]) => path.endsWith("/items")).at(-1)?.[1];
  try {
    expect(queueQuery()).toEqual({ before: "9007199254740999", state: undefined, limit: 50 });
    const filter = view.container.querySelector<HTMLSelectElement>(
      'select[aria-label="处理状态"]',
    )!;
    await dom.act(async () => {
      filter.value = "failed";
      filter.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(queueQuery()).toEqual({ before: undefined, state: "failed", limit: 50 });
  } finally {
    await view.unmount();
    request.mockRestore();
    dom.restore();
  }
});

test("回收队列按状态向服务端查询", async () => {
  const dom = await installDom();
  const { LifecycleDialog } = await import("@/pages/admin/storage/lifecycle-dialog");
  const { default: service } = await import("@/utils/requests/service");
  const get = spyOn(service, "get").mockImplementation(async () => [] as never);
  const view = await dom.mount(<LifecycleDialog open writable initialPanel="items" />);
  try {
    expect(view.container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe(
      "清理记录",
    );
    const filter = view.container.querySelector<HTMLSelectElement>('select[aria-label="处理状态"]');
    expect(filter).not.toBeNull();
    await dom.act(async () => {
      if (!filter) return;
      filter.value = "failed";
      filter.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(get.mock.calls.at(-1)?.slice(0, 2)).toEqual([
      "/admin/storage-lifecycle/items",
      { before: undefined, state: "failed", limit: 20 },
    ]);
  } finally {
    await view.unmount();
    get.mockRestore();
    dom.restore();
  }
});

test("预演结果放在普通页面流中，每页数量和筛选共同约束后续游标", async () => {
  const dom = await installDom();
  const { LifecycleDialog } = await import("@/pages/admin/storage/lifecycle-dialog");
  const { default: service } = await import("@/utils/requests/service");
  const nextPage = Promise.withResolvers<void>();
  const get = spyOn(service, "get").mockImplementation(async (path, query) => {
    if (!path.endsWith("/preview")) return {} as never;
    if (query?.before) await nextPage.promise;
    const count = query?.before ? 1 : Number(query?.limit ?? 100);
    return Array.from({ length: count }, (_, index) => ({
      asset_id: String(query?.before ? 70 : 100 - index),
      user_id: "17",
      storage_id: "2",
      byte_size: "1024",
      state: "active",
      reason: "referenced",
    })) as never;
  });
  const view = await dom.mount(<LifecycleDialog open writable initialPanel="preview" />);
  const previewQuery = () => get.mock.calls.findLast(([path]) => path.endsWith("/preview"))?.[1];
  const button = (text: string) =>
    [...view.container.querySelectorAll("button")].find((element) => element.textContent === text);
  const selectOption = async (label: string, value: string) => {
    const select = view.container.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`);
    expect(select).not.toBeNull();
    if (!select) return;
    await dom.act(async () => {
      select.value = value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
  };
  try {
    expect(view.container.querySelectorAll('ul[aria-label="清理检查结果"] > li')).toHaveLength(20);
    expect(view.container.querySelector('[role="tablist"]')?.className).not.toContain("overflow-");
    expect(view.container.querySelector('ul[aria-label="清理检查结果"]')?.className).not.toContain(
      "overflow-",
    );
    await selectOption("检查结果", "referenced");
    await dom.click(button("应用筛选"));
    const nextButton = button("下一页");
    nextButton?.focus();
    await dom.click(nextButton);
    expect(nextButton?.getAttribute("aria-disabled")).toBe("true");
    expect(nextButton?.disabled).toBe(false);
    expect(document.activeElement).toBe(nextButton!);
    expect(previewQuery()).toMatchObject({
      before: "81",
      reason: "referenced",
      limit: 20,
    });
    const requests = get.mock.calls.length;
    await dom.click(nextButton);
    expect(get.mock.calls.length).toBe(requests);
    await dom.act(async () => nextPage.resolve());
    expect(document.activeElement).toBe(nextButton!);
    expect(view.container.querySelectorAll('ul[aria-label="清理检查结果"] > li')).toHaveLength(1);
    await selectOption("每页条数", "100");
    expect(previewQuery()).toMatchObject({
      before: undefined,
      reason: "referenced",
      limit: 100,
    });
    await dom.click(button("清除筛选"));
    expect(previewQuery()).toEqual({ before: undefined, limit: 100 });
  } finally {
    nextPage.resolve();
    await view.unmount();
    get.mockRestore();
    dom.restore();
  }
});

test("新策略的存量预检包含试点用户已进回收站的素材", async () => {
  const dom = await installDom();
  const { LifecycleDialog } = await import("@/pages/admin/storage/lifecycle-dialog");
  const { default: service } = await import("@/utils/requests/service");
  const policy: LifecyclePolicy = {
    revision: 3,
    mode: "manual",
    pilot_user_id: "17",
    retention_days: 14,
    recycle_days: 7,
    starts_at: "2026-12-01T00:00:00Z",
    include_existing: true,
  };
  const item: LifecycleItem = {
    asset_id: "9007199254740997",
    user_id: "17",
    storage_id: "2",
    byte_size: "8096",
    state: "trashed",
    reason: "trashed",
    expires_at: null,
    purge_at: "2026-11-30T00:00:00Z",
    attempts: 0,
    existing: true,
  };
  const get = spyOn(service, "get").mockImplementation(
    async (path) =>
      (path.endsWith("/policy")
        ? policy
        : path.endsWith("/stats")
          ? { pending_count: 2, pending_bytes: "16192", failed_count: 0, released_bytes: "0" }
          : [item, { ...item, asset_id: "9007199254740998", user_id: "23" }]) as never,
  );
  const post = spyOn(service, "post").mockImplementation(
    async (path) =>
      (path.endsWith("/confirm")
        ? { applied: 1 }
        : {
            id: "existing-review",
            kind: "existing",
            items: [item],
            expires_at: "2099-01-01T00:00:00Z",
          }) as never,
  );
  const view = await dom.mount(<LifecycleDialog open writable initialPanel="preview" />);
  try {
    const selection = view.container.querySelectorAll(
      'ul[aria-label="清理检查结果"] input[type="checkbox"]',
    );
    expect(selection).toHaveLength(1);
    expect(view.container.textContent).not.toContain("纳入清理范围");
    await dom.click(selection[0]);
    await dom.click(
      [...document.querySelectorAll("button")].find(
        (button) => button.textContent === "纳入清理范围",
      ),
    );
    expect(post.mock.calls[0]?.slice(0, 2)).toEqual([
      "/admin/storage-lifecycle/batches",
      { kind: "existing", ids: [item.asset_id] },
    ]);
    await dom.click(
      [...document.querySelectorAll("button")].find((button) => button.textContent === "确认纳入"),
    );
    expect(post.mock.calls[1]?.[0]).toBe(
      "/admin/storage-lifecycle/batches/existing-review/confirm",
    );
    expect(view.container.textContent).toContain("已纳入清理范围 1 项");
  } finally {
    await view.unmount();
    post.mockRestore();
    get.mockRestore();
    dom.restore();
  }
});

const manualPolicy: LifecyclePolicy = {
  revision: 3,
  mode: "manual",
  pilot_user_id: "17",
  retention_days: 14,
  recycle_days: 7,
  starts_at: "2026-12-01T00:00:00Z",
  include_existing: false,
};
const trashItem: LifecycleItem = {
  asset_id: "9007199254740997",
  user_id: "17",
  storage_id: "2",
  byte_size: "8096",
  state: "trashed",
  expires_at: null,
  purge_at: "2026-11-30T00:00:00Z",
  attempts: 0,
  existing: false,
  can_purge: true,
};

test("已满回收站保留期但服务端判定受保护时，列表与详情不提供删除", async () => {
  const dom = await installDom();
  const { LifecycleDialog } = await import("@/pages/admin/storage/lifecycle-dialog");
  const { default: service } = await import("@/utils/requests/service");
  const { can_purge: _, ...protectedItem } = trashItem;
  const get = spyOn(service, "get").mockImplementation(
    async (path) =>
      (path.endsWith("/policy")
        ? manualPolicy
        : path.endsWith("/stats")
          ? { pending_count: 1, pending_bytes: "8096", failed_count: 0, released_bytes: "0" }
          : path.endsWith("/items")
            ? [protectedItem]
            : []) as never,
  );
  const view = await dom.mount(<LifecycleDialog open writable view="items" />);
  try {
    const list = view.container.querySelector('[aria-label="素材清理记录"]');
    expect(list?.textContent).toContain("当前不能永久删除");
    expect(list?.textContent).not.toContain("回收站保留至");
    expect(list?.querySelector('input[type="checkbox"]')).toBeNull();
    await dom.click(list?.querySelector("button"));
    const detail = document.querySelector('[data-slot="sheet-content"]');
    expect(detail?.textContent).toContain("清理检查");
    expect(
      [...detail!.querySelectorAll("button")].map((button) => button.textContent?.trim()),
    ).not.toContain("永久删除");
  } finally {
    await view.unmount();
    await dom.flush();
    get.mockRestore();
    dom.restore();
  }
});

test.each([
  {
    kind: "delete",
    action: "永久删除",
    confirm: "确认永久删除",
    outcome: "已安排删除",
    item: trashItem,
  },
  {
    kind: "retry",
    action: "重试删除",
    confirm: "确认重试",
    outcome: "已安排重试",
    item: { ...trashItem, state: "deleting" as const, last_error: "delete_failed" },
  },
])(
  "清理详情确认 $action 后显示安排结果，素材仍计入用量",
  async ({ kind, action, confirm, outcome, item }) => {
    const dom = await installDom();
    const { LifecycleDialog } = await import("@/pages/admin/storage/lifecycle-dialog");
    const { default: service } = await import("@/utils/requests/service");
    const get = spyOn(service, "get").mockImplementation(
      async (path) =>
        (path.endsWith("/policy")
          ? manualPolicy
          : path.endsWith("/stats")
            ? { pending_count: 1, pending_bytes: "8096", failed_count: 1, released_bytes: "0" }
            : path.endsWith("/items")
              ? [item]
              : []) as never,
    );
    const post = spyOn(service, "post").mockImplementation(
      async (path) =>
        (path.endsWith("/confirm")
          ? { applied: 1 }
          : {
              id: "cleanup-review",
              kind,
              items: [item],
              expires_at: "2099-01-01T00:00:00Z",
            }) as never,
    );
    const view = await dom.mount(
      <LifecycleDialog open writable storages={[{ id: 2, name: "视频分发桶" }]} />,
    );
    const button = (label: string) =>
      [...document.querySelectorAll("button")].find(
        (element) => element.textContent?.trim() === label,
      );
    try {
      await dom.click(button("查看待重试的删除"));
      expect(get.mock.calls.findLast(([path]) => path.endsWith("/items"))?.[1]).toMatchObject({
        state: "failed",
      });
      await dom.click(button(kind === "delete" ? "查看详情" : "查看并处理"));
      const detail = document.querySelector('[data-slot="sheet-content"]');
      expect(detail?.textContent).toContain("视频分发桶");
      expect(detail?.querySelector("details")?.open).toBe(false);
      expect(detail?.textContent).toContain("排查信息");
      if (kind === "delete") expect(detail?.textContent).toContain("回收站保留至");
      else expect(detail?.textContent).toContain("请检查原存储后重试");
      await dom.click(button(action));
      expect(post.mock.calls).toHaveLength(1);
      expect(post.mock.calls[0]?.slice(0, 2)).toEqual([
        "/admin/storage-lifecycle/batches",
        { kind, ids: [item.asset_id] },
      ]);
      expect(document.querySelector('[data-slot="dialog-content"]')?.textContent).toContain(
        kind === "delete" ? "永久删除无法恢复" : "系统会重新尝试删除",
      );
      await dom.click(button(confirm));
      expect(post.mock.calls[1]?.[0]).toBe(
        "/admin/storage-lifecycle/batches/cleanup-review/confirm",
      );
      expect(view.container.textContent).toContain(`${outcome} 1 项 · 跳过 0 项`);
      expect(view.container.textContent).toContain("1 项仍计入用量");
    } finally {
      await view.unmount();
      await dom.flush();
      get.mockRestore();
      post.mockRestore();
      dom.restore();
    }
  },
);

test("暂停按规则清理须确认，且仍可查看清理检查", async () => {
  const dom = await installDom();
  const { LifecycleDialog } = await import("@/pages/admin/storage/lifecycle-dialog");
  const { default: service } = await import("@/utils/requests/service");
  let policy = manualPolicy;
  const get = spyOn(service, "get").mockImplementation(
    async (path) => (path.endsWith("/policy") ? policy : []) as never,
  );
  const put = spyOn(service, "put").mockImplementation(async () => {
    policy = { ...manualPolicy, mode: "observe" };
    return undefined as never;
  });
  const view = await dom.mount(<LifecycleDialog open writable />);
  const button = (label: string) =>
    [...document.querySelectorAll("button")].find(
      (element) => element.textContent?.trim() === label,
    );
  try {
    await dom.click(button("暂停按规则清理"));
    const dialog = document.querySelector('[data-slot="dialog-content"]');
    expect(dialog?.textContent).toContain("用户自行发起的清理以及已经开始的删除可能继续");
    expect(put).not.toHaveBeenCalled();
    await dom.click(button("确认暂停"));
    expect(put.mock.calls[0]?.slice(0, 2)).toEqual([
      "/admin/storage-lifecycle/policy",
      { ...manualPolicy, mode: "observe" },
    ]);
    expect(view.container.textContent).toContain("按规则清理已关闭");
    await dom.click(button("清理检查"));
    expect(get.mock.calls.some(([path]) => path.endsWith("/preview"))).toBe(true);
  } finally {
    await view.unmount();
    get.mockRestore();
    put.mockRestore();
    await restoreDomAfterPendingEvents(dom);
  }
});

test("历史素材审核开关随规则预览保存，启用删除须确认演练", async () => {
  const dom = await installDom();
  const { LifecycleDialog } = await import("@/pages/admin/storage/lifecycle-dialog");
  const { default: service } = await import("@/utils/requests/service");
  const before = { ...manualPolicy, mode: "observe", pilot_user_id: "0" } as const;
  const after = { ...manualPolicy, revision: 4, include_existing: true };
  let saved = false;
  const get = spyOn(service, "get").mockImplementation(async (path, query) => {
    if (path.endsWith("/policy")) return (saved ? after : before) as never;
    if (path === "/admin/users" && query?.q === "试点")
      return { list: [{ id: 17, username: "试点维护员", email: "pilot@example.test" }] } as never;
    return [] as never;
  });
  const put = spyOn(service, "put").mockImplementation(async () => {
    saved = true;
    return undefined as never;
  });
  const view = await dom.mount(<LifecycleDialog open writable view="rules" />);
  const button = (label: string) =>
    [...document.querySelectorAll("button")].find(
      (element) => element.textContent?.trim() === label,
    );
  try {
    const historySwitch = view.container.querySelector('[role="switch"]');
    expect(historySwitch?.getAttribute("aria-checked")).toBe("false");
    await dom.click(historySwitch);
    expect(historySwitch?.getAttribute("aria-checked")).toBe("true");
    await dom.click(historySwitch);
    expect(historySwitch?.getAttribute("aria-checked")).toBe("false");
    await dom.click(historySwitch);
    const mode = [...view.container.querySelectorAll('input[type="radio"]')].find((input) =>
      input.parentElement?.textContent?.includes("管理员确认后删除"),
    );
    await dom.click(mode);
    expect(button("查看变更并保存")?.disabled).toBe(true);
    const picker = view.container.querySelector<HTMLInputElement>(
      'input[aria-label="规则适用账号"]',
    )!;
    await typeSearch(dom, picker, "试点");
    await dom.flush(350);
    const account = [...document.querySelectorAll('[role="option"]')].find((element) =>
      element.textContent?.includes("试点维护员"),
    );
    await dom.click(account);
    expect(picker.value).toBe("试点维护员");
    await dom.click(button("查看变更并保存"));
    const review = document.querySelector('[data-slot="dialog-content"]');
    expect(review?.textContent).toContain("当前 仅查看检查结果 → 保存后 管理员确认后删除");
    expect(review?.textContent).toContain("当前 未设置 → 保存后 试点维护员");
    expect(review?.textContent).toContain("当前 关闭 → 保存后 允许");
    expect(button("确认保存规则")?.disabled).toBe(true);
    expect(put).not.toHaveBeenCalled();
    await dom.click(review?.querySelector('input[type="checkbox"]'));
    await dom.click(button("确认保存规则"));
    expect(put.mock.calls[0]?.slice(0, 2)).toEqual([
      "/admin/storage-lifecycle/policy",
      { ...manualPolicy, include_existing: true },
    ]);
    expect(view.container.textContent).toContain("规则已保存");
  } finally {
    await view.unmount();
    await dom.flush();
    get.mockRestore();
    put.mockRestore();
    dom.restore();
  }
});

test("个人中心恢复素材时使用精确 ID，待释放容量独立显示", async () => {
  const dom = await installDom();
  const { PersonalStorageLifecycle } = await import("@/pages/profile/storage-lifecycle");
  const { default: service } = await import("@/utils/requests/service");
  const item: LifecycleItem = {
    asset_id: "9007199254740997",
    user_id: "17",
    storage_id: "2",
    byte_size: "8096",
    state: "trashed",
    expires_at: null,
    purge_at: "2030-01-02T08:00:00Z",
    attempts: 0,
    existing: true,
  };
  let restored = false;
  const get = spyOn(service, "get").mockImplementation(
    async (path) =>
      (path.endsWith("/stats")
        ? { pending_count: 1, pending_bytes: "8096", failed_count: 0, released_bytes: "0" }
        : [restored ? { ...item, state: "restored", purge_at: null } : item]) as never,
  );
  const post = spyOn(service, "post").mockImplementation(async () => {
    restored = true;
    return undefined as never;
  });
  const view = await dom.mount(<PersonalStorageLifecycle revision={1} />);
  try {
    expect(view.container.textContent).toContain("待释放 1 项");
    await dom.click(
      [...view.container.querySelectorAll("button")].find(
        (button) => button.textContent === "恢复",
      ),
    );
    expect(post.mock.calls[0]?.slice(0, 2)).toEqual([
      "/me/storage-lifecycle/9007199254740997",
      { action: "restore" },
    ]);
    expect(view.container.textContent).toContain("已恢复");
  } finally {
    await view.unmount();
    post.mockRestore();
    get.mockRestore();
    dom.restore();
  }
});

test("个人回收站确认前不提交永久删除，确认后仍显示待释放容量", async () => {
  const dom = await installDom();
  const { PersonalStorageLifecycle } = await import("@/pages/profile/storage-lifecycle");
  const { default: service } = await import("@/utils/requests/service");
  const item = {
    asset_id: "9007199254740997",
    user_id: "17",
    storage_id: "2",
    byte_size: "8096",
    state: "trashed",
    purge_at: "2030-01-02T08:00:00Z",
    attempts: 0,
    can_purge: true,
  };
  let queued = false;
  const get = spyOn(service, "get").mockImplementation(
    async (path) =>
      (path.endsWith("/stats")
        ? { pending_count: 2, pending_bytes: "16192", failed_count: 0, released_bytes: "0" }
        : [
            queued ? { ...item, state: "deleting", can_purge: false } : item,
            { ...item, asset_id: "9007199254740998", can_purge: false },
          ]) as never,
  );
  const post = spyOn(service, "post").mockImplementation(async () => {
    queued = true;
    return undefined as never;
  });
  const view = await dom.mount(<PersonalStorageLifecycle revision={1} />);
  const buttonsNamed = (text: string) =>
    [...document.querySelectorAll("button")].filter((button) => button.textContent === text);
  try {
    expect(buttonsNamed("永久删除")).toHaveLength(1);
    await dom.click(buttonsNamed("永久删除")[0]);
    expect(post).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("确认对象已删除后释放");
    await dom.click(buttonsNamed("取消")[0]);
    expect(post).not.toHaveBeenCalled();
    await dom.click(buttonsNamed("永久删除")[0]);
    await dom.click(buttonsNamed("确认永久删除")[0]);
    expect(post.mock.calls[0]?.slice(0, 2)).toEqual([
      "/me/storage-lifecycle/9007199254740997",
      { action: "purge" },
    ]);
    expect(view.container.textContent).toContain("待释放 2 项");
    expect(buttonsNamed("永久删除")).toHaveLength(0);
  } finally {
    await view.unmount();
    post.mockRestore();
    get.mockRestore();
    dom.restore();
  }
});
