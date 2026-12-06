import { expect, spyOn, test } from "bun:test";

import type { CleanupDeletionTask } from "@/api/storage-reconciliation";
import { CleanupDeletionTasks } from "@/pages/admin/storage/deletion-tasks";
import { installDom, restoreDomAfterPendingEvents } from "@/tests/helpers/dom";
import service from "@/utils/requests/service";

test("对账从具体素材定位原任务，核验版本和历史后再确认重试", async () => {
  const dom = await installDom();
  const assetID = "9007199254740993";
  const task: CleanupDeletionTask = {
    asset_id: assetID,
    user_id: "17",
    storage_id: "2",
    state: "deleting",
    byte_size: "1024",
    last_error: "delete_failed",
    file_name: "仅测试.png",
    expires_at: null,
    purge_at: null,
    attempts: 1,
    existing: false,
    self_service: true,
  };
  const get = spyOn(service, "get").mockImplementation(
    async (path) =>
      (path.endsWith(assetID)
        ? {
            task,
            events: [
              {
                actor_id: "0",
                action: "delete_retry",
                detail: "delete_failed",
                created_at: "2026-12-05T11:00:00+08:00",
              },
            ],
            version_status: "enabled",
            versions: 2,
            delete_markers: 1,
          }
        : [task]) as never,
  );
  const post = spyOn(service, "post").mockImplementation(
    async (path) =>
      (path.endsWith("/confirm")
        ? { applied: 1 }
        : { id: "retry-original", items: [task] }) as never,
  );
  const view = await dom.mount(
    <CleanupDeletionTasks
      writable
      userID="17"
      initialAssetID={assetID}
      storages={[{ id: 2, name: "阿里云 OSS" }]}
    />,
  );
  const button = (label: string) =>
    Array.from(dom.win.document.querySelectorAll("button")).find(
      (item) => item.textContent?.trim() === label,
    );
  try {
    expect(get.mock.calls[0]?.[1]).toMatchObject({ user_id: "17", asset_id: assetID });
    expect(view.container.textContent).toContain("阿里云 OSS");
    await dom.click(button("核对任务"));
    const dialog = dom.win.document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain("2 个对象版本 · 1 个删除标记");
    expect(dialog?.textContent).toContain("尝试失败 · 系统");
    await dom.click(button("复核重试"));
    expect(post.mock.calls).toHaveLength(1);
    expect(post.mock.calls[0]?.slice(0, 2)).toEqual([
      "/admin/storage-lifecycle/batches",
      { kind: "retry", ids: [assetID] },
    ]);
    await dom.click(button("确认重试原任务"));
    expect(post.mock.calls[1]?.[0]).toBe("/admin/storage-lifecycle/batches/retry-original/confirm");
  } finally {
    await view.unmount();
    get.mockRestore();
    post.mockRestore();
    await restoreDomAfterPendingEvents(dom);
  }
});
