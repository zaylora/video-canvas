import { expect, spyOn, test } from "bun:test";

import type { ReconciliationFinding } from "@/api/storage-reconciliation";
import { installDom, restoreDomAfterPendingEvents } from "@/tests/helpers/dom";

const finding: ReconciliationFinding = {
  id: "1",
  storage_id: 2,
  object_key: "u17/202612/review.png",
  kind: "size_mismatch",
  asset_id: "10",
  user_id: "17",
  byte_size: "10240",
  detail: "10241",
  seen_at: "2026-12-05T11:00:00+08:00",
  sightings: 1,
  scan_id: "7",
  resolved_at: null,
  reviewed_at: null,
  review_note: "",
};

test.each(["evidence", "conflict"])("对账复查 %s", async (scenario) => {
  const dom = await installDom();
  const { StorageReconciliation } = await import("@/pages/admin/storage/reconciliation");
  const { default: service } = await import("@/utils/requests/service");
  const { ApiError } = await import("@/utils/requests/request");
  let current = finding;
  const get = spyOn(service, "get").mockImplementation(async () => [current] as never);
  const post = spyOn(service, "post").mockImplementation(async () => {
    if (current === finding) {
      current = { ...finding, scan_id: "8", detail: "10242" };
      throw new ApiError("状态已变更", 40022, 409);
    }
    return undefined as never;
  });
  const view = await dom.mount(
    <StorageReconciliation writable storages={[{ id: 2, name: "测试桶" }]} onTask={() => {}} />,
  );
  const button = (label: string) =>
    Array.from(dom.win.document.querySelectorAll("button")).find(
      (item) => item.textContent?.trim() === label,
    );
  const dialog = () => dom.win.document.querySelector('[role="dialog"]');
  try {
    await dom.click(button("记录复查"));
    if (scenario === "evidence") {
      expect(dialog()?.textContent).toContain(finding.object_key);
      expect(dialog()?.textContent).toContain("测试桶");
      expect(dialog()?.textContent).toContain("登记大小 10,240 B");
      expect(dialog()?.textContent).toContain("云端大小 10,241 B");
      return;
    }
    await dom.type(dialog()?.querySelector("input"), "已复核");
    expect(button("保存结论")?.disabled).toBe(false);
    await dom.click(button("保存结论"));
    expect(post.mock.calls[0]?.[1]).toEqual({ scan_id: "7", note: "已复核" });
    expect(dialog()?.querySelector('[role="alert"]')?.textContent).toContain("重新核对");
    expect(button("保存结论")?.disabled).toBe(true);
    expect(get.mock.calls).toHaveLength(2);
  } finally {
    await view.unmount();
    get.mockRestore();
    post.mockRestore();
    await restoreDomAfterPendingEvents(dom);
  }
});
