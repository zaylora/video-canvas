import { expect, mock, test } from "bun:test";
import { useState } from "react";

import { CanvasHeader } from "@/components/canvas-workbench/canvas-header";
import {
  CanvasSessionProvider,
  createCanvasCapabilities,
  type CanvasSession,
} from "@/components/canvas-workbench/canvas-session";
import { createTerminatedCanvasSession } from "@/hooks/canvas-session-factories";
import { holdExitAnimations, installDom, restoreDomAfterPendingEvents } from "@/tests/helpers/dom";
import type { ConflictReview } from "@/utils/canvas/collaboration-session";

test("公共同步状态仅在会话有权处理冲突时打开冲突面板", async () => {
  const dom = await installDom();
  const open = mock(() => {});
  const retrySync = mock(async () => true);
  const base = createTerminatedCanvasSession({ mode: "collaboration-editor", reason: "revoked" });
  const session: CanvasSession = {
    ...base,
    state: {
      ...base.state,
      ended: false,
      termination: undefined,
      saveStatus: "conflict",
      capabilities: createCanvasCapabilities(["edit-graph", "resolve-conflicts"]),
    },
    commands: { ...base.commands, retrySync },
    conflicts: { open, drafts: [], resolve: () => {}, undoResult: null, dismissUndo: () => {} },
  };
  try {
    const view = await dom.mount(
      <>
        <CanvasSessionProvider value={session}>
          <CanvasHeader syncing>协作操作</CanvasHeader>
        </CanvasSessionProvider>
        <CanvasSessionProvider
          value={{
            ...session,
            state: { ...session.state, capabilities: createCanvasCapabilities(["edit-graph"]) },
          }}
        >
          <CanvasHeader syncing />
        </CanvasSessionProvider>
      </>,
    );
    try {
      const titleRow = view.container.querySelector('[data-slot="canvas-header-title"]');
      const controls = view.container.querySelector('[data-slot="canvas-header-controls"]');
      expect(titleRow?.querySelector('[aria-label="画布名称"]')).not.toBeNull();
      expect(controls?.textContent).toContain("协作操作");
      expect(controls?.classList.contains("overflow-x-auto")).toBe(true);
      const actions = view.container.querySelectorAll<HTMLButtonElement>(
        'button[aria-label="处理协作冲突"]',
      );
      expect(actions).toHaveLength(1);
      expect(actions[0].disabled).toBe(false);
      await dom.click(actions[0]);
      expect(open).toHaveBeenCalledTimes(1);
      expect(retrySync).not.toHaveBeenCalled();
    } finally {
      await view.unmount();
    }
  } finally {
    await restoreDomAfterPendingEvents(dom);
  }
});

test("协作冲突使用清透弹窗，保留定位节点和应用草稿入口", async () => {
  const dom = await installDom();
  const { CollaborationDialogs } = await import("@/pages/canvas/collaboration-dialogs");
  const base = createTerminatedCanvasSession({ mode: "collaboration-editor", reason: "revoked" });
  const resolve = mock(() => {});
  const setConflictsOpen = mock(() => {});
  const locateNode = mock(() => true);
  const session: CanvasSession = {
    ...base,
    collaboration: {
      canvasId: "canvas",
      epoch: 1,
      locateNode,
      hasNode: () => true,
      finishRetirement: () => {},
    },
    conflicts: {
      open: () => {},
      drafts: [
        {
          batch: {
            opId: "move",
            epoch: 1,
            baseRevision: 2,
            changes: [{ kind: "node", id: "node", fields: { position: { x: 10, y: 20 } } }],
          },
          createdAt: Date.now(),
          dependencies: [],
          sent: true,
          reviewRevision: 3,
          conflict: [
            { kind: "node", id: "node", field: "position", revision: 3, value: { x: 30, y: 40 } },
          ],
        },
      ],
      resolve,
      undoResult: null,
      dismissUndo: () => {},
    },
  };
  try {
    const view = await dom.mount(
      <CollaborationDialogs
        session={session}
        modeOpen={false}
        setModeOpen={() => {}}
        historyOpen={false}
        setHistoryOpen={() => {}}
        commentNode={null}
        setCommentNode={() => {}}
        conflictsOpen
        setConflictsOpen={setConflictsOpen}
      />,
    );
    try {
      const panel = dom.win.document.querySelector('[role="dialog"]');
      expect(panel?.classList.contains("bg-chrome")).toBe(true);
      expect(panel?.classList.contains("rounded-2xl")).toBe(true);
      expect(panel?.querySelector("section")?.classList.contains("bg-chrome-hover")).toBe(true);
      const buttons = [...(panel?.querySelectorAll("button") ?? [])];
      await dom.click(buttons.find((item) => item.textContent === "应用我的草稿"));
      expect(resolve).toHaveBeenCalledWith("move", true, 3);
      await dom.click(buttons.find((item) => item.textContent === "定位节点"));
      expect(locateNode).toHaveBeenCalledWith("node");
      expect(setConflictsOpen).toHaveBeenCalledWith(false);
    } finally {
      await view.unmount();
    }
  } finally {
    await restoreDomAfterPendingEvents(dom);
  }
});

test("冲突弹窗保留尚未处理的草稿，最后一笔处理后关闭", async () => {
  const dom = await installDom();
  const { CollaborationDialogs } = await import("@/pages/canvas/collaboration-dialogs");
  const base = createTerminatedCanvasSession({ mode: "collaboration-editor", reason: "revoked" });
  const handled = mock((_id: string, _apply: boolean) => {});
  const draft = (id: string): ConflictReview => ({
    batch: { opId: id, epoch: 1, baseRevision: 2, changes: [] },
    createdAt: Date.now(),
    dependencies: [],
    sent: true,
    reviewRevision: 3,
    conflict: [{ kind: "node", id, field: "data.label", revision: 3, value: id }],
  });
  function Host() {
    const [open, setOpen] = useState(true);
    const [drafts, setDrafts] = useState([draft("第一笔"), draft("第二笔")]);
    return (
      <>
        <button onClick={() => setDrafts([draft("新冲突")])}>收到新冲突</button>
        <button onClick={() => setOpen(true)}>打开冲突</button>
        <CollaborationDialogs
          session={{
            ...base,
            collaboration: {
              canvasId: "canvas",
              epoch: 1,
              hasNode: () => false,
              locateNode: () => false,
              finishRetirement: () => {},
            },
            conflicts: {
              drafts,
              open: () => setOpen(true),
              resolve: (id, apply) => {
                handled(id, apply);
                setDrafts((current) => current.filter((edit) => edit.batch.opId !== id));
              },
              undoResult: null,
              dismissUndo: () => {},
            },
          }}
          modeOpen={false}
          setModeOpen={() => {}}
          historyOpen={false}
          setHistoryOpen={() => {}}
          commentNode={null}
          setCommentNode={() => {}}
          conflictsOpen={open}
          setConflictsOpen={setOpen}
        />
      </>
    );
  }
  const releaseExit = holdExitAnimations(dom);
  try {
    const view = await dom.mount(<Host />);
    try {
      const panel = () => dom.win.document.querySelector('[role="dialog"]');
      const action = (label: string) =>
        [...(panel()?.querySelectorAll("button") ?? [])].find((item) => item.textContent === label);
      expect(panel()?.querySelectorAll("section")).toHaveLength(2);
      await dom.click(action("保留最新内容"));
      expect(handled).toHaveBeenCalledWith("第一笔", false);
      expect(panel()?.hasAttribute("data-open")).toBe(true);
      expect(panel()?.querySelectorAll("section")).toHaveLength(1);
      expect(panel()?.textContent).toContain("第二笔");
      await dom.click(action("应用我的草稿"));
      expect(handled).toHaveBeenCalledWith("第二笔", true);
      expect(panel()?.hasAttribute("data-closed")).toBe(true);
      expect(panel()?.textContent).toContain("第二笔");
      await dom.click(view.container.querySelectorAll("button")[0]);
      expect(panel()?.hasAttribute("data-open")).toBe(false);
      await dom.click(view.container.querySelectorAll("button")[1]);
      expect(panel()?.hasAttribute("data-open")).toBe(true);
      expect(panel()?.textContent).toContain("新冲突");
    } finally {
      await view.unmount();
    }
  } finally {
    releaseExit();
    await restoreDomAfterPendingEvents(dom);
  }
});
