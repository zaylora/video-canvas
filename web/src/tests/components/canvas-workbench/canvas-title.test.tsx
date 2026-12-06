import { expect, mock, test } from "bun:test";
import { installDom, restoreDomAfterPendingEvents } from "@/tests/helpers/dom";
import { CanvasTitle } from "@/components/canvas-workbench/canvas-title";

test("标题保存失败后保留最终文本，重试成功后清除错误", async () => {
  const dom = await installDom();
  const rename = mock(async (_title: string) => true).mockResolvedValueOnce(false);
  try {
    const view = await dom.mount(<CanvasTitle title="原名" onRename={rename} />);
    try {
      const input = view.container.querySelector("input")!;
      await dom.act(async () => {
        input.focus();
        Object.getOwnPropertyDescriptor(dom.win.HTMLInputElement.prototype, "value")!.set!.call(
          input,
          "待保存名称",
        );
        input.dispatchEvent(new dom.win.Event("input", { bubbles: true }));
        input.blur();
      });
      expect(input.value).toBe("待保存名称");
      const retry = view.container.querySelector<HTMLButtonElement>('[aria-label="重试改名"]');
      expect(retry).not.toBeNull();
      await dom.act(async () => retry!.click());
      expect(rename.mock.calls).toEqual([["待保存名称"], ["待保存名称"]]);
      expect(view.container.querySelector('[aria-label="重试改名"]')).toBeNull();
    } finally {
      await view.unmount();
    }
  } finally {
    await restoreDomAfterPendingEvents(dom);
  }
});

test("标题在输入法组字时失焦，等最终文字再提交；Esc 不保存", async () => {
  const dom = await installDom();
  const names: string[] = [];
  try {
    const view = await dom.mount(
      <CanvasTitle title="原名" onRename={(name) => names.push(name)} />,
    );
    const input = view.container.querySelector("input")!;
    const edit = (value: string) => {
      Object.getOwnPropertyDescriptor(dom.win.HTMLInputElement.prototype, "value")!.set!.call(
        input,
        value,
      );
      input.dispatchEvent(new dom.win.Event("input", { bubbles: true }));
    };
    try {
      await dom.act(async () => input.focus());
      await dom.act(async () => {
        input.dispatchEvent(new dom.win.CompositionEvent("compositionstart", { bubbles: true }));
        edit("zhong");
      });
      await dom.act(async () => input.blur());
      expect(names).toEqual([]);
      await dom.act(async () => {
        edit("中文标题");
        input.dispatchEvent(new dom.win.CompositionEvent("compositionend", { bubbles: true }));
      });
      expect(names).toEqual(["中文标题"]);
      await dom.act(async () => input.focus());
      await dom.act(async () => edit("不要保存"));
      await dom.act(async () =>
        input.dispatchEvent(new dom.win.KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
      );
      expect(input.value).toBe("原名");
      expect(names).toEqual(["中文标题"]);
      await dom.act(async () => input.focus());
      await dom.act(async () => edit("Enter 提交"));
      await dom.act(async () =>
        input.dispatchEvent(new dom.win.KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
      );
      expect(names).toEqual(["中文标题", "Enter 提交"]);
    } finally {
      await view.unmount();
    }
  } finally {
    await restoreDomAfterPendingEvents(dom);
  }
});
