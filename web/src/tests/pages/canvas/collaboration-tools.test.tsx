import { expect, mock, spyOn, test } from "bun:test";

import { installDom, installStaticMotionDom } from "@/tests/helpers/dom";
import service from "@/utils/requests/service";

test("协作小镜在打开面板前恢复待审批与后台进度，只通知当前画布并在离开后清理", async () => {
  const dom = await installDom();
  const { MemoryRouter, Routes, Route } = await import("react-router");
  const { default: CollaborationPage } = await import("@/pages/canvas/collaboration");
  const { useAgentStore } = await import("@/store/agent");
  const { useAgentSettings } = await import("@/store/agent-settings");
  const savedAgent = useAgentStore.getState();
  const { pet } = useAgentSettings.getState();
  useAgentSettings.setState({ pet: { ...pet, mode: "hidden" } });
  const canvas = {
    id: "agent-background",
    title: "后台反馈画布",
    revision: 8,
    payload_json: { nodes: [], edges: [] },
  };
  const sessionId = "agent-background-session";
  const approval = {
    session_id: sessionId,
    canvas_id: canvas.id,
    run_id: "background-run",
    seq: 1,
    type: "approval.created",
    data: { id: "approval", run_id: "background-run", kind: "generate", status: "pending" },
    created_at: "2026-01-01T00:00:00Z",
  };
  const runStatus = {
    ...approval,
    seq: 2,
    type: "run.status",
    data: { status: "waiting_approval" },
  };
  const get = spyOn(service, "get").mockImplementation(async (url) => {
    if (url.endsWith("/mentions")) return { items: [] };
    if (url.endsWith("/collaboration"))
      return { role: "editor", canGenerate: true, epoch: 1, canvas };
    if (url.endsWith("/history")) return { events: [approval, runStatus] };
    if (url.endsWith("/watches"))
      return { items: [{ batch_id: "batch", state: "waiting", total: 3, settled: 1, tasks: [] }] };
    if (url.endsWith("/events"))
      return { role: "editor", canGenerate: true, epoch: 1, revision: 8, events: [] };
    if (url.endsWith("/agent/sessions"))
      return [{ id: sessionId, canvas_id: canvas.id, mode: "all", last_seq: 2 }];
    return [];
  });
  const notices: string[] = [];
  const previousNotification = Object.getOwnPropertyDescriptor(globalThis, "Notification");
  Object.defineProperty(globalThis, "Notification", {
    configurable: true,
    value: class {
      static permission = "granted";
      constructor(title: string) {
        notices.push(title);
      }
    },
  });
  Object.defineProperty(document, "hidden", { configurable: true, value: true });
  const sendSettled = (seq: number, canvasId = canvas.id) =>
    useAgentStore
      .getState()
      .handleEvent(
        { ...approval, seq, canvas_id: canvasId, type: "tasks.settled", data: { steer: false } },
        { live: true },
      );
  try {
    const view = await dom.mount(
      <MemoryRouter initialEntries={[`/canvas/${canvas.id}/collaboration`]}>
        <Routes>
          <Route path="/canvas/:id/collaboration" element={<CollaborationPage />} />
        </Routes>
      </MemoryRouter>,
    );
    try {
      expect(view.container.querySelector("[data-agent-docked]")).toBeNull();
      await dom.flush();
      expect(document.title).toContain("待批准");
      expect(notices).toEqual([]);
      await dom.act(() => {
        useAgentStore.getState().handleEvent({
          ...approval,
          seq: 3,
          type: "approval.decided",
          data: { ...approval.data, status: "approved" },
        });
      });
      expect(document.title).toContain("1/3");
      await dom.act(() => sendSettled(4, "other-canvas"));
      await dom.act(() => sendSettled(5));
      expect(notices).toEqual(["后台反馈画布：生成已完成，Agent 正在验收"]);
    } finally {
      await view.unmount();
    }
    sendSettled(6);
    expect(notices).toHaveLength(1);
  } finally {
    get.mockRestore();
    useAgentStore.setState(savedAgent);
    useAgentSettings.setState({ pet });
    if (previousNotification)
      Object.defineProperty(globalThis, "Notification", previousNotification);
    else Reflect.deleteProperty(globalThis, "Notification");
    dom.restore();
  }
});

test("同一视频模型在个人和协作节点显示相同的生成方式，并按会话授权提交", async () => {
  const dom = await installStaticMotionDom();
  const { ReactFlowProvider } = await import("@xyflow/react");
  const { MemoryRouter, Routes, Route } = await import("react-router");
  const { default: CollaborationPage } = await import("@/pages/canvas/collaboration");
  const { Flow } = await import("@/pages/canvas/flow");
  const { mapCanvasProject } = await import("@/api/canvas");
  const { useModelsStore } = await import("@/store/models");
  const { useAgentSettings } = await import("@/store/agent-settings");
  const byKind = useModelsStore.getState().byKind;
  const { pet } = useAgentSettings.getState();
  useModelsStore.setState({ byKind: {} });
  useAgentSettings.setState({ pet: { ...pet, mode: "hidden" } });
  const canvas = {
    id: "video-mode-parity",
    title: "视频模式一致性",
    revision: 8,
    payload_json: {
      nodes: [
        {
          id: "video-node",
          type: "canvas",
          position: { x: 20, y: 20 },
          data: {
            kind: "video",
            label: "视频",
            model: "video-parity",
            prompt: "镜头平稳推进",
            src: "/test/video.mp4",
            assetId: "12",
            status: "done",
            mediaType: "video",
          },
        },
      ],
      edges: [],
    },
  };
  let canGenerate = true;
  const get = spyOn(service, "get").mockImplementation(async (url, params) => {
    if (url.endsWith("/mentions")) return { items: [] };
    if (url.endsWith("/collaboration"))
      return { role: "editor", canGenerate, canCopyToLibrary: canGenerate, epoch: 1, canvas };
    if (url.endsWith("/events"))
      return {
        role: "editor",
        canGenerate,
        canCopyToLibrary: canGenerate,
        epoch: 1,
        revision: 8,
        events: [],
      };
    if (url === "/models" && (params as { kind?: string })?.kind === "video")
      return [
        {
          key: "video-parity",
          kind: "video",
          label: "同一视频模型",
          pricing: { billing: "per_call", unit: 1 },
          capabilities: { ops: ["t2v", "i2v", "omni"] },
        },
      ];
    return [];
  });
  try {
    for (const mode of ["personal", "authorized", "restricted"]) {
      canGenerate = mode !== "restricted";
      const path = `/canvas/${canvas.id}${mode === "personal" ? "" : "/collaboration"}`;
      const mounted = await dom.mount(
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route
              path="/canvas/:id"
              element={
                <ReactFlowProvider>
                  <Flow canvas={mapCanvasProject(canvas)} recovery={null} onConflict={() => {}} />
                </ReactFlowProvider>
              }
            />
            <Route path="/canvas/:id/collaboration" element={<CollaborationPage />} />
          </Routes>
        </MemoryRouter>,
      );
      try {
        const node = mounted.container.querySelector('[data-id="video-node"]');
        expect(node).toBeTruthy();
        await dom.click(node);
        const tabs = mounted.container.querySelectorAll('[aria-label="生成方式"] [role="tab"]');
        expect([...tabs].map((tab) => tab.textContent)).toEqual([
          "文生视频",
          "图生视频",
          "全能参考",
        ]);
        expect(mounted.container.textContent).toContain("同一视频模型");
        const send = mounted.container.querySelector<HTMLButtonElement>(
          'button[aria-label="开始生成"]',
        );
        expect(send?.disabled).toBe(mode === "restricted");
        expect(mounted.container.textContent?.includes("发起生成需画布所有者授权")).toBe(
          mode === "restricted",
        );
        const add = document.querySelector<HTMLButtonElement>(
          mode === "restricted"
            ? 'button[aria-label="加入资产库需所有者授权"]'
            : 'button[aria-label="加入资产库"]',
        );
        expect(add?.getAttribute("aria-disabled")).toBe(mode === "restricted" ? "true" : null);
        if (mode === "restricted") {
          await dom.click(add);
          expect(document.querySelector('[role="dialog"]')).toBeNull();
        }
      } finally {
        await mounted.unmount();
        const editorStyle = () => dom.win.document.head.querySelector("style[data-tiptap-style]");
        const deadline = Date.now() + 1000;
        while (editorStyle() && Date.now() < deadline) await dom.flush();
        expect(editorStyle()).toBeNull();
      }
    }
  } finally {
    get.mockRestore();
    useModelsStore.setState({ byKind });
    useAgentSettings.setState({ pet });
    dom.restore();
  }
});

test("个人和协作共用工具、背景切换及小镜停靠布局", async () => {
  const dom = await installDom();
  if (!dom.win.customElements.get("number-flow-react")) {
    dom.win.customElements.define(
      "number-flow-react",
      class extends dom.win.HTMLElement {
        willUpdate() {}
        didUpdate() {}
      },
    );
  }
  const { ReactFlowProvider } = await import("@xyflow/react");
  const { MemoryRouter, Routes, Route } = await import("react-router");
  const { default: CollaborationPage } = await import("@/pages/canvas/collaboration");
  const { Flow } = await import("@/pages/canvas/flow");
  const { mapCanvasProject } = await import("@/api/canvas");
  const { useAgentSettings } = await import("@/store/agent-settings");
  const { useSettingsStore } = await import("@/store");
  const { pet, docked, dockWidth } = useAgentSettings.getState();
  const { background, updateSettings } = useSettingsStore.getState();
  useAgentSettings.setState({ pet: { ...pet, mode: "hidden" }, docked: true, dockWidth: 400 });
  const raw = {
    id: "toolbar-parity",
    title: "画布",
    revision: 8,
    created_at: "",
    updated_at: "",
    payload_json: { nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 0.14 } },
  };
  const get = spyOn(service, "get").mockImplementation(async (url) => {
    if (url.endsWith("/collaboration")) return { role: "owner", epoch: 1, canvas: raw };
    if (url.endsWith("/events")) return { role: "owner", epoch: 1, revision: 8, events: [] };
    if (url.endsWith("/agent/sessions")) return [];
    if (url === "/agent/models")
      return [{ key: "test-model", name: "测试模型", vision: false, context_window: 0 }];
    return { items: [] };
  });
  const labels: string[][] = [];
  try {
    for (const mode of ["personal", "collaboration-editor"]) {
      updateSettings("background", "dots");
      const path = mode === "personal" ? `/canvas/${raw.id}` : `/canvas/${raw.id}/collaboration`;
      const mounted = await dom.mount(
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route
              path="/canvas/:id"
              element={
                <ReactFlowProvider>
                  <Flow canvas={mapCanvasProject(raw)} recovery={null} onConflict={() => {}} />
                </ReactFlowProvider>
              }
            />
            <Route path="/canvas/:id/collaboration" element={<CollaborationPage />} />
          </Routes>
        </MemoryRouter>,
      );
      try {
        const workbench = mounted.container.querySelector(`[data-canvas-workbench="${mode}"]`);
        expect(workbench).not.toBeNull();
        const stage = mounted.container.querySelector("[data-canvas-root]");
        const headerZone = workbench!.querySelector('[data-position="top-left"]');
        const accountZone = workbench!.querySelector('[data-position="top-right"]');
        expect(headerZone?.parentElement).toBe(accountZone?.parentElement);
        expect(headerZone?.parentElement?.getAttribute("data-slot")).toBe("canvas-workbench-top");
        expect(headerZone?.querySelector('[aria-label="画布名称"]')).not.toBeNull();
        expect(Boolean(headerZone?.querySelector('[aria-label="导出画布"]'))).toBe(false);
        expect(Boolean(headerZone?.querySelector('[aria-label="归档画布"]'))).toBe(false);
        await dom.click(headerZone?.querySelector('[aria-label="画布菜单"]'));
        const menuLabels = [...document.querySelectorAll('[role="menuitem"]')].map((item) =>
          item.textContent?.trim(),
        );
        expect(menuLabels).toEqual(expect.arrayContaining(["共享画布", "导出画布", "归档画布"]));
        expect(menuLabels.includes("关闭协作")).toBe(mode === "collaboration-editor");
        if (mode === "collaboration-editor") {
          const retireItem = [...document.querySelectorAll('[role="menuitem"]')].find(
            (item) => item.textContent?.trim() === "关闭协作",
          );
          expect(retireItem?.querySelector("svg")).not.toBeNull();
        }
        await dom.act(async () =>
          window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
        );
        expect(headerZone?.querySelector('[aria-label="小镜"]')).toBeNull();
        expect(
          workbench!.querySelector('[data-position="bottom-right"] [aria-label="小镜"]'),
        ).not.toBeNull();
        expect(
          workbench!.querySelector('[data-position="bottom-left"] [aria-label="视图设置"]'),
        ).toBeNull();
        const start = workbench!.querySelector('[aria-label="从一个节点开始"]');
        expect(start?.querySelectorAll("button")).toHaveLength(4);
        const controls = Array.from(
          workbench!.querySelectorAll(
            "[data-canvas-edit-toolbar] [aria-label], [data-position='bottom-left'] [aria-label]",
          ),
        );
        labels.push(controls.map((control) => control.getAttribute("aria-label") ?? ""));
        for (const [key, name] of [
          ["h", "抓手"],
          ["v", "选择"],
        ]) {
          await dom.act(async () => {
            window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
          });
          expect(
            workbench!.querySelector(`[aria-label="${name}"]`)?.getAttribute("aria-checked"),
          ).toBe("true");
        }
        await dom.act(async () => {
          window.dispatchEvent(new KeyboardEvent("keydown", { key: "/", ctrlKey: true }));
        });
        const dock = mounted.container.querySelector('[data-agent-docked][aria-label="小镜"]');
        expect(dock).not.toBeNull();
        expect(dock?.classList.contains("bg-chrome")).toBe(true);
        expect(dock?.querySelector("header [data-slot=logo]")).not.toBeNull();
        expect(stage?.contains(workbench)).toBe(true);
        expect(dock?.closest("[data-canvas-root]")).toBeNull();
        expect(dock?.closest("[data-canvas-root] + div")?.previousElementSibling).toBe(stage);
        for (const label of ["新对话", "改为浮窗", "Agent 设置", "收起 Agent"]) {
          expect(dock?.querySelector(`[aria-label="${label}"]`)).not.toBeNull();
        }
        expect(dock?.querySelector('[contenteditable="true"]')).not.toBeNull();

        const backgroundControl = (label: string) =>
          workbench!.querySelector(
            `[data-position="bottom-left"] [role="radio"][aria-label="${label}"]`,
          );
        const dots = backgroundControl("点阵背景");
        const none = backgroundControl("无背景");
        expect(
          stage?.querySelector<HTMLElement>(".react-flow__viewport")?.style.transform,
        ).toContain("scale(0.14)");
        for (const preference of ["none", "dots", "none", "dots"] as const) {
          await dom.click(preference === "dots" ? dots : none);
          expect(dots?.getAttribute("aria-checked")).toBe(String(preference === "dots"));
          expect(none?.getAttribute("aria-checked")).toBe(String(preference === "none"));
          expect(useSettingsStore.getState().background).toBe(preference);
          const layer = stage?.querySelector(".react-flow__background");
          if (preference === "dots") {
            expect(layer?.querySelector("circle")?.getAttribute("r")).toBe("1");
            expect(
              Number(layer?.querySelector("pattern")?.getAttribute("width")),
            ).toBeGreaterThanOrEqual(10);
          } else {
            expect(layer).toBeNull();
          }
        }
        await dom.act(async () => updateSettings("background", "cross"));
        expect(none?.getAttribute("aria-checked")).toBe("false");
        expect(dots?.getAttribute("aria-checked")).toBe("false");
        await dom.click(dots);
        expect(dots?.getAttribute("aria-checked")).toBe("true");
        expect(useSettingsStore.getState().background).toBe("dots");
      } finally {
        await mounted.unmount();
        await new Promise<void>((resolve) => dom.win.requestAnimationFrame(() => resolve()));
      }
    }
    expect(labels[0]).toContain("任务历史");
    expect(labels[0]).toEqual(labels[1]);
  } finally {
    get.mockRestore();
    useAgentSettings.setState({ pet, docked, dockWidth });
    updateSettings("background", background);
    dom.restore();
  }
});

test.each([
  ["owner", false, true],
  ["editor", true, true],
  ["editor", false, false],
  ["viewer", false, false],
] as const)(
  "%s（成员生成授权 %p）的主题、视图设置、快捷键及积分入口",
  async (role, grant, showCredits) => {
    const dom = await installDom();
    dom.win.Element.prototype.getAnimations = () => [];
    const { MemoryRouter, Routes, Route } = await import("react-router");
    const { default: CollaborationPage } = await import("@/pages/canvas/collaboration");
    const { default: SharedCanvasReader } = await import("@/pages/canvas/shared-reader");
    const { initTheme, useSettingsStore } = await import("@/store");
    const { useWsStore } = await import("@/store/ws");
    const { useAgentSettings } = await import("@/store/agent-settings");
    const { dispatchCanvasRoomMessage } = await import("@/utils/ws/canvas-room");
    const pet = useAgentSettings.getState().pet;
    useAgentSettings.setState({ pet: { ...pet, mode: "hidden" } });
    const preferences = useSettingsStore.getState();
    preferences.updateSettings("theme", "light");
    preferences.setDefaultModel("image", "personal-model");
    const connection = useWsStore.getState().connection;
    useWsStore.setState({ connection: "connected" });
    const canvas = {
      id: "workspace",
      title: "协作画布",
      revision: 8,
      collaboration_epoch: 1,
      collaboration_active: true,
      payload_json: { nodes: [], edges: [] },
    };
    let taskStatus = "running";
    const get = spyOn(service, "get").mockImplementation(async (url) => {
      if (url === "/agent/models") return [];
      if (url.endsWith("/agent/sessions")) return [];
      if (url.endsWith("/events"))
        return { role, canGenerate: grant, epoch: 1, revision: 8, events: [] };
      if (url.endsWith("/reader")) return canvas;
      if (url.endsWith("/collaboration")) return { role, canGenerate: grant, epoch: 1, canvas };
      if (url.endsWith("/collaboration/tasks"))
        return {
          items: [
            {
              id: "task",
              nodeId: "node",
              kind: "image",
              status: taskStatus,
              updatedAt: "2026-01-01T00:00:00Z",
              credits: 55,
              model_id: "private-model",
            },
          ],
        };
      return { items: [] };
    });
    const view = await dom.mount(
      <MemoryRouter initialEntries={["/canvas/workspace/collaboration"]}>
        <Routes>
          <Route path="/canvas/:id/collaboration" element={<CollaborationPage />} />
          <Route path="/canvas/:id/reader" element={<SharedCanvasReader />} />
        </Routes>
      </MemoryRouter>,
    );
    try {
      expect(
        view.container.querySelector(
          `[data-canvas-workbench="${role === "viewer" ? "shared-viewer" : "collaboration-editor"}"]`,
        ),
      ).not.toBeNull();
      const title = view.container.querySelector<HTMLInputElement>('[aria-label="画布名称"]');
      expect(title?.value).toBe("协作画布");
      expect(title?.readOnly).toBe(role !== "owner");
      if (role === "editor") {
        await dom.click(view.container.querySelector('[aria-label="画布菜单"]'));
        const leaveItem = [...document.querySelectorAll('[role="menuitem"]')].find(
          (item) => item.textContent?.trim() === "退出协作",
        );
        expect(leaveItem?.querySelector("svg")).toBeTruthy();
        await dom.act(async () =>
          window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
        );
      }
      expect(Boolean(view.container.querySelector('[aria-label="从一个节点开始"]'))).toBe(
        role !== "viewer",
      );
      expect(Boolean(view.container.querySelector('[aria-label="归档画布"]'))).toBe(false);
      const assistant = view.container.querySelector(
        '[data-position="bottom-right"] [aria-label="小镜"]',
      );
      expect(Boolean(assistant)).toBe(showCredits);
      if (showCredits) expect(assistant?.getAttribute("aria-disabled")).toBe("true");
      expect(get.mock.calls.some(([url]) => url === "/agent/models")).toBe(showCredits);
      expect(get.mock.calls.some(([url]) => url.endsWith("/agent/sessions"))).toBe(showCredits);
      const credits = view.container.querySelector('[data-position="top-right"]');
      expect(credits?.querySelector('[aria-label="账户"]') !== null).toBe(true);
      expect(credits?.querySelector('button[aria-label^="我的积分"]') !== null).toBe(showCredits);
      await dom.click(credits?.querySelector('[aria-label="更多"]'));
      const canvasSettings = [...document.querySelectorAll('[role="menuitem"]')].find(
        (item) => item.textContent?.trim() === "画布设置",
      );
      expect(Boolean(canvasSettings)).toBe(true);
      expect(
        [...document.querySelectorAll('[role="menuitem"]')].some(
          (item) => item.textContent?.trim() === "主题",
        ),
      ).toBe(false);
      await dom.act(async () =>
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
      );
      if (showCredits) {
        expect(credits?.textContent).not.toContain("我的积分");
        expect(credits?.querySelector('[title="实时进度已连接"]')).toBeNull();
        await dom.click(credits?.querySelector('button[aria-label^="我的积分"]'));
        expect(document.body.textContent).toContain("总余额");
        await dom.act(async () =>
          window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
        );
      }
      await dom.click(canvasSettings);
      await dom.flush();
      const settingsDialog = () =>
        [...document.querySelectorAll('[role="dialog"]')].find((dialog) =>
          dialog.textContent?.includes("画布设置"),
        )!;
      const settingsButton = (label: string) =>
        [...settingsDialog().querySelectorAll("button")].find(
          (item) => item.textContent?.trim() === label,
        );
      expect(settingsDialog().classList.contains("bg-chrome")).toBe(true);
      expect(settingsDialog().textContent).toContain("画布设置");
      expect(settingsDialog().textContent?.includes("模型设置")).toBe(showCredits);
      await dom.click(settingsButton("通用设置"));
      expect(settingsButton("浅色")?.getAttribute("aria-pressed")).toBe("true");
      await dom.click(settingsButton("深色"));
      expect(useSettingsStore.getState().theme).toBe("dark");
      expect(document.documentElement.classList.contains("dark")).toBe(true);
      expect(settingsButton("深色")?.getAttribute("aria-pressed")).toBe("true");
      await dom.click(settingsButton("浅色"));
      expect(useSettingsStore.getState().theme).toBe("light");
      expect(document.documentElement.classList.contains("dark")).toBe(false);
      await dom.click(settingsButton("跟随系统"));
      expect(useSettingsStore.getState().theme).toBe("system");
      expect(settingsButton("跟随系统")?.getAttribute("aria-pressed")).toBe("true");
      await dom.click(settingsButton("画布设置"));
      expect(settingsDialog().textContent?.includes("智能对齐与吸附")).toBe(role !== "viewer");
      await dom.click(settingsButton("缩放画布"));
      expect(useSettingsStore.getState().wheelMode).toBe("zoom");
      await dom.click(settingsButton("十字"));
      expect(useSettingsStore.getState().background).toBe("cross");
      if (role !== "viewer") {
        const alignment = settingsDialog().querySelector('[role="switch"]');
        expect(alignment?.getAttribute("aria-checked")).toBe("true");
        await dom.click(alignment);
        expect(useSettingsStore.getState().collaborationAlignment).toBe(false);
      }
      if (!showCredits) {
        await dom.click(settingsButton("恢复默认"));
        expect(useSettingsStore.getState().defaultModels.image).toBe("personal-model");
        expect(useSettingsStore.getState().wheelMode).toBe("pan");
      }
      expect(get.mock.calls.some(([url]) => url.includes("/settings"))).toBe(false);
      await dom.click(settingsDialog().querySelector('[data-slot="dialog-close"]'));
      await dom.flush();
      if (role === "owner") {
        await dom.click(
          view.container.querySelector('[data-position="bottom-left"] [aria-label="快捷键"]'),
        );
      } else {
        await dom.act(async () =>
          window.dispatchEvent(new KeyboardEvent("keydown", { key: "?", bubbles: true })),
        );
      }
      const dialog = [...document.querySelectorAll('[role="dialog"]')].find((item) =>
        item.textContent?.includes("快捷键"),
      );
      expect(dialog?.classList.contains("bg-chrome")).toBe(true);
      expect(dialog?.textContent).toContain("快捷键");
      expect(dialog?.textContent?.includes("发送生成")).toBe(showCredits);
      expect(dialog?.textContent?.includes("撤销 / 重做")).toBe(role !== "viewer");
      expect(dialog?.textContent).toContain("适应画布");
      expect(dialog?.textContent?.includes("Shift + 拖空白")).toBe(role !== "viewer");
      const taskButton = view.container.querySelector('[aria-label="任务历史"]');
      expect(taskButton !== null).toBe(role !== "viewer");
      if (role !== "viewer") {
        await dom.click(document.querySelector('[role="dialog"] button[aria-label="关闭"]'));
        await dom.click(taskButton);
        expect(document.body.textContent).toContain("生成中");
        expect(document.body.textContent).not.toContain("private-model");
        expect(get.mock.calls.some(([url]) => url.endsWith("/generation-tasks"))).toBe(false);
        expect(get).toHaveBeenCalledWith(
          "/canvas/workspace/collaboration/tasks",
          { epoch: 1, includeGeneration: true },
          expect.objectContaining({ signal: expect.any(AbortSignal) }),
        );
        const publish = (epoch: number) =>
          dispatchCanvasRoomMessage({
            type: "canvas.tasks_changed",
            channel: "canvas-collaboration:workspace",
            data: {
              canvasId: "workspace",
              epoch,
            },
          });
        const taskReads = () =>
          get.mock.calls.filter(([url]) => url.endsWith("/collaboration/tasks")).length;
        const readsBefore = taskReads();
        taskStatus = "succeeded";
        await dom.act(async () => publish(2));
        expect(taskReads()).toBe(readsBefore);
        await dom.act(async () => publish(1));
        expect(taskReads()).toBe(readsBefore + 1);
        expect(document.body.textContent).not.toContain("生成中");
        await dom.click(document.querySelector('[role="dialog"] button[aria-label="关闭"]'));
        await dom.act(async () => publish(1));
        expect(taskReads()).toBe(readsBefore + 1);
      }
      expect(get.mock.calls.some(([url]) => url.endsWith("/collaboration/tasks"))).toBe(
        role !== "viewer",
      );
    } finally {
      await view.unmount();
      await new Promise<void>((resolve) => dom.win.requestAnimationFrame(() => resolve()));
      useSettingsStore.setState(preferences);
      useAgentSettings.setState({ pet });
      initTheme();
      useWsStore.setState({ connection });
      get.mockRestore();
      dom.restore();
    }
  },
);

test.each(["owner", "editor"] as const)(
  "%s 可以在公共工具栏切换抓手和选择，快捷键同步选中状态",
  async (role) => {
    const dom = await installDom();
    const { MemoryRouter, Routes, Route } = await import("react-router");
    const { default: CollaborationPage } = await import("@/pages/canvas/collaboration");
    const get = spyOn(service, "get").mockImplementation(async (url) => {
      if (url.endsWith("/events")) return { role, epoch: 1, revision: 8, events: [] };
      if (!url.endsWith("/collaboration")) return { items: [] };
      return {
        role,
        epoch: 1,
        canvas: {
          id: "workspace",
          title: "协作画布",
          revision: 8,
          payload_json: { nodes: [], edges: [] },
        },
      };
    });
    const view = await dom.mount(
      <MemoryRouter initialEntries={["/canvas/workspace/collaboration"]}>
        <Routes>
          <Route path="/canvas/:id/collaboration" element={<CollaborationPage />} />
        </Routes>
      </MemoryRouter>,
    );
    try {
      const capsule = view.container.querySelector(
        '[data-position="left-center"] [data-slot="chrome-pill"]',
      );
      const smart = capsule?.querySelector('[aria-label="智能"]');
      const select = capsule?.querySelector('[aria-label="选择"]');
      const pan = capsule?.querySelector('[aria-label="抓手"]');
      const workspace = view.container.querySelector("[data-tool]");
      const press = (key: string) =>
        dom.act(async () => {
          window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
        });
      expect(smart?.getAttribute("aria-checked")).toBe("true");
      expect(smart?.getAttribute("aria-description")).toContain("Shift");
      expect(workspace?.getAttribute("data-tool")).toBe("smart");
      expect(select?.getAttribute("aria-checked")).toBe("false");
      expect(pan?.getAttribute("aria-checked")).toBe("false");
      await dom.click(pan);
      expect(workspace?.getAttribute("data-tool")).toBe("pan");
      expect(pan?.getAttribute("aria-checked")).toBe("true");
      await dom.click(select);
      expect(workspace?.getAttribute("data-tool")).toBe("select");
      await press("h");
      expect(pan?.getAttribute("aria-checked")).toBe("true");
      await press("v");
      expect(select?.getAttribute("aria-checked")).toBe("true");
      await press("Escape");
      expect(smart?.getAttribute("aria-checked")).toBe("true");
      await press("h");
      await dom.click(smart);
      expect(workspace?.getAttribute("data-tool")).toBe("smart");
    } finally {
      await view.unmount();
      await new Promise<void>((resolve) => dom.win.requestAnimationFrame(() => resolve()));
      get.mockRestore();
      dom.restore();
    }
  },
);

test("编辑成员的协作工具栏提供与个人画布一致的创作及素材入口", async () => {
  const dom = await installDom();
  const { MemoryRouter, Routes, Route } = await import("react-router");
  const { default: CollaborationPage } = await import("@/pages/canvas/collaboration");
  const get = spyOn(service, "get").mockImplementation(async (url) => {
    if (url.endsWith("/mentions")) return { items: [] };
    if (url.endsWith("/events")) return { role: "editor", epoch: 1, revision: 8, events: [] };
    return {
      role: "editor",
      epoch: 1,
      canvas: {
        id: "workspace",
        title: "协作画布",
        revision: 8,
        payload_json: { nodes: [], edges: [] },
      },
    };
  });
  const filePicker = mock(() => {});
  const undo = spyOn(service, "post").mockImplementation(async (_url, body) => ({
    ...(body as object),
    revision: 8,
  }));
  const click = spyOn(dom.win.HTMLInputElement.prototype, "click").mockImplementation(filePicker);
  const view = await dom.mount(
    <MemoryRouter initialEntries={["/canvas/workspace/collaboration"]}>
      <Routes>
        <Route path="/canvas/:id/collaboration" element={<CollaborationPage />} />
      </Routes>
    </MemoryRouter>,
  );
  try {
    const trigger = view.container.querySelector('button[aria-label="添加节点"]');
    const assets = view.container.querySelector('button[aria-label="资产库"]');
    expect(trigger?.closest('[data-slot="chrome-zone"]')?.getAttribute("data-position")).toBe(
      "left-center",
    );
    expect(assets?.closest('[data-slot="chrome-zone"]')?.getAttribute("data-position")).toBe(
      "left-center",
    );
    expect(view.container.querySelector('[data-position="left-center"]')).not.toBeNull();
    await dom.click(
      view.container.querySelector('[data-position="left-center"] [aria-label="撤销"]'),
    );
    expect(undo).toHaveBeenCalledWith(
      "/canvas/workspace/collaboration/undo",
      { epoch: 1, opId: expect.any(String) },
      { silent: true, signal: expect.any(AbortSignal) },
    );
    await dom.click(document.querySelector('[role="dialog"] button[aria-label="关闭"]'));
    await dom.click(trigger);
    const entries = [...document.querySelectorAll('[role="menuitem"]')];
    expect(entries.map((entry) => entry.textContent)).toEqual(
      expect.arrayContaining(["分镜表", "导演台", "角色卡", "上传素材", "从资产库添加"]),
    );
    await dom.click(entries.find((entry) => entry.textContent === "上传素材"));
    expect(filePicker).toHaveBeenCalledTimes(1);
    await dom.click(trigger);
    await dom.click(
      [...document.querySelectorAll('[role="menuitem"]')].find(
        (entry) => entry.textContent === "从资产库添加",
      ),
    );
    expect(
      [...document.querySelectorAll('[role="dialog"]')].some((dialog) =>
        dialog.textContent?.includes("个人资产库"),
      ),
    ).toBe(true);
  } finally {
    await view.unmount();
    await new Promise<void>((resolve) => dom.win.requestAnimationFrame(() => resolve()));
    click.mockRestore();
    undo.mockRestore();
    get.mockRestore();
    dom.restore();
  }
});
