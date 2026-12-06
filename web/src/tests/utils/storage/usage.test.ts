import { describe, expect, test } from "bun:test";

import { storageUsageLabel } from "@/utils/storage/usage";

describe("登记素材用量", () => {
  test("未提供统计与明确的零用量不同", () => {
    expect(storageUsageLabel()).toEqual({ value: "—" });
    expect(storageUsageLabel({ used_bytes: "0", asset_count: 0, unknown_size_count: 0 })).toEqual({
      value: "0 B",
      exact: "0 B",
      unknown: undefined,
    });
  });

  test("标记历史素材大小未知，并保留精确字节数", () => {
    expect(
      storageUsageLabel({ used_bytes: "9007199254740993", asset_count: 4, unknown_size_count: 2 }),
    ).toEqual({ value: "8 PiB", exact: "9,007,199,254,740,993 B", unknown: "2 件大小未知" });
    expect(
      storageUsageLabel({ used_bytes: "1536", asset_count: 1, unknown_size_count: 0 }).value,
    ).toBe("1.5 KiB");
  });
});
