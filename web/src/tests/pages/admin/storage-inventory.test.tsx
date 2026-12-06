import { expect, spyOn, test } from "bun:test";

import { installDom } from "@/tests/helpers/dom";

test("个人素材筛选在服务端执行并展示最新匹配结果", async () => {
  const dom = await installDom();
  const { PersonalStorageInventory } = await import("@/pages/profile/storage-inventory");
  const { default: service } = await import("@/utils/requests/service");
  const request = spyOn(service, "get").mockImplementation(
    async (_path, filter) =>
      (filter?.kind === "video"
        ? [
            {
              id: "9007199254740997",
              file_name: "成片.mp4",
              byte_size: "123456",
              kind: "video",
              source: "upload",
              created_at: "2026-12-03T00:00:00Z",
            },
          ]
        : []) as never,
  );
  const view = await dom.mount(<PersonalStorageInventory />);
  try {
    const kind = view.container.querySelector<HTMLSelectElement>('select[aria-label="素材类型"]');
    expect(kind).not.toBeNull();
    if (!kind) return;
    await dom.act(async () => {
      kind.value = "video";
      kind.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(request.mock.calls.at(-1)?.[1]).toMatchObject({ kind: "video" });
    expect(view.container.textContent).toContain("成片.mp4");
  } finally {
    await view.unmount();
    request.mockRestore();
    dom.restore();
  }
});
