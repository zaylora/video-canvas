import { expect, spyOn, test } from "bun:test";

import { installStaticMotionDom } from "@/tests/helpers/dom";

async function verifyFilingActionRefreshesVideoCheck(action: "retry" | "refresh") {
  const dom = await installStaticMotionDom();
  const { FilingRecordsBody } = await import("@/components/virtual-human/filing-records");
  const { useVideoFiling } = await import("@/components/canvas-editor/video-filing");
  const { CanvasFilingProvider, useCanvasFiling } =
    await import("@/components/canvas-editor/canvas-filing");
  const { default: service } = await import("@/utils/requests/service");
  let checkState = "failed";
  let actions = 0;
  const batch = {
    id: "filing-batch",
    mode: "each",
    created_at: "2026-01-01T00:00:00Z",
    paused: false,
    items: [
      {
        channel: "ark",
        asset_id: "100",
        current_asset_id: "101",
        image_id: "image-101",
        human_id: "human-1",
        name: "测试图片",
        state: action === "retry" ? "failed" : "processing",
        can_retry: action === "retry",
        can_refresh: action === "refresh",
      },
    ],
  };
  const get = spyOn(service, "get").mockImplementation(async (path) => {
    if (path === "/virtual-humans") {
      return {
        items: [],
        filing_ready: true,
        filing_channels: [{ key: "ark", site: "cn-beijing" }],
      } as never;
    }
    return batch as never;
  });
  const post = spyOn(service, "post").mockImplementation(async (path) => {
    if (path === "/generation-tasks/filing-check") {
      return {
        supported: true,
        channel: "ark",
        site: "cn-beijing",
        images: [{ asset_id: "101", state: checkState }],
      } as never;
    }
    if (path.endsWith(`/actions/${action}`)) {
      actions += 1;
      checkState = "active";
      return {
        ...batch,
        items: [{ ...batch.items[0], state: "active", can_refresh: false }],
      } as never;
    }
    throw new Error(`unexpected POST ${path}`);
  });
  const images = [{ id: "101", key: "asset:101", keys: ["asset:101"], label: "测试图片" }];

  function Example() {
    const filing = useVideoFiling("seedance", images, ["asset:101"]);
    const canvasFiling = useCanvasFiling();
    return (
      <>
        <p role="status">{filing.reason ?? "可以生成"}</p>
        <FilingRecordsBody
          open
          seed={batch}
          embedded
          onStatusChanged={canvasFiling?.notifyStatusChanged}
        />
      </>
    );
  }

  const view = await dom.mount(
    <CanvasFilingProvider nodes={[]} locate={() => false}>
      <Example />
    </CanvasFilingProvider>,
  );
  try {
    await dom.flush();
    expect(view.container.querySelector('[role="status"]')?.textContent).toContain(
      "尚未在当前渠道备案可用",
    );
    const actionButton = [...view.container.querySelectorAll("button")].find((item) =>
      item.textContent?.includes(action === "retry" ? "重试" : "再次查询"),
    );
    await dom.click(actionButton);
    await dom.flush();
    expect(actions).toBe(1);
    expect(view.container.querySelector('[role="status"]')?.textContent).toBe("可以生成");
  } finally {
    await view.unmount();
    get.mockRestore();
    post.mockRestore();
    dom.restore();
  }
}

test("备案记录抽屉再次查询后刷新视频生成检查", async () => {
  await verifyFilingActionRefreshesVideoCheck("refresh");
});

test("备案记录抽屉重试后刷新视频生成检查", async () => {
  await verifyFilingActionRefreshesVideoCheck("retry");
});
