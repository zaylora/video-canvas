import { expect, test } from "bun:test";

import type { StorageQuota } from "@/api/storage-usage";
import { getStorageComposition } from "@/utils/storage/capacity";

const quota: StorageQuota = {
  used_bytes: "700",
  reserved_bytes: "200",
  available_bytes: "100",
  limit_bytes: "1000",
  asset_count: 3,
  unknown_size_count: 0,
  breakdown: {
    categories: [
      { kind: "image", used_bytes: "300", asset_count: 2, unknown_size_count: 0 },
      { kind: "video", used_bytes: "400", asset_count: 1, unknown_size_count: 0 },
    ],
    external_reference_count: 181,
  },
  policy_id: 1,
  source: "default",
  grant_expires_at: null,
  enforced: true,
};

test("任务暂占单独展示，也计入接近上限的判断", () => {
  const composition = getStorageComposition(quota);
  expect(composition).toMatchObject({
    basis: "占总空间",
    committedPercent: 90,
    status: "near-limit",
  });
  expect(composition.rows.map((row) => [row.kind, row.width, row.share])).toEqual([
    ["video", 40, "40%"],
    ["image", 30, "30%"],
    ["reserved", 20, "20%"],
    ["free", 10, "10%"],
  ]);
});

test("超过上限时保留所有条段，标出实际额度位置", () => {
  const composition = getStorageComposition({ ...quota, limit_bytes: "750", available_bytes: "0" });
  expect(composition).toMatchObject({ committedPercent: 120, status: "full", overage: 150n });
  expect(composition.quotaMarker).toBeCloseTo(83.333);
  expect(composition.rows[2]).toMatchObject({ kind: "reserved", share: "26.67%" });
  expect(composition.rows.reduce((width, row) => width + row.width, 0)).toBeCloseTo(100);
});

test("无上限时按已用空间计算，任务暂占只显示容量", () => {
  const composition = getStorageComposition({ ...quota, limit_bytes: null, available_bytes: null });
  expect(composition).toMatchObject({ basis: "占已用空间", committedPercent: null });
  expect(composition.rows.map((row) => [row.kind, row.share])).toEqual([
    ["video", "57.14%"],
    ["image", "42.86%"],
    ["reserved", "—"],
  ]);
  expect(composition.rows[2].width).toBe(0);
});

test("大小未知、缺少分类与零额度有独立显示", () => {
  const incomplete = getStorageComposition({
    ...quota,
    unknown_size_count: 1,
    used_bytes: "400",
    breakdown: {
      categories: [
        quota.breakdown!.categories[0],
        { kind: "video", used_bytes: "100", asset_count: 1, unknown_size_count: 0 },
      ],
      external_reference_count: 0,
    },
  });
  expect(incomplete).toMatchObject({
    basis: "占已统计空间",
    committedPercent: null,
    available: null,
  });
  expect(getStorageComposition({ ...quota, breakdown: undefined }).rows[0]).toMatchObject({
    kind: "unclassified",
    bytes: 700n,
    width: 70,
  });
  expect(getStorageComposition({ ...quota, limit_bytes: "0", available_bytes: "0" })).toMatchObject(
    {
      status: "full",
      committedPercent: null,
      overage: 900n,
    },
  );
  expect(getStorageComposition({ ...quota, enforced: false }).status).toBe("reference");
});

test("极小占用按真实宽度绘制，并显示小于百分之一", () => {
  const composition = getStorageComposition({
    ...quota,
    limit_bytes: "10000000",
    available_bytes: "9999100",
  });
  expect(composition.rows[0]).toMatchObject({ width: 0.004, share: "<0.01%" });
});
