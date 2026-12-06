import { expect, spyOn, test } from "bun:test";

import type { QuotaPolicy, QuotaPreview } from "@/api/storage-quota";
import { installDom } from "@/tests/helpers/dom";

test("筛选配额审计后从第一页查询，翻页仍携带动作条件", async () => {
  const dom = await installDom();
  const { QuotaAuditLog } = await import("@/pages/admin/storage/quota-audit");
  const { default: service } = await import("@/utils/requests/service");
  const load = spyOn(service, "get").mockImplementation(async (_path, query) => {
    const records = Array.from({ length: query?.before_id ? 1 : 50 }, (_, index) => ({
      id: query?.before_id ? 49 : 99 - index,
      action: query?.action ?? "draft",
      actor_id: 17,
      created_at: "2026-12-03T00:00:00Z",
    }));
    return records as never;
  });
  const view = await dom.mount(<QuotaAuditLog revision={0} />);
  try {
    const select = view.container.querySelector<HTMLSelectElement>('select[aria-label="操作类型"]');
    expect(select).not.toBeNull();
    await dom.act(async () => {
      if (!select) return;
      select.value = "publish";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(load.mock.calls.at(-1)?.[1]).toMatchObject({ action: "publish", before_id: undefined });
    await dom.click(
      [...view.container.querySelectorAll("button")].find(
        (button) => button.textContent === "下一页",
      ),
    );
    expect(load.mock.calls.at(-1)?.[1]).toMatchObject({ action: "publish", before_id: 50 });
    expect(view.container.textContent).toContain("第 2 页");
  } finally {
    await view.unmount();
    load.mockRestore();
    dom.restore();
  }
});

test("策略草稿在历史和审计页签之间保留，历史逐页替换", async () => {
  const dom = await installDom();
  const { QuotaPolicyDialog } = await import("@/pages/admin/storage/quota-policy-dialog");
  const { default: service } = await import("@/utils/requests/service");
  const active: QuotaPolicy = {
    id: 100,
    state: "published",
    base_id: 0,
    default_bytes: null,
    plans: {},
    actor_id: 17,
    reason: "initial",
    effective_at: null,
  };
  const history = Array.from({ length: 25 }, (_, index) => ({
    ...active,
    id: 100 - index,
    default_bytes: index ? "2147483648" : active.default_bytes,
  }));
  const load = spyOn(service, "get").mockImplementation(async (path, query) => {
    if (path === "/admin/storage-policies/history") {
      return (query ? history.slice(20) : history.slice(0, 20)) as never;
    }
    return (path === "/admin/storage-audit" ? [] : { active, history }) as never;
  });
  const view = await dom.mount(<QuotaPolicyDialog open writable />);
  const button = (label: string) =>
    [...document.querySelectorAll("button")].find((entry) => entry.textContent === label);
  try {
    await dom.click(button("设定上限"));
    const limit = () => document.querySelector<HTMLInputElement>('input[aria-label="默认额度"]');
    await dom.type(limit(), "12");
    await dom.click(button("历史版本"));
    expect(document.body.textContent).toContain("版本 99");
    expect(document.body.textContent).not.toContain("版本 76");
    const historical = [...document.querySelectorAll("article")].find(
      (entry) => entry.querySelector("h3")?.textContent === "版本 99",
    );
    await dom.click(historical?.querySelector("button"));
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("2 GiB");
    await dom.click(button("载入到编辑区"));
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "载入将替换当前未保存的修改",
    );
    await dom.click(button("保留当前编辑"));
    await dom.click(button("关闭"));
    await dom.click(button("下一页"));
    expect(document.body.textContent).not.toContain("版本 99");
    expect(document.body.textContent).toContain("版本 76");
    await dom.click(button("操作记录"));
    await dom.click(button("策略配置"));
    expect(limit()?.value).toBe("12");
  } finally {
    await view.unmount();
    await dom.flush();
    load.mockRestore();
    dom.restore();
  }
});

test("发布使用预览凭证和独立原因，取消计划保留尚未保存的编辑", async () => {
  const dom = await installDom();
  const { QuotaPolicyDialog } = await import("@/pages/admin/storage/quota-policy-dialog");
  const { default: service } = await import("@/utils/requests/service");
  const active: QuotaPolicy = {
    id: 1,
    state: "published",
    base_id: 0,
    default_bytes: "1073741824",
    plans: {},
    actor_id: 17,
    reason: "initial",
    effective_at: null,
  };
  const draft = { ...active, id: 2, base_id: 1, reason: "保存时的原因" };
  const expiry = new Date(Date.now() + 300_000).toISOString();
  const when = new Date(Date.now() + 86_400_000);
  const localTime = new Date(when.getTime() - when.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 16);
  const effectiveAt = new Date(localTime).toISOString();
  const load = spyOn(service, "get").mockResolvedValue({ active, draft, history: [] } as never);
  const submit = spyOn(service, "post").mockImplementation(async (path) => {
    if (path.endsWith("/preview"))
      return {
        id: "token",
        expires_at: expiry,
        effective_at: effectiveAt,
        affected: 5,
        newly_over_limit: 1,
        with_in_flight: 2,
      } as never;
    if (path.endsWith("/publish")) return { ...draft, effective_at: effectiveAt } as never;
    return undefined as never;
  });
  const view = await dom.mount(<QuotaPolicyDialog open writable />);
  const click = (label: string) =>
    dom.click(
      [...document.querySelectorAll("button")].find((entry) => entry.textContent === label),
    );
  try {
    await click("预览影响");
    await click("定时生效");
    await dom.type(document.querySelector('input[type="datetime-local"]'), localTime);
    await click("计算影响");
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "受影响且有在途预留2 人",
    );
    await dom.type(document.querySelector('input[name="reason"]'), "定时发布的原因");
    await click("确认发布");
    expect(submit.mock.calls[1]?.slice(0, 2)).toEqual([
      "/admin/storage-policies/publish",
      { draft_id: 2, preview_id: "token", reason: "定时发布的原因" },
    ]);
    await dom.type(document.querySelector('input[aria-label="默认额度"]'), "42");
    await click("取消定时发布");
    expect(document.querySelector<HTMLInputElement>('input[name="reason"]')?.value).toBe("");
    await dom.type(document.querySelector('input[name="reason"]'), "取消原因");
    await click("确认取消计划");
    expect(submit.mock.calls[2]?.slice(0, 2)).toEqual([
      "/admin/storage-policies/2/cancel",
      { reason: "取消原因" },
    ]);
    expect(document.querySelector<HTMLInputElement>('input[aria-label="默认额度"]')?.value).toBe(
      "42",
    );
    expect(view.container.textContent).toContain("暂无待生效计划");
  } finally {
    await view.unmount();
    await dom.flush();
    submit.mockRestore();
    load.mockRestore();
    dom.restore();
  }
});

test("修改生效时间后丢弃旧请求返回的预览", async () => {
  const dom = await installDom();
  const { QuotaPolicyDialog } = await import("@/pages/admin/storage/quota-policy-dialog");
  const { default: service } = await import("@/utils/requests/service");
  const active: QuotaPolicy = {
    id: 1,
    state: "published",
    base_id: 0,
    default_bytes: null,
    plans: {},
    actor_id: 17,
    reason: "initial",
    effective_at: null,
  };
  const draft = { ...active, id: 2, base_id: 1, state: "draft" };
  const pending = Promise.withResolvers<QuotaPreview>();
  const load = spyOn(service, "get").mockResolvedValue({ active, draft, history: [] } as never);
  const submit = spyOn(service, "post").mockImplementation(
    async () => (await pending.promise) as never,
  );
  const view = await dom.mount(<QuotaPolicyDialog open writable />);
  const button = (label: string) =>
    [...document.querySelectorAll("button")].find((element) => element.textContent === label);
  try {
    await dom.click(button("预览影响"));
    await dom.click(button("计算影响"));
    expect(submit.mock.calls[0]?.slice(0, 2)).toEqual([
      "/admin/storage-policies/preview",
      { draft_id: 2, effective_at: null },
    ]);
    await dom.click(button("定时生效"));
    const time = document.querySelector('input[type="datetime-local"]');
    await dom.type(time, "2030-01-02T09:00");
    expect(button("正在计算")?.disabled).toBe(true);
    await dom.click(button("正在计算"));
    expect(submit).toHaveBeenCalledTimes(1);
    await dom.act(() =>
      pending.resolve({
        id: "old-preview",
        effective_at: null,
        expires_at: "2030-01-01T09:00:00Z",
        affected: 1,
        newly_over_limit: 0,
        with_in_flight: 0,
      }),
    );
    expect(Boolean(button("确认发布"))).toBe(false);
    expect(button("计算影响")?.disabled).toBe(false);
  } finally {
    await view.unmount();
    submit.mockRestore();
    load.mockRestore();
    dom.restore();
  }
});

test("套餐侧栏先应用到编辑区，0 GiB 能保存为有效限额", async () => {
  const dom = await installDom();
  const { QuotaPolicyDialog } = await import("@/pages/admin/storage/quota-policy-dialog");
  const { default: service } = await import("@/utils/requests/service");
  const active: QuotaPolicy = {
    id: 1,
    state: "published",
    base_id: 0,
    default_bytes: null,
    plans: { studio: { name: "工作室版", bytes: "2048", archived: true } },
    actor_id: 17,
    reason: "initial",
    effective_at: null,
  };
  const load = spyOn(service, "get").mockResolvedValue({ active, history: [] } as never);
  const plans = {
    "trial-01_a": { name: "试用套餐", bytes: "0", archived: false },
    studio: { name: "工作室高级版", bytes: "2048", archived: true },
  };
  const save = spyOn(service, "put").mockResolvedValue({
    ...active,
    id: 2,
    state: "draft",
    base_id: 1,
    plans,
  } as never);
  const view = await dom.mount(<QuotaPolicyDialog open writable />);
  const click = (text: string) =>
    dom.click([...document.querySelectorAll("button")].find((entry) => entry.textContent === text));
  try {
    expect(view.container.textContent).toContain("2 KiB");
    await click("添加套餐");
    const field = document.querySelector<HTMLInputElement>('input[name="key"]');
    expect(document.querySelector('[role="dialog"] form input')?.getAttribute("name")).toBe("key");
    expect(field?.labels?.[0]?.textContent).toBe("套餐代码");
    expect(field?.placeholder).toBe("例如 studio");
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("保存草稿后不可修改");
    await dom.type(document.querySelector('input[name="name"]'), "试用套餐");
    await dom.type(document.querySelector('input[name="limit"]'), "0");
    for (const [code, message] of [
      ["", "请输入套餐代码"],
      ["Studio", "仅支持小写英文字母"],
      ["studio plan", "仅支持小写英文字母"],
      [" trial ", "仅支持小写英文字母"],
      ["工作室", "仅支持小写英文字母"],
      ["a".repeat(65), "最多 64 个字符"],
      ["studio", "套餐代码已存在"],
    ]) {
      await dom.type(field, code);
      await click("添加到编辑区");
      expect(document.activeElement?.getAttribute("name")).toBe("key");
      expect(field?.getAttribute("aria-invalid")).toBe("true");
      const descriptions = field?.getAttribute("aria-describedby")?.split(" ") ?? [];
      const feedback = descriptions.map((id) => document.getElementById(id));
      expect(
        feedback.find((entry) => entry?.getAttribute("role") === "alert")?.textContent,
      ).toContain(message);
    }
    await dom.type(field, "trial-01_a");
    expect(field?.hasAttribute("aria-invalid")).toBe(false);
    await click("添加到编辑区");
    expect(view.container.textContent).toContain("试用套餐");
    expect(save).not.toHaveBeenCalled();

    await dom.click(view.container.querySelector('button[aria-label="编辑套餐 工作室版"]'));
    const savedCode = document.querySelector<HTMLInputElement>('input[name="key"]');
    expect(document.querySelector('[role="dialog"] form input')?.getAttribute("name")).toBe("key");
    expect(savedCode?.value).toBe("studio");
    expect(savedCode?.readOnly).toBe(true);
    await dom.type(document.querySelector('input[name="name"]'), "工作室高级版");
    await click("应用到编辑区");
    await click("保存草稿");
    await dom.type(document.querySelector('input[name="reason"]'), "试点");
    const dialog = document.querySelector('[role="dialog"][data-slot="dialog-content"]');
    await dom.click(
      [...(dialog?.querySelectorAll("button") ?? [])].find(
        (entry) => entry.textContent === "保存草稿",
      ),
    );
    expect(save.mock.calls[0]?.[1]).toMatchObject({ reason: "试点", plans });
    await dom.click(view.container.querySelector('button[aria-label="编辑套餐 试用套餐"]'));
    const draftCode = document.querySelector<HTMLInputElement>('input[name="key"]');
    expect(draftCode?.value).toBe("trial-01_a");
    expect(draftCode?.readOnly).toBe(true);
  } finally {
    await view.unmount();
    await dom.flush();
    save.mockRestore();
    load.mockRestore();
    dom.restore();
  }
});

test("审计优先展示配额变化，技术字段留在折叠的原始数据中", async () => {
  const dom = await installDom();
  const { QuotaAuditLog } = await import("@/pages/admin/storage/quota-audit");
  const { default: service } = await import("@/utils/requests/service");
  const load = spyOn(service, "get").mockResolvedValue([
    {
      id: 1,
      action: "entitlement",
      actor_id: 17,
      target_user_id: 1024,
      reason: "试点",
      created_at: "2026-12-03T00:00:00Z",
      before_value: { override_bytes: null, revision: 1 },
      after_value: { override_bytes: "1073741824", revision: 2 },
    },
  ] as never);
  const view = await dom.mount(<QuotaAuditLog revision={0} />);
  try {
    expect(view.container.textContent).toContain("用户 #1024");
    await dom.click(
      [...view.container.querySelectorAll("button")].find(
        (entry) => entry.textContent === "查看详情",
      ),
    );
    const detail = document.querySelector('[role="dialog"]');
    expect(detail?.textContent).toContain("长期配额覆盖");
    expect(detail?.textContent).toContain("继承套餐或默认配额");
    expect(detail?.textContent).toContain("1 GiB");
    expect(detail?.querySelector("details")?.open).toBe(false);
    expect(detail?.querySelector("details")?.textContent).toContain("revision");
  } finally {
    await view.unmount();
    await dom.flush();
    load.mockRestore();
    dom.restore();
  }
});
