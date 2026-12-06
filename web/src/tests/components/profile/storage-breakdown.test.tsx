import { expect, test } from "bun:test";

import { installDom } from "@/tests/helpers/dom";
import { StorageBreakdown } from "@/components/storage-breakdown";

test("按已知容量排序，保留空分类并提示未知大小", async () => {
  const dom = await installDom();
  const view = await dom.mount(
    <StorageBreakdown
      usage={{
        used_bytes: "4096",
        asset_count: 3,
        unknown_size_count: 1,
        breakdown: {
          categories: [
            { kind: "image", used_bytes: "1024", asset_count: 2, unknown_size_count: 1 },
            { kind: "video", used_bytes: "3072", asset_count: 1, unknown_size_count: 0 },
          ],
          external_reference_count: 181,
        },
      }}
    />,
  );
  try {
    const rows = Array.from(view.container.querySelectorAll("tbody tr"));
    expect(rows.map((row) => row.querySelector("th")?.textContent)).toEqual([
      "视频",
      "图片",
      "音频",
      "文本附件",
    ]);
    expect(rows[0]?.textContent).toContain("75%");
    expect(rows[1]?.textContent).toContain("25%");
    expect(view.container.textContent).toContain("1 件素材大小未知");
    expect(view.container.textContent).not.toContain("181");
    expect(view.container.querySelector("button")).toBeNull();
  } finally {
    await view.unmount();
    dom.restore();
  }
});
