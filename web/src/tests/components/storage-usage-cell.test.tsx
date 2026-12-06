import { expect, test } from "bun:test";

import type { StorageUsage } from "@/api/storage-usage";
import { installDom } from "@/tests/helpers/dom";

const usageWithoutCategories: StorageUsage = {
  used_bytes: "1073741824",
  asset_count: 8,
  unknown_size_count: 0,
};
const checkedAt = "2026-12-04T08:00:00Z";

test("用户列表素材用量显示四类构成和空间条", async () => {
  const dom = await installDom();
  const { StorageUsageCell } = await import("@/components/storage-usage-cell");
  const view = await dom.mount(
    <StorageUsageCell
      usage={{
        used_bytes: "1073741824",
        asset_count: 8,
        unknown_size_count: 0,
        breakdown: {
          external_reference_count: 0,
          categories: [
            { kind: "image", used_bytes: "536000000", asset_count: 2, unknown_size_count: 0 },
            { kind: "video", used_bytes: "269306368", asset_count: 2, unknown_size_count: 0 },
            { kind: "audio", used_bytes: "134217728", asset_count: 2, unknown_size_count: 0 },
            { kind: "text", used_bytes: "134217728", asset_count: 2, unknown_size_count: 0 },
          ],
        },
      }}
    />,
  );
  try {
    expect(view.container.textContent).toContain("1 GiB");
    expect(view.container.textContent).toContain("图片");
    expect(view.container.textContent).toContain("视频");
    expect(view.container.textContent).toContain("音频");
    expect(view.container.textContent).toContain("文本");
    const imageAmount = Array.from(view.container.querySelectorAll("[title]")).find(
      (node) => node.textContent === "511.17 MiB",
    );
    expect(imageAmount?.parentElement?.classList.contains("truncate")).toBe(false);
    expect(imageAmount?.parentElement?.classList.contains("whitespace-nowrap")).toBe(true);
    expect(view.container.querySelectorAll("[data-storage-segment]")).toHaveLength(4);
    expect(view.container.querySelector('[aria-label="各类素材空间占比"]')).not.toBeNull();
  } finally {
    await view.unmount();
    dom.restore();
  }
});

test("用户列表素材用量保留零值类别，并提示其他或未知大小", async () => {
  const dom = await installDom();
  const { StorageUsageCell } = await import("@/components/storage-usage-cell");
  const view = await dom.mount(
    <StorageUsageCell
      usage={{
        used_bytes: "1024",
        asset_count: 3,
        unknown_size_count: 1,
        breakdown: {
          external_reference_count: 0,
          categories: [
            { kind: "image", used_bytes: "1024", asset_count: 1, unknown_size_count: 0 },
            { kind: "other", used_bytes: "0", asset_count: 2, unknown_size_count: 1 },
          ],
        },
      }}
    />,
  );
  try {
    expect(view.container.textContent).toContain("图片");
    expect(view.container.textContent).toContain("视频");
    expect(view.container.textContent).toContain("0 B");
    expect(view.container.querySelector("button")).toBeNull();
    expect(
      view.container.querySelector('[data-slot="tooltip-trigger"]')?.getAttribute("aria-label"),
    ).toContain("1 件大小未知");
  } finally {
    await view.unmount();
    dom.restore();
  }
});

test.each([
  ["2147483648", "2 GiB", null, "50%"],
  ["1100000000", "1.02 GiB", "接近上限", "97.61289309090909%"],
  ["536870912", "512 MiB", "超额 512 MiB", "100%"],
] as const)("容量为 %s 时按额度展示已用空间", async (limit, label, status, width) => {
  const dom = await installDom();
  const { StorageUsageCell } = await import("@/components/storage-usage-cell");
  const view = await dom.mount(
    <StorageUsageCell
      usage={usageWithoutCategories}
      quota={{ limit_bytes: limit, checked_at: checkedAt }}
    />,
  );
  try {
    expect(view.container.textContent).toContain(label);
    expect(view.container.textContent).toContain("图片—");
    if (status) expect(view.container.textContent).toContain(status);
    expect(Boolean(view.container.querySelector("[data-quota-warning]"))).toBe(Boolean(status));
    const segment = view.container.querySelector<HTMLElement>(
      '[data-storage-segment="unclassified"]',
    );
    expect(Number.parseFloat(segment?.style.width ?? "")).toBeCloseTo(Number.parseFloat(width));
  } finally {
    await view.unmount();
    dom.restore();
  }
});

test("缺少用量时仍可打开配额，且不触发整行点击", async () => {
  const dom = await installDom();
  const { StorageUsageCell } = await import("@/components/storage-usage-cell");
  let opened = 0;
  let rowClicks = 0;
  const view = await dom.mount(
    <div onClick={() => rowClicks++}>
      <StorageUsageCell username="测试用户" onOpen={() => opened++} />
    </div>,
  );
  try {
    expect(view.container.textContent).toContain("用量暂不可用");
    const button = view.container.querySelector("button");
    expect(button?.getAttribute("aria-label")).toContain("打开 测试用户 的存储配额");
    button?.click();
    expect(opened).toBe(1);
    expect(rowClicks).toBe(0);
  } finally {
    await view.unmount();
    dom.restore();
  }
});
