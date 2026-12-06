import { expect, mock, spyOn, test } from "bun:test";

import { installStaticMotionDom } from "@/tests/helpers/dom";

async function installCreditUsageDom() {
  const dom = await installStaticMotionDom();
  return {
    ...dom,
    async restore() {
      try {
        await dom.flush();
      } finally {
        dom.restore();
      }
    },
  };
}

test("积分测试在还原 DOM 前派发已排队的 selectionchange", async () => {
  const dom = await installCreditUsageDom();
  const selectionChanged = mock((hasDocument: boolean) => hasDocument);
  try {
    const doc = dom.win.document;
    doc.addEventListener("selectionchange", () => selectionChanged(globalThis.document === doc));
    doc.body.textContent = "积分";
    const selection = doc.getSelection();
    selection?.selectAllChildren(doc.body);
    expect(selection?.toString()).toBe("积分");
  } finally {
    await dom.restore();
  }
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  expect(selectionChanged.mock.calls).toEqual([[true]]);
});

test("积分消耗按类型筛选，保留总额并区分历史覆盖和空数据", async () => {
  const dom = await installCreditUsageDom();
  const { microtask } = await import("motion/react");
  const { ProjectCreditUsagePill } = await import("@/components/project-credit-usage");
  const { default: service } = await import("@/utils/requests/service");
  const data = {
    total_credits: 100,
    partial_history: true,
    categories: [
      { kind: "image", credits: 30 },
      { kind: "video", credits: 70 },
    ],
    models: [
      { kind: "video", model_key: "video", model_name: "视频模型", credits: 70 },
      { kind: "image", model_key: "image", model_name: "图片模型", credits: 30 },
    ],
  };
  const request = spyOn(service, "get").mockImplementation(async () => data as never);
  const scheduleLayoutRead = spyOn(microtask, "read");
  try {
    const view = await dom.mount(<ProjectCreditUsagePill scope="drama" projectId="project" />);
    try {
      const trigger = view.container.querySelector<HTMLButtonElement>("button");
      expect(trigger?.getAttribute("aria-label")).toBe("全剧消耗 100 积分");
      expect(trigger?.textContent).toBe("100");
      expect(trigger?.querySelector(".lucide-chart-no-axes-column-increasing")).not.toBeNull();
      await dom.click(trigger);
      const panel = document.querySelector('[data-slot="popover-content"]');
      expect(panel?.classList.contains("drama-theme")).toBe(true);
      expect(panel?.textContent).toContain("历史归属可能不完整");
      const video = [...(panel?.querySelectorAll('button[role="tab"]') ?? [])].find(
        (button) => button.textContent === "视频",
      );
      await dom.click(video);
      expect(panel?.textContent).toContain("视频模型");
      expect(panel?.textContent).not.toContain("图片模型");
      expect(panel?.textContent).toContain("100 积分");
      expect(request.mock.calls[0][0]).toBe("/dramas/project/credit-usage");
    } finally {
      await view.unmount();
    }
    expect(scheduleLayoutRead).not.toHaveBeenCalled();
  } finally {
    scheduleLayoutRead.mockRestore();
    request.mockRestore();
    await dom.restore();
  }
});

test("已有画布用量刷新失败时顶栏提示待刷新，重试成功恢复", async () => {
  const dom = await installCreditUsageDom();
  const { ProjectCreditUsagePill } = await import("@/components/project-credit-usage");
  const { default: service } = await import("@/utils/requests/service");
  const data = { total_credits: 70, partial_history: true, categories: [], models: [] };
  const request = spyOn(service, "get").mockImplementation(async () => data as never);
  const view = await dom.mount(<ProjectCreditUsagePill scope="canvas" projectId="project" />);
  const trigger = () => view.container.querySelector("button");
  try {
    expect(trigger()?.textContent).toBe("70");
    expect(trigger()?.querySelector(".lucide-chart-no-axes-column-increasing")).not.toBeNull();
    request.mockRejectedValueOnce(new Error("network"));
    await dom.click(trigger());
    expect(trigger()?.textContent).toContain("70");
    expect(trigger()?.textContent).toContain("待刷新");
    expect(trigger()?.getAttribute("aria-label")).toBe("本画布消耗 70 积分（待刷新）");
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("历史归属可能不完整");
    const retry = [...document.querySelectorAll('[role="dialog"] button')].find(
      (button) => button.textContent === "重试",
    );
    request.mockResolvedValueOnce({ ...data, total_credits: 100 } as never);
    await dom.click(retry);
    expect(trigger()?.getAttribute("aria-label")).toBe("本画布消耗 100 积分");
  } finally {
    await view.unmount();
    request.mockRestore();
    await dom.restore();
  }
});

test("切换画布时丢弃旧请求，加载错误提供重试", async () => {
  const dom = await installCreditUsageDom();
  const { MotionConfig } = await import("motion/react");
  const { ProjectCreditUsagePill } = await import("@/components/project-credit-usage");
  const { default: service } = await import("@/utils/requests/service");
  const empty = { total_credits: 0, partial_history: false, categories: [], models: [] };
  const previous = Promise.withResolvers<typeof empty>();
  const loadCurrent = mock(async () => empty);
  loadCurrent.mockRejectedValueOnce(new Error("network"));
  const request = spyOn(service, "get").mockImplementation(
    async (path) => (path.includes("/first/") ? previous.promise : loadCurrent()) as never,
  );
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = dom.createRoot(container);
  const render = (projectId: string) =>
    dom.act(() =>
      root.render(
        <MotionConfig isStatic>
          <ProjectCreditUsagePill scope="canvas" projectId={projectId} />
        </MotionConfig>,
      ),
    );
  try {
    await render("first");
    expect(container.querySelector("button")?.textContent).toContain("—");
    await render("second");
    await dom.act(() => previous.resolve({ ...empty, total_credits: 73 }));
    expect(container.querySelector("button")?.textContent).toContain("暂不可用");
    loadCurrent.mockRejectedValueOnce(new Error("network"));
    await dom.click(container.querySelector("button"));
    const panel = document.querySelector('[data-slot="popover-content"]');
    const retry = [...(panel?.querySelectorAll("button") ?? [])].find(
      (button) => button.textContent === "重试",
    );
    await dom.click(retry);
    expect(panel?.textContent).toContain("暂无已结算的积分消耗");
    expect(container.querySelector("button")?.getAttribute("aria-label")).toBe("本画布消耗 0 积分");
  } finally {
    await dom.act(() => root.unmount());
    request.mockRestore();
    await dom.restore();
  }
});

test("模型明细显示厂商图标、完整长名称和独立积分金额", async () => {
  const dom = await installCreditUsageDom();
  const { ProjectCreditUsagePill } = await import("@/components/project-credit-usage");
  const { default: service } = await import("@/utils/requests/service");
  const longName = "超分-gpt-image-2.6-sunburst-高分辨率长名称版本";
  const request = spyOn(service, "get").mockImplementation(
    async () =>
      ({
        total_credits: 12843,
        partial_history: true,
        categories: [{ kind: "image", credits: 12843 }],
        models: [
          {
            kind: "image",
            model_key: "image",
            model_name: longName,
            model_vendor: "openai",
            credits: 12840,
          },
          { kind: "image", model_key: "legacy", model_name: "旧版模型", credits: 2 },
          { kind: "image", model_key: "", model_name: "", credits: 1 },
        ],
      }) as never,
  );
  const view = await dom.mount(<ProjectCreditUsagePill scope="canvas" projectId="project" />);
  try {
    await dom.click(view.container.querySelector("button"));
    const [branded, legacy, missing] = document.querySelectorAll(
      'ul[aria-label="模型积分消耗"] li',
    );
    expect(branded?.querySelector('[role="img"]')?.getAttribute("aria-label")).toBe("OpenAI");
    const name = [...(branded?.querySelectorAll("span") ?? [])].find(
      (span) => span.textContent === longName,
    );
    expect(name?.classList.contains("wrap-anywhere")).toBe(true);
    expect(branded?.lastElementChild?.textContent).toBe("12,840 积分");
    expect(branded?.lastElementChild?.classList.contains("whitespace-nowrap")).toBe(true);
    expect(legacy?.querySelector('[data-slot="initial-avatar"]')).not.toBeNull();
    expect(missing?.textContent).toContain("模型未记录");
    expect(missing?.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
  } finally {
    await view.unmount();
    request.mockRestore();
    await dom.restore();
  }
});

test("短剧结算事件刷新当前短剧的积分", async () => {
  const dom = await installCreditUsageDom();
  const { ProjectCreditUsagePill } = await import("@/components/project-credit-usage");
  const { default: service } = await import("@/utils/requests/service");
  const { notifyDramaChanged } = await import("@/utils/drama/episode-events");
  const empty = { total_credits: 0, partial_history: false, categories: [], models: [] };
  const request = spyOn(service, "get").mockImplementation(async () => empty as never);
  const view = await dom.mount(<ProjectCreditUsagePill scope="drama" projectId="current" />);
  try {
    await dom.act(async () => {
      notifyDramaChanged("another");
      await Bun.sleep(300);
    });
    expect(request).toHaveBeenCalledTimes(1);
    const finished = Promise.withResolvers<void>();
    request.mockImplementationOnce(async () => {
      finished.resolve();
      return { ...empty, total_credits: 15 } as never;
    });
    await dom.act(async () => {
      notifyDramaChanged("current");
      await Promise.race([
        finished.promise,
        Bun.sleep(1000).then(() => {
          if (request.mock.calls.length < 2) throw new Error("短剧变更后未刷新积分消耗");
        }),
      ]);
    });
    const trigger = view.container.querySelector("button");
    expect(trigger?.getAttribute("aria-label")).toBe("全剧消耗 15 积分");
    expect(trigger?.textContent).toBe("15");
  } finally {
    await view.unmount();
    request.mockRestore();
    await dom.restore();
  }
});

test("协作积分切换保留明细和分类，忽略未选口径的迟到响应", async () => {
  const dom = await installCreditUsageDom();
  const { MotionConfig } = await import("motion/react");
  const { ProjectCreditUsagePill } = await import("@/components/project-credit-usage");
  const { default: service } = await import("@/utils/requests/service");
  const pendingFrames = new Map<number, FrameRequestCallback>();
  let frameId = 0;
  const requestFrame = spyOn(globalThis, "requestAnimationFrame").mockImplementation((callback) => {
    pendingFrames.set(++frameId, callback);
    return frameId;
  });
  const cancelFrame = spyOn(globalThis, "cancelAnimationFrame").mockImplementation((id) => {
    pendingFrames.delete(id);
  });
  const advanceFrame = () =>
    dom.act(() => {
      const timestamp = performance.now();
      for (const id of [...pendingFrames.keys()]) {
        const callback = pendingFrames.get(id);
        pendingFrames.delete(id);
        callback?.(timestamp);
      }
    });
  const personal = Promise.withResolvers<void>();
  const nextAccount = Promise.withResolvers<void>();
  let delayPersonal = true;
  const request = spyOn(service, "get").mockImplementation(async (_path, params) => {
    const mine = params?.view === "personal";
    if (mine && delayPersonal) await personal.promise;
    const credits = mine ? 70 : 75;
    return {
      total_credits: credits,
      partial_history: true,
      categories: [{ kind: "video", credits }],
      models: [
        {
          kind: "video",
          model_key: "video",
          model_name: mine ? "个人视频模型" : "画布视频模型",
          credits,
        },
      ],
    } as never;
  });
  const component = (role: "owner" | "editor", accountId = "1") => (
    <MotionConfig isStatic>
      <ProjectCreditUsagePill
        scope="canvas"
        projectId="project"
        collaborationRole={role}
        accountId={accountId}
      />
    </MotionConfig>
  );
  const container = document.createElement("div");
  document.body.append(container);
  const root = dom.createRoot(container);
  const trigger = () => container.querySelector("button");
  const switcher = () => container.querySelector<HTMLButtonElement>('[aria-label^="切换到"]');
  const dialog = () => document.querySelector('[data-slot="popover-content"]');
  const selectedFilter = () =>
    dialog()?.querySelector('button[role="tab"][aria-selected="true"]')?.textContent;
  try {
    await dom.act(() => root.render(component("owner")));
    expect(trigger()?.getAttribute("aria-label")).toBe("画布总消耗 75 积分");
    expect(trigger()?.textContent).toBe("75");
    expect(trigger()?.querySelector(".lucide-chart-no-axes-column-increasing")).not.toBeNull();
    await dom.act(() => trigger()?.focus());
    await dom.click(trigger());
    await advanceFrame();
    const openedPanel = dialog();
    expect(openedPanel?.contains(document.activeElement)).toBe(true);
    const video = [
      ...(openedPanel?.querySelectorAll<HTMLButtonElement>('button[role="tab"]') ?? []),
    ].find((button) => button.textContent === "视频");
    await dom.act(() => video?.focus());
    await dom.click(video);
    expect(selectedFilter()).toBe("视频");
    await dom.act(() => switcher()?.focus());
    expect(document.activeElement?.isSameNode(switcher())).toBe(true);
    expect(dialog()?.isSameNode(openedPanel)).toBe(true);
    await dom.click(switcher());
    await advanceFrame();
    expect(trigger()?.getAttribute("aria-label")).toBe("我在本画布的积分消耗 —");
    expect(trigger()?.querySelector(".lucide-user-round")).not.toBeNull();
    expect(dialog()?.isSameNode(openedPanel)).toBe(true);
    expect(dialog()?.querySelector('[aria-label="正在加载积分消耗"]')).not.toBeNull();
    expect(document.activeElement?.isSameNode(switcher())).toBe(true);
    await dom.click(switcher());
    await dom.act(() => personal.resolve());
    await advanceFrame();
    expect(trigger()?.getAttribute("aria-label")).toBe("画布总消耗 75 积分");
    expect(dialog()?.isSameNode(openedPanel)).toBe(true);
    expect(dialog()?.textContent).toContain("画布视频模型");
    expect(dialog()?.textContent).not.toContain("个人视频模型");
    expect(selectedFilter()).toBe("视频");
    expect(document.activeElement?.isSameNode(switcher())).toBe(true);
    delayPersonal = false;
    await dom.click(switcher());
    expect(trigger()?.getAttribute("aria-label")).toBe("我在本画布的积分消耗 70 积分");
    expect(trigger()?.textContent).toBe("70");
    expect(dialog()?.textContent).toContain("个人视频模型");
    expect(dialog()?.textContent).toContain("历史归属可能不完整");
    expect(selectedFilter()).toBe("视频");
    request.mockImplementationOnce(async () => {
      await nextAccount.promise;
      return { total_credits: 0, partial_history: false, categories: [], models: [] } as never;
    });
    await dom.act(() => root.render(component("editor", "2")));
    expect(trigger()?.getAttribute("aria-label")).toBe("我在本画布的积分消耗 —");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(request.mock.calls.at(-1)?.[1]).toEqual({ view: "personal" });
    await dom.act(() => nextAccount.resolve());
    expect(trigger()?.getAttribute("aria-label")).toBe("我在本画布的积分消耗 0 积分");
    expect(trigger()?.textContent).not.toContain("已核实");
  } finally {
    try {
      await dom.act(() => root.unmount());
    } finally {
      personal.resolve();
      nextAccount.resolve();
      request.mockRestore();
      requestFrame.mockRestore();
      cancelFrame.mockRestore();
      await dom.restore();
    }
  }
});

test.each([
  { scope: "canvas", collaborationRole: "editor", room: "project" },
  { scope: "canvas" },
  { scope: "drama" },
] as const)("$scope 失去访问权限后隐藏已有汇总并收起明细", async (props) => {
  const dom = await installCreditUsageDom();
  const { ProjectCreditUsagePill } = await import("@/components/project-credit-usage");
  const { default: service } = await import("@/utils/requests/service");
  const { ApiError } = await import("@/utils/requests/request");
  const { dispatchCanvasRoomMessage } = await import("@/utils/ws/canvas-room");
  let allowed = true;
  const request = spyOn(service, "get").mockImplementation(async () => {
    if (!allowed) throw new ApiError("画布不存在", 30001, 404);
    return { total_credits: 70, partial_history: false, categories: [], models: [] } as never;
  });
  const view = await dom.mount(<ProjectCreditUsagePill {...props} projectId="project" />);
  try {
    await dom.click(view.container.querySelector("button"));
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    allowed = false;
    await dom.act(() => {
      if (props.scope === "canvas" && "room" in props) {
        dispatchCanvasRoomMessage({
          type: "canvas.collaboration",
          channel: "canvas-collaboration:project",
          data: { canvasId: "project" },
        });
      } else {
        dom.win.dispatchEvent(new dom.win.Event("focus"));
      }
    });
    expect(Boolean(view.container.querySelector("button"))).toBe(false);
    expect(Boolean(document.querySelector('[role="dialog"]'))).toBe(false);
  } finally {
    await view.unmount();
    request.mockRestore();
    await dom.restore();
  }
});

test("请求进行中收到的结算事件在请求结束后合并补查", async () => {
  const dom = await installCreditUsageDom();
  const { ProjectCreditUsagePill } = await import("@/components/project-credit-usage");
  const { default: service } = await import("@/utils/requests/service");
  const { notifyDramaChanged } = await import("@/utils/drama/episode-events");
  const first = Promise.withResolvers<void>();
  const response = { total_credits: 15, partial_history: false, categories: [], models: [] };
  const request = spyOn(service, "get").mockImplementation(async () => response as never);
  request.mockImplementationOnce(async () => {
    await first.promise;
    return { ...response, total_credits: 5 } as never;
  });
  const view = await dom.mount(<ProjectCreditUsagePill scope="drama" projectId="current" />);
  try {
    await dom.act(async () => {
      notifyDramaChanged("current");
      notifyDramaChanged("current");
      await Bun.sleep(300);
      expect(request).toHaveBeenCalledTimes(1);
      first.resolve();
    });
    expect(request).toHaveBeenCalledTimes(2);
    expect(view.container.querySelector("button")?.getAttribute("aria-label")).toBe(
      "全剧消耗 15 积分",
    );
  } finally {
    first.resolve();
    await view.unmount();
    request.mockRestore();
    await dom.restore();
  }
});
