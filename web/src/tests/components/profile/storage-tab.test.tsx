import { expect, spyOn, test } from "bun:test";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";

import type { CleanupItem } from "@/api/storage-cleanup";
import type { StorageQuota } from "@/api/storage-usage";
import { AppSidebar } from "@/components/home/app-sidebar";
import { PersonalStorageUsageProvider } from "@/components/personal-storage-usage";
import { SidebarProvider } from "@/components/ui/sidebar";
import ProfilePage from "@/pages/profile";
import StorageManagement from "@/pages/storage";
import { useConversationsStore } from "@/store/conversations";
import { useMeStore } from "@/store/me";
import { ApiError } from "@/utils/requests/request";
import service from "@/utils/requests/service";

import { installDom } from "../../helpers/dom";

test("清理流打开回收站后仍可返回原页面", async () => {
  const dom = await installDom();
  const get = spyOn(service, "get").mockImplementation(
    async (path) =>
      (path === "/me/storage-cleanup/trash"
        ? { items: [], total: 0, matched: 0, purgeable_count: 0 }
        : []) as never,
  );
  const view = await dom.mount(
    <MemoryRouter
      initialEntries={[
        {
          pathname: "/storage",
          search: "?view=candidate",
          state: { returnTo: "/work?episode=2#clip", shortage: "2048" },
        },
      ]}
    >
      <PersonalStorageUsageProvider>
        <Routes>
          <Route path="/storage" element={<StorageManagement />} />
          <Route path="/work" element={<LocationProbe />} />
        </Routes>
      </PersonalStorageUsageProvider>
    </MemoryRouter>,
  );
  try {
    const button = (label: string) =>
      [...view.container.querySelectorAll("button")].find((item) => item.textContent === label);
    expect(view.container.textContent).toContain("还差 2 KiB");
    await dom.click(button("回收站"));
    expect(button("释放进度")).toBeUndefined();
    expect(view.container.textContent).toContain("回收站中的素材仍占用空间");
    await dom.click(view.container.querySelector('a[href="/work?episode=2#clip"]'));
    expect(view.container.textContent).toContain("/work?episode=2#clip");
  } finally {
    await view.unmount();
    get.mockRestore();
    dom.restore();
  }
});

function LocationProbe() {
  const { pathname, search, hash } = useLocation();
  return <p>{`${pathname}${search}${hash}`}</p>;
}

test("存储页可直达，刷新失败保留上次用量且可以重试", async () => {
  const dom = await installDom();
  const previousMe = useMeStore.getState();
  previousMe.setMe({
    id: "1",
    username: "creator",
    nickname: "创作者",
    email: "",
    role: "user",
    avatarUrl: null,
    createdAt: "",
    emailVerifiedAt: null,
  });
  const quota: StorageQuota = {
    used_bytes: "7168",
    reserved_bytes: "2048",
    available_bytes: "1024",
    limit_bytes: "10240",
    asset_count: 3,
    unknown_size_count: 0,
    breakdown: {
      categories: [{ kind: "image", used_bytes: "7168", asset_count: 3, unknown_size_count: 0 }],
      external_reference_count: 0,
    },
    policy_id: 1,
    source: "default",
    grant_expires_at: null,
    enforced: true,
  };
  let storageRequests = 0;
  const get = spyOn(service, "get").mockImplementation(async (path) => {
    if (path.endsWith("/stats")) return { pending_count: 0 } as never;
    if (path !== "/me/storage") return [] as never;
    storageRequests++;
    if (storageRequests === 2) throw new Error("offline");
    return (
      storageRequests === 1
        ? quota
        : {
            ...quota,
            used_bytes: "8192",
            reserved_bytes: "0",
            available_bytes: "2048",
            breakdown: {
              categories: [
                { kind: "video", used_bytes: "8192", asset_count: 3, unknown_size_count: 0 },
              ],
              external_reference_count: 0,
            },
          }
    ) as never;
  });
  const view = await dom.mount(
    <MemoryRouter initialEntries={["/storage"]}>
      <PersonalStorageUsageProvider>
        <StorageManagement />
      </PersonalStorageUsageProvider>
    </MemoryRouter>,
  );
  const button = (name: string) =>
    [...view.container.querySelectorAll("button")].find((item) => item.textContent === name);
  const overview = () => view.container.querySelector('section[aria-label="存储用量"]');
  try {
    const tabs = [...view.container.querySelectorAll('[role="tab"]')];
    expect(tabs.map((tab) => tab.textContent)).toEqual(["概览", "清理空间", "回收站"]);
    expect(tabs[0].getAttribute("aria-selected")).toBe("true");
    expect(overview()?.textContent).toContain("已用空间7 KiB");
    expect(overview()?.textContent).toContain("可用空间1 KiB");
    expect(overview()?.querySelector('[role="meter"]')?.getAttribute("aria-valuenow")).toBe("90");
    expect(overview()?.querySelector("details")).toBeNull();
    expect(overview()?.querySelector("thead")?.textContent).toContain("占总空间");
    expect(
      Array.from(overview()?.querySelectorAll("tbody tr") ?? [], (row) => row.textContent),
    ).toEqual(["图片3 件7 KiB70%", "任务暂占2 KiB20%", "可用空间1 KiB10%"]);
    expect(
      Array.from(
        overview()?.querySelectorAll<HTMLElement>("[data-storage-segment]") ?? [],
        (segment) => [segment.dataset.storageSegment, segment.style.width],
      ),
    ).toEqual([
      ["image", "70%"],
      ["reserved", "20%"],
      ["free", "10%"],
    ]);
    expect(view.container.textContent).not.toContain("空间构成");
    expect(view.container.querySelector('section[aria-label="空间清理"]')).toBeNull();
    expect(view.container.querySelector("tbody tr")?.textContent).toContain("图片");
    expect(view.container.textContent).not.toContain("占用最多的素材");
    expect(get.mock.calls.some(([path]) => path === "/me/storage/assets")).toBe(false);
    expect(get.mock.calls.some(([path]) => path === "/me/storage-cleanup/items")).toBe(false);

    await dom.click(button("刷新"));
    expect(overview()?.textContent).toContain("刷新失败");
    expect(overview()?.textContent).toContain("已用空间7 KiB");
    expect(view.container.querySelector("tbody tr")?.textContent).toContain("图片");

    await dom.click(button("重试"));
    expect(overview()?.textContent).toContain("已用空间8 KiB");
    expect(view.container.querySelector("tbody tr")?.textContent).toContain("视频");
    expect(overview()?.textContent).not.toContain("刷新失败");
  } finally {
    await view.unmount();
    get.mockRestore();
    useMeStore.setState(previousMe);
    dom.restore();
  }
});

test("从账号上方的管理空间进入独立页面并完成回收和恢复", async () => {
  const dom = await installDom();
  const matchMedia = dom.win.matchMedia;
  dom.win.matchMedia = (query) =>
    Object.assign(matchMedia(query), { addEventListener: () => {}, removeEventListener: () => {} });
  const conversations = useConversationsStore.getState();
  const item: CleanupItem = {
    asset_id: "9007199254740993",
    file_name: "原片.mov",
    kind: "video",
    source: "upload",
    byte_size: "4096",
    state: "active",
    reason: "candidate",
    created_at: "2026-12-04T00:00:00Z",
    purge_at: null,
    deleted_at: null,
    weak_count: 1,
    can_purge: true,
    can_retry: false,
  };
  let trashed = false;
  let removal: "deleting" | "deleted" | undefined;
  let usedBytes = "4096";
  let previewAction: "trash" | "purge" = "trash";
  let confirmationRequests = 0;
  const get = spyOn(service, "get").mockImplementation(async (path, params) => {
    if (path === "/me/storage") {
      return {
        used_bytes: usedBytes,
        reserved_bytes: "0",
        limit_bytes: "8192",
        asset_count: 1,
        unknown_size_count: 0,
        breakdown: {
          categories: [
            { kind: "video", used_bytes: usedBytes, asset_count: 1, unknown_size_count: 0 },
          ],
          external_reference_count: 0,
        },
      } as never;
    }
    if (path === "/me/storage-cleanup/summary") {
      return { candidate_count: trashed ? 0 : 1, candidate_bytes: trashed ? "0" : "4096" } as never;
    }
    if (path === "/me/storage-cleanup/trash") {
      const items =
        trashed || removal === "deleting"
          ? [
              {
                id: item.asset_id,
                title: item.file_name,
                kind: item.kind,
                original_location: "个人资产库 / 粗剪",
                byte_size: item.byte_size,
                trashed_at: item.created_at,
                recovery_until: "2026-12-11T00:00:00Z",
                can_purge: trashed,
                can_restore: trashed,
                state: trashed ? "trashed" : "deleting",
              },
            ]
          : [];
      return {
        items,
        total: items.length,
        matched: items.length,
        purgeable_count: trashed ? 1 : 0,
      } as never;
    }
    if (path === "/me/storage-cleanup/trash/previews/preview") {
      return {
        total: 1,
        project_count: 0,
        pending_count: removal === "deleted" ? 0 : 1,
        released_count: removal === "deleted" ? 1 : 0,
        released_bytes: removal === "deleted" ? "4096" : "0",
      } as never;
    }
    if (path === "/me/storage-lifecycle/stats") {
      return { pending_count: trashed ? 1 : 0, pending_bytes: trashed ? "4096" : "0" } as never;
    }
    if (path !== "/me/storage-cleanup/items") return null as never;
    if (params?.view === "candidate") return (trashed || removal ? [] : [item]) as never;
    if (params?.view === "trash" && trashed) {
      return [{ ...item, state: "trashed", purge_at: "2026-12-11T00:00:00Z" }] as never;
    }
    if (params?.view === "record" && removal) return [{ ...item, state: removal }] as never;
    return [] as never;
  });
  const post = spyOn(service, "post").mockImplementation(async (path, body) => {
    if (path === "/me/storage-cleanup/trash/previews") {
      previewAction = "purge";
      return {
        id: "preview",
        items: [{ ...item, original_location: "个人资产库 / 粗剪" }],
        all_clearable: true,
      } as never;
    }
    if (path === "/me/storage-cleanup/previews") {
      previewAction = (body as { action: typeof previewAction }).action;
      return { id: "preview", items: [item] } as never;
    }
    if (path === "/me/storage-cleanup/previews/preview/confirm") {
      if (++confirmationRequests === 1) throw new ApiError("素材状态已变化", 40022, 409);
      if (previewAction === "purge") {
        if (confirmationRequests === 4) throw new Error("connection lost");
        trashed = false;
        removal = "deleting";
      } else {
        trashed = true;
      }
      return { applied: 1 } as never;
    }
    if (path === `/me/storage-lifecycle/${item.asset_id}`) trashed = false;
    return null as never;
  });
  const view = await dom.mount(
    <MemoryRouter initialEntries={["/profile?tab=profile"]}>
      <PersonalStorageUsageProvider>
        <SidebarProvider>
          <AppSidebar />
          <Routes>
            <Route path="/profile" element={<ProfilePage />} />
            <Route path="/storage" element={<StorageManagement />} />
          </Routes>
        </SidebarProvider>
      </PersonalStorageUsageProvider>
    </MemoryRouter>,
  );
  const button = (name: string) =>
    [...dom.win.document.querySelectorAll("button")].find(
      (element) => element.textContent === name,
    );
  try {
    const footer = view.container.querySelector('[data-slot="sidebar-footer"]');
    const link = footer?.querySelector('a[href="/storage"][aria-label="我的空间"]');
    const account = footer?.querySelector('[data-slot="nav-user"]');
    expect(account && link?.compareDocumentPosition(account)).toBe(
      dom.win.Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(view.container.querySelector('section[aria-label="存储用量"]')).toBeNull();
    expect(view.container.textContent).not.toContain("接收副本权限");
    expect(button("存储")).toBeUndefined();
    expect(link?.textContent).toContain("4 KiB / 8 KiB");
    expect(link?.textContent).not.toContain("视频");
    expect(link?.querySelector<HTMLElement>('[data-storage-segment="video"]')?.style.width).toBe(
      "50%",
    );
    await dom.click(link);
    expect(link?.getAttribute("aria-current")).toBe("page");
    expect(view.container.querySelector("h1")?.textContent).toBe("我的空间");
    expect(view.container.querySelector('section[aria-label="存储用量"]')?.textContent).toContain(
      "已用空间4 KiB",
    );
    expect(get.mock.calls.filter(([path]) => path === "/me/storage")).toHaveLength(1);
    usedBytes = "2048";
    await dom.act(async () => {
      Object.defineProperty(dom.win.document, "hidden", { configurable: true, value: false });
      dom.win.document.dispatchEvent(new dom.win.Event("visibilitychange"));
    });
    expect(link?.textContent).toContain("2 KiB / 8 KiB");
    await dom.click(button("清理空间"));
    expect(button("清理空间")?.getAttribute("aria-selected")).toBe("true");
    expect(view.container.querySelector('section[aria-label="我的空间"]')?.textContent).toContain(
      "原片.mov",
    );
    await dom.click(view.container.querySelector('[aria-label="选择 原片.mov"]'));
    expect(button("永久删除")).toBeUndefined();
    await dom.click(button("移入回收站"));
    const review = dom.win.document.querySelector('[role="alertdialog"]');
    expect(review?.textContent).toContain("原片.mov");
    expect(review?.textContent).toContain("4 KiB");
    expect(review?.textContent).toContain("涉及素材库归档");
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0]?.[1]).toEqual({ action: "trash", ids: [item.asset_id] });
    await dom.click(button("确认移入"));
    expect(button("确认移入")).toBeUndefined();
    expect(view.container.textContent).toContain("素材状态已变化，请重新核对后再提交。");
    expect(
      view.container.querySelector<HTMLInputElement>('[aria-label="选择 原片.mov"]')?.checked,
    ).toBe(false);
    await dom.click(view.container.querySelector('[aria-label="选择 原片.mov"]'));
    await dom.click(button("移入回收站"));
    await dom.click(button("确认移入"));
    expect(view.container.textContent).toContain("已将 1 项素材移入回收站");
    await dom.click(button("回收站"));
    expect(button("回收站")?.getAttribute("aria-selected")).toBe("true");
    expect(
      [...view.container.querySelectorAll("summary")].some((summary) =>
        summary.textContent?.includes("空间释放记录"),
      ),
    ).toBe(false);
    expect(view.container.textContent).toContain("前可恢复");
    expect(view.container.textContent).toContain("个人资产库 / 粗剪");
    await dom.click(button("恢复"));
    expect(post.mock.calls.at(-1)?.slice(0, 2)).toEqual([
      `/me/storage-lifecycle/${item.asset_id}`,
      { action: "restore" },
    ]);
    expect(view.container.textContent).toContain("素材已恢复");
    expect(view.container.textContent).toContain("回收站为空");

    usedBytes = "4096";
    await dom.click(button("清理空间"));
    await dom.click(view.container.querySelector('[aria-label="选择 原片.mov"]'));
    await dom.click(button("移入回收站"));
    await dom.click(button("确认移入"));
    await dom.click(button("回收站"));
    await dom.click(button("清空回收站"));
    expect(dom.win.document.querySelector('[role="alertdialog"]')?.textContent).toContain(
      "个人资产库 / 粗剪",
    );
    await dom.click(button("取消"));
    expect(confirmationRequests).toBe(3);
    await dom.click(button("永久删除"));
    await dom.click(button("确认永久删除"));
    expect(dom.win.document.querySelector('[role="alertdialog"]')?.textContent).toContain(
      "无法完成操作",
    );
    expect(button("确认永久删除")?.disabled).toBe(false);
    await dom.click(button("确认永久删除"));
    expect(link?.textContent).toContain("4 KiB / 8 KiB");
    expect(view.container.textContent).toContain("正在删除");
    removal = "deleted";
    usedBytes = "0";
    await dom.click(button("刷新回收站"));
    expect(view.container.textContent).toContain("实际释放");
    expect(view.container.textContent).not.toContain("正在删除");
    expect(link?.textContent).toContain("0 B / 8 KiB");
  } finally {
    await view.unmount();
    useConversationsStore.setState(conversations);
    post.mockRestore();
    get.mockRestore();
    dom.restore();
  }
});

test("旧版个人中心清理链接保留回收站和素材筛选", async () => {
  const dom = await installDom();
  const get = spyOn(service, "get").mockResolvedValue(null as never);
  function Destination() {
    const { pathname, search } = useLocation();
    return <p>{pathname + search}</p>;
  }
  const view = await dom.mount(
    <MemoryRouter initialEntries={["/profile?tab=storage&manage=1&view=trash&asset=123"]}>
      <Routes>
        <Route path="/profile" element={<ProfilePage />} />
        <Route path="/storage" element={<Destination />} />
      </Routes>
    </MemoryRouter>,
  );
  try {
    expect(view.container.textContent).toBe("/storage?view=trash&asset=123");
  } finally {
    await view.unmount();
    get.mockRestore();
    dom.restore();
  }
});
