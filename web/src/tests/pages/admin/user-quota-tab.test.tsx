import { expect, spyOn, test } from "bun:test";
import { MemoryRouter } from "react-router";

import type { QuotaAccount, QuotaPolicy } from "@/api/storage-quota";
import { installDom, restoreDomAfterPendingEvents } from "@/tests/helpers/dom";

const account: QuotaAccount = {
  entitlement: {
    revision: 1,
    plan_key: "",
    override_bytes: null,
    grant_bytes: "0",
    grant_expires_at: null,
  },
  quota: {
    policy_id: 1,
    source: "default",
    limit_bytes: "10240",
    used_bytes: "7168",
    reserved_bytes: "2048",
    available_bytes: "1024",
    asset_count: 3,
    unknown_size_count: 0,
    grant_expires_at: null,
    enforced: true,
    checked_at: "2026-12-04T01:00:00Z",
    breakdown: {
      categories: [
        { kind: "image", used_bytes: "5120", asset_count: 2, unknown_size_count: 0 },
        { kind: "video", used_bytes: "2048", asset_count: 1, unknown_size_count: 0 },
      ],
      external_reference_count: 0,
    },
  },
};

const policy: QuotaPolicy = {
  id: 1,
  state: "published",
  base_id: 0,
  default_bytes: "10240",
  plans: {},
  actor_id: 1,
  reason: "初始策略",
  effective_at: null,
};

test("用户存储配置合并配额和分类展示，按总空间计算各类占比", async () => {
  const dom = await installDom();
  const { UserQuotaTab } = await import("@/pages/admin/users/user-quota-tab");
  const { default: service } = await import("@/utils/requests/service");
  const get = spyOn(service, "get").mockImplementation(async (path) => {
    if (path === "/admin/users/42/storage") return account as never;
    if (path === "/admin/storage-policies") return { active: policy } as never;
    return [] as never;
  });
  const view = await dom.mount(
    <MemoryRouter>
      <UserQuotaTab userId={42} />
    </MemoryRouter>,
  );
  try {
    const overview = view.container.querySelector('section[aria-label="存储用量"]');
    expect(overview?.textContent).toContain("已用空间7 KiB");
    expect(overview?.textContent).toContain("可用空间1 KiB");
    expect(overview?.textContent).toContain("总空间 10 KiB");
    expect(overview?.textContent).toContain("全站默认");
    expect(overview?.querySelector("a")?.getAttribute("href")).toContain("reconcileUser=42");
    expect(overview?.textContent).toContain("统计于");
    expect(overview?.textContent).toContain("该账号的存储空间即将用满");
    expect(overview?.querySelector("thead")?.textContent).toContain("占总空间");
    expect(overview?.querySelector('[role="meter"]')?.getAttribute("aria-valuenow")).toBe("90");
    expect(
      Array.from(overview?.querySelectorAll("tbody tr") ?? [], (row) => row.textContent),
    ).toEqual(["图片2 件5 KiB50%", "视频1 件2 KiB20%", "任务暂占2 KiB20%", "可用空间1 KiB10%"]);
    expect(view.container.textContent).not.toContain("空间构成");
    expect(view.container.textContent).toContain("核对配额变更");
    expect(view.container.textContent).not.toContain("管理员授权");
  } finally {
    await view.unmount();
    get.mockRestore();
    await restoreDomAfterPendingEvents(dom);
  }
});

test("配额只在确认后写入，冲突后重新获取策略和账号版本", async () => {
  const dom = await installDom();
  const { UserQuotaTab } = await import("@/pages/admin/users/user-quota-tab");
  const { default: service } = await import("@/utils/requests/service");
  const { ApiError } = await import("@/utils/requests/request");
  let latest = account;
  let activePolicy = policy;
  const get = spyOn(service, "get").mockImplementation(async (path) => {
    if (path === "/admin/users/42/storage") return latest as never;
    if (path === "/admin/storage-policies") return { active: activePolicy } as never;
    return [] as never;
  });
  const put = spyOn(service, "put").mockImplementationOnce(async () => {
    activePolicy = { ...policy, id: 2 };
    latest = {
      entitlement: { ...account.entitlement, revision: 2 },
      quota: { ...account.quota, policy_id: 2 },
    };
    throw new ApiError("配额冲突", "HTTP_409", 409);
  });
  const view = await dom.mount(
    <MemoryRouter>
      <UserQuotaTab userId={42} />
    </MemoryRouter>,
  );
  const button = (label: string) =>
    [...document.querySelectorAll("button")].find((item) => item.textContent?.trim() === label);
  const fill = async () => {
    const edit = (label: string) =>
      [...view.container.querySelectorAll("label")]
        .find((item) => item.textContent?.trim() === label)
        ?.querySelector("input");
    await dom.type(edit("单独配额（GiB）"), "1");
    await dom.type(edit("调整原因"), "排查容量不足");
    await dom.click(button("核对配额变更"));
  };
  try {
    await fill();
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("预计额度1 GiB");
    expect(put).not.toHaveBeenCalled();
    await dom.click(button("返回修改"));
    expect(put).not.toHaveBeenCalled();
    await dom.click(button("核对配额变更"));
    await dom.click(button("确认调整"));
    expect(put.mock.calls[0]?.[1]).toMatchObject({ revision: 1, expected_policy_id: 1 });
    expect(get.mock.calls.filter(([path]) => path === "/admin/users/42/storage")).toHaveLength(2);
    expect(view.container.textContent).toContain("配额状态已变化，请核对最新信息后再提交");
    expect(button("核对配额变更")?.disabled).toBe(true);
  } finally {
    await view.unmount();
    put.mockRestore();
    get.mockRestore();
    await restoreDomAfterPendingEvents(dom);
  }
});
