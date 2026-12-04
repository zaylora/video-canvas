import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { MemoryRouter } from "react-router";

import type { ActivityPeriodDto } from "@/api/me/type";
import { OverviewTab } from "@/pages/profile/overview-tab";
import { useCreditsStore } from "@/store/credits";
import instance from "@/utils/requests/request";

import { installDom, type DomEnv } from "../../helpers/dom";

const start = "2026-10-09T00:00:00+08:00";
const secondStart = "2026-10-09T01:00:00+08:00";
const end = "2026-10-09T02:00:00+08:00";
const asOf = "2026-10-08T18:00:00Z";
const summary: ActivityPeriodDto = {
  tz: "Asia/Shanghai",
  start,
  end,
  as_of: asOf,
  years: [2026],
  total_credits: 520,
  buckets: [
    { start, end: secondStart, count: 0, image: 0, video: 0, text: 0, audio: 0, credits: 470 },
    { start: secondStart, end, count: 1, image: 1, video: 0, text: 0, audio: 0, credits: 50 },
  ],
};
const daily: ActivityPeriodDto = {
  ...summary,
  start: "2026-10-08T00:00:00+08:00",
  buckets: [
    { ...summary.buckets[0], start: "2026-10-08T00:00:00+08:00", end: start },
    { ...summary.buckets[1], start },
  ],
};

let dom: DomEnv;
const originalAdapter = instance.defaults.adapter;
const originalCredits = useCreditsStore.getState().credits;

beforeAll(async () => {
  dom = await installDom();
});

afterAll(() => dom.restore());
afterEach(() => {
  instance.defaults.adapter = originalAdapter;
  useCreditsStore.setState({ credits: originalCredits });
});

test("格子联动常驻明细，两种清除方式恢复周期，换周期清除选择", async () => {
  const requests: { period: string; as_of: string; bucket?: number }[] = [];
  let blockSelection = false;
  let releaseSelection = () => {};
  const blockedSelection = new Promise<void>((resolve) => {
    releaseSelection = resolve;
  });
  instance.defaults.adapter = async (config) => {
    let data: unknown = {};
    if (config.url === "/credits") data = { available: 600, frozen: 0 };
    if (config.url === "/me/storage") {
      data = { used_bytes: "1536", asset_count: 2, unknown_size_count: 1 };
    }
    const window = config.params?.period === "today" ? summary : daily;
    if (config.url === "/me/period-summary") data = window;
    if (config.url === "/me/period-usage") {
      requests.push(config.params);
      const bucket = config.params.bucket;
      if (blockSelection && bucket !== undefined) await blockedSelection;
      const updated = {
        ...window,
        total_credits: 550,
        buckets: [{ ...window.buckets[0], credits: 500 }, window.buckets[1]],
      };
      const credits =
        bucket === undefined ? updated.total_credits : updated.buckets[bucket].credits;
      data = {
        summary: updated,
        total_credits: credits,
        categories: [{ kind: "video", credits }],
        models: [
          {
            kind: "video",
            model_key: "model",
            model_name: bucket === undefined ? "周期模型" : "时段模型",
            credits,
          },
        ],
      };
    }
    return {
      data: { code: 0, msg: "ok", data },
      status: 200,
      statusText: "OK",
      headers: {},
      config,
    };
  };
  const { container, unmount } = await dom.mount(
    <MemoryRouter>
      <OverviewTab />
    </MemoryRouter>,
  );
  const usage = () => container.querySelector("#profile-period-usage")!;
  const usageTotal = () => usage().querySelector('[aria-live="polite"]')?.textContent;
  const cell = () => container.querySelector('[role="gridcell"][aria-controls]')!;
  const clickCell = () =>
    dom.act(async () => {
      cell().dispatchEvent(new dom.win.MouseEvent("click", { bubbles: true }));
    });
  const clear = () =>
    [...usage().querySelectorAll("button")].find((item) => item.textContent === "返回整个周期");
  try {
    const storage = container.querySelector('section[aria-label="存储用量"]');
    expect(storage?.textContent).toContain("1.5 KiB");
    expect(storage?.textContent).toContain("1 件大小未知");
    expect(usage().textContent).toContain("周期模型");
    expect(usageTotal()).toBe("550 积分");
    expect(cell().getAttribute("aria-label")).toContain("已结算 500 积分");
    expect(requests.at(-1)).toMatchObject({ period: "recent", as_of: asOf });
    const heatmapViewport = container.querySelector('[role="grid"]')!.parentElement!;
    heatmapViewport.scrollLeft = 100;
    await clickCell();
    expect(cell().getAttribute("aria-selected")).toBe("true");
    expect(usage().textContent).toContain("时段模型");
    expect(usageTotal()).toBe("500 积分");
    expect(heatmapViewport.scrollLeft).toBe(100);
    expect(requests.at(-1)).toMatchObject({ bucket: 0, as_of: asOf });
    expect(dom.win.document.querySelector('[role="dialog"]')).toBeNull();

    await clickCell();
    expect(cell().getAttribute("aria-selected")).toBe("false");
    expect(clear()).toBeUndefined();
    expect(usage().textContent).toContain("周期模型");

    await clickCell();
    await dom.click(clear());
    expect(dom.win.document.activeElement?.textContent).toBe("积分消耗");
    expect(cell().getAttribute("aria-selected")).toBe("false");
    expect(usageTotal()).toBe("550 积分");

    blockSelection = true;
    await clickCell();
    const today = [...container.querySelectorAll('[role="tab"]')].find(
      (item) => item.textContent === "今天",
    );
    await dom.click(today);
    expect(container.querySelector('[role="grid"]')?.getAttribute("aria-rowcount")).toBe("1");
    expect(clear()).toBeUndefined();
    expect(requests.at(-1)?.bucket).toBeUndefined();
    expect(requests.at(-1)?.period).toBe("today");
    expect(usage().textContent).toContain("周期模型");
    await dom.act(async () => releaseSelection());
    expect(usage().textContent).toContain("周期模型");
    expect(usage().textContent).not.toContain("时段模型");
  } finally {
    releaseSelection();
    await unmount();
  }
});

test("重按当前周期和返回前台时刷新统计时刻，过期格子恢复周期汇总", async () => {
  let window = daily;
  const detailRequests: { as_of: string; bucket?: number }[] = [];
  instance.defaults.adapter = async (config) => {
    if (config.url === "/me/period-usage") detailRequests.push(config.params);
    const data =
      config.url === "/me/period-summary"
        ? window
        : {
            available: 600,
            summary: window,
            total_credits: window.total_credits,
            categories: [],
            models: [],
          };
    return {
      data: { code: 0, msg: "ok", data },
      status: 200,
      statusText: "OK",
      headers: {},
      config,
    };
  };
  const { container, unmount } = await dom.mount(
    <MemoryRouter>
      <OverviewTab />
    </MemoryRouter>,
  );
  const total = () =>
    container.querySelector('#profile-period-usage [aria-live="polite"]')?.textContent;
  const document = dom.win.document;
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  try {
    expect(total()).toBe("520 积分");
    window = { ...daily, as_of: "2026-10-08T18:01:00Z", total_credits: 600 };
    await dom.click(container.querySelector('[role="tab"][aria-selected="true"]'));
    expect(total()).toBe("600 积分");
    expect(detailRequests.at(-1)?.as_of).toBe(window.as_of);
    await dom.act(async () => {
      container
        .querySelectorAll('[role="gridcell"][aria-controls]')[1]
        ?.dispatchEvent(new dom.win.MouseEvent("click", { bubbles: true }));
    });
    expect(container.querySelector('[role="gridcell"][aria-selected="true"]')).not.toBeNull();
    expect(detailRequests.at(-1)?.bucket).toBe(1);
    window = {
      ...window,
      as_of: "2026-10-09T18:01:00Z",
      start,
      total_credits: 700,
      buckets: [{ ...daily.buckets[1], credits: 700 }],
    };
    await dom.act(async () => dom.win.dispatchEvent(new dom.win.Event("focus")));
    expect(total()).toBe("700 积分");
    expect(container.querySelector('[role="gridcell"][aria-selected="true"]')).not.toBeNull();
    expect(detailRequests.at(-1)).toMatchObject({ as_of: window.as_of, bucket: 0 });

    window = { ...window, as_of: "2026-10-10T18:01:00Z", total_credits: 0, buckets: [] };
    await dom.act(async () => document.dispatchEvent(new dom.win.Event("visibilitychange")));
    expect(total()).toBe("0 积分");
    expect(container.querySelector('[role="gridcell"][aria-selected="true"]')).toBeNull();
    expect(detailRequests.at(-1)?.as_of).toBe(window.as_of);
    expect(detailRequests.at(-1)?.bucket).toBeUndefined();

    window = summary;
    await dom.click(
      [...container.querySelectorAll('[role="tab"]')].find(
        (tab) => tab.textContent === "最近 24 小时",
      ),
    );
    await dom.act(async () => {
      container
        .querySelector('[role="gridcell"][aria-controls]')
        ?.dispatchEvent(new dom.win.MouseEvent("click", { bubbles: true }));
    });
    window = { ...summary, as_of: "2026-10-08T18:01:00Z", buckets: [] };
    await dom.act(async () => dom.win.dispatchEvent(new dom.win.Event("focus")));
    expect(container.querySelector('[role="gridcell"][aria-selected="true"]')).not.toBeNull();
    const clear = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "返回整个周期",
    );
    await dom.click(clear);
    expect(detailRequests.at(-1)?.as_of).toBe(window.as_of);
    expect(detailRequests.at(-1)?.bucket).toBeUndefined();
  } finally {
    Reflect.deleteProperty(document, "visibilityState");
    await unmount();
  }
});

test.each(["最近 24 小时", "近 30 天"])("%s 在刷新期间选中首格时保留时段", async (label) => {
  const refresh = Promise.withResolvers<ActivityPeriodDto>();
  const initial = label === "近 30 天" ? daily : summary;
  let pending = false;
  instance.defaults.adapter = async (config) => {
    const data =
      config.url === "/me/period-summary"
        ? pending
          ? await refresh.promise
          : initial
        : { available: 600, summary: initial, total_credits: 470, categories: [], models: [] };
    return {
      data: { code: 0, msg: "ok", data },
      status: 200,
      statusText: "OK",
      headers: {},
      config,
    };
  };
  const { container, unmount } = await dom.mount(
    <MemoryRouter>
      <OverviewTab />
    </MemoryRouter>,
  );
  const document = dom.win.document;
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  try {
    await dom.click(
      [...container.querySelectorAll('[role="tab"]')].find((tab) => tab.textContent === label),
    );
    pending = true;
    await dom.act(() => dom.win.dispatchEvent(new dom.win.Event("focus")));
    await dom.act(() => {
      container
        .querySelector('[role="gridcell"][aria-controls]')!
        .dispatchEvent(new dom.win.MouseEvent("click", { bubbles: true }));
    });
    const selected = () => container.querySelector('[role="gridcell"][aria-selected="true"]');
    expect(Boolean(selected())).toBe(true);
    await dom.act(() =>
      refresh.resolve({ ...summary, as_of: "2026-10-08T18:01:00Z", buckets: [] }),
    );
    expect(Boolean(selected())).toBe(true);
    expect(container.querySelector('#profile-period-usage [aria-live="polite"]')?.textContent).toBe(
      "470 积分",
    );
  } finally {
    refresh.resolve(summary);
    Reflect.deleteProperty(document, "visibilityState");
    await unmount();
  }
});

test("当前周期刷新明细时保留已展开的模型、分类与焦点，失败时可重试", async () => {
  const pending = Promise.withResolvers<void>();
  let next = daily;
  let failDetails = false;
  instance.defaults.adapter = async (config) => {
    if (config.url === "/me/period-usage" && failDetails) {
      await pending.promise;
      throw new Error("usage unavailable");
    }
    const data =
      config.url === "/me/period-summary"
        ? next
        : {
            available: 600,
            summary: next,
            total_credits: next.total_credits,
            categories: [{ kind: "image", credits: next.total_credits }],
            models: [
              {
                kind: "image",
                model_key: "image",
                model_name: "图片模型",
                credits: next.total_credits,
              },
            ],
          };
    return {
      data: { code: 0, msg: "ok", data },
      status: 200,
      statusText: "OK",
      headers: {},
      config,
    };
  };
  const { container, unmount } = await dom.mount(
    <MemoryRouter>
      <OverviewTab />
    </MemoryRouter>,
  );
  const usage = container.querySelector("#profile-period-usage")!;
  const imageTab = [...usage.querySelectorAll<HTMLElement>('[role="tab"]')].find(
    (tab) => tab.textContent === "图片",
  )!;
  const document = dom.win.document;
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  try {
    await dom.click(imageTab);
    await dom.act(() => imageTab.focus());
    failDetails = true;
    next = { ...daily, as_of: "2026-10-08T18:01:00Z" };
    await dom.act(() => dom.win.dispatchEvent(new dom.win.Event("focus")));
    expect(usage.textContent).toContain("图片模型");
    expect(document.activeElement).toBe(imageTab);
    expect(imageTab.getAttribute("aria-selected")).toBe("true");
    await dom.act(() => pending.resolve());
    expect(usage.textContent).toContain("图片模型");
    expect(usage.textContent).toContain("待刷新");
    failDetails = false;
    await dom.click(
      [...usage.querySelectorAll("button")].find((button) => button.textContent === "重试"),
    );
    expect(usage.textContent).not.toContain("待刷新");
    expect(imageTab.getAttribute("aria-selected")).toBe("true");
  } finally {
    pending.resolve();
    Reflect.deleteProperty(document, "visibilityState");
    await unmount();
  }
});

test("窄屏周期栏横向显示默认项与选中的自然年", async () => {
  instance.defaults.adapter = async (config) => {
    const data =
      config.url === "/me/period-summary"
        ? daily
        : { available: 600, summary: daily, total_credits: 520, categories: [], models: [] };
    return {
      data: { code: 0, msg: "ok", data },
      status: 200,
      statusText: "OK",
      headers: {},
      config,
    };
  };
  const prototype = dom.win.HTMLElement.prototype;
  const readBounds = prototype.getBoundingClientRect;
  prototype.getBoundingClientRect = function () {
    if (this.querySelector(':scope > [aria-label="统计周期"]'))
      return { left: 0, right: 240 } as DOMRect;
    if (this.textContent === "最近一年") return { left: 290, right: 360 } as DOMRect;
    if (this.textContent === "2026 年") return { left: 240, right: 300 } as DOMRect;
    return readBounds.call(this);
  };
  const { container, unmount } = await dom.mount(
    <MemoryRouter>
      <OverviewTab />
    </MemoryRouter>,
  );
  try {
    const track = container.querySelector<HTMLElement>('[aria-label="统计周期"]')?.parentElement;
    expect(track?.scrollLeft).toBeGreaterThanOrEqual(120);
    await dom.click(
      [...track!.querySelectorAll("button")].find((tab) => tab.textContent === "2026 年"),
    );
    expect(track?.scrollLeft).toBeGreaterThanOrEqual(180);
  } finally {
    prototype.getBoundingClientRect = readBounds;
    await unmount();
  }
});
