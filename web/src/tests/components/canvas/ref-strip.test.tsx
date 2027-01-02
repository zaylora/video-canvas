import { afterAll, beforeAll, describe, expect, mock, spyOn, test } from "bun:test";

import type { RefStrip as RefStripType } from "@/components/canvas/ref-strip";
import { installDom, type DomEnv } from "@/tests/helpers/dom";

/**
 * 引用条：点上游缩略图是把画布视口飞到那个源节点，不再往提示词里插 chip。
 */

// 引用条会拉官方音色：只拦住底层请求（用完还原），不整模块替换。
// bun 的 mock.module 会跨文件生效，换掉 @/api/official-voice 会让别的测试文件拿到假的接口。
const service = (await import("@/utils/requests/service")).default;
const getSpy = spyOn(service, "get").mockResolvedValue({ items: [], total: 0 } as never);

const located: string[] = [];
const focusNodeModule = await import("@/components/canvas-editor/use-focus-node");
// 只在引用条用例内替换定位，避免后续视口用例拿到假的 useLocateNode。
const locateSpy = spyOn(focusNodeModule, "useLocateNode").mockImplementation(() => (id: string) => {
  located.push(id);
  return true;
});

let dom: DomEnv;
let RefStrip: typeof RefStripType;
beforeAll(async () => {
  dom = await installDom();
  RefStrip = (await import("@/components/canvas/ref-strip")).RefStrip;
});
afterAll(() => {
  dom.restore();
  locateSpy.mockRestore();
  getSpy.mockRestore();
});

describe("引用条上的上游缩略图", () => {
  test("点击定位到画布上的源节点，不插入到提示词", async () => {
    const { container, unmount } = await dom.mount(
      <RefStrip
        items={[
          { id: "n1", kind: "image", label: "图片", src: "https://example.com/a.png", used: true },
        ]}
        manual={[]}
        candidates={() => []}
        onLink={() => {}}
        onUnlink={() => {}}
        uploadKinds={[]}
        onUpload={() => {}}
        onRemoveManual={() => {}}
        errors={[]}
      />,
    );
    const thumb = container.querySelector('button[aria-label^="引用：图片"]');
    expect(thumb?.getAttribute("aria-label")).not.toContain("插入到提示词");
    await dom.click(thumb);
    expect(located).toEqual(["n1"]);
    await unmount();
  });

  test("模型支持参考音频时，+ 菜单提供 音色库入口", async () => {
    const { container, unmount } = await dom.mount(
      <RefStrip
        items={[]}
        manual={[]}
        candidates={() => []}
        onLink={() => {}}
        onUnlink={() => {}}
        uploadKinds={[]}
        onUpload={() => {}}
        officialVoice={{ onPick: () => {} }}
        onRemoveManual={() => {}}
        errors={[]}
      />,
    );
    await dom.click(container.querySelector('button[aria-label="引用画布里的素材"]'));
    await dom.flush();
    expect(dom.win.document.body.textContent).toContain("音色库");
    await unmount();
  });

  test("添加参考图打开现有的画布和上传菜单", async () => {
    const { container, unmount } = await dom.mount(
      <RefStrip
        items={[]}
        manual={[]}
        candidates={() => [{ id: "image", kind: "image", label: "场景图" }]}
        onLink={() => {}}
        onUnlink={() => {}}
        uploadKinds={[{ key: "images", kind: "image", label: "参考图片", maxMb: 10 }]}
        onUpload={() => {}}
        onRemoveManual={() => {}}
        errors={[]}
        referencePrompt={{ action: "添加参考图", hint: "可选画布图片，或上传参考图" }}
      />,
    );
    expect(container.textContent).toContain("可选画布图片");
    await dom.click(container.querySelector('button[aria-label="添加参考图"]'));
    await dom.flush();
    expect(dom.win.document.body.textContent).toContain("场景图");
    expect(dom.win.document.body.textContent).toContain("上传参考素材");
    await unmount();
  });

  describe("参考图的备案菜单和状态角标", () => {
    const mountWithFiling = (run: () => void) =>
      dom.mount(
        <RefStrip
          items={[
            {
              id: "n1",
              kind: "image",
              label: "图一",
              src: "https://example.com/a.png",
              used: true,
            },
          ]}
          manual={[]}
          candidates={() => []}
          onLink={() => {}}
          onUnlink={() => {}}
          uploadKinds={[]}
          onUpload={() => {}}
          onRemoveManual={() => {}}
          errors={[]}
          filingItems={
            new Map([
              [
                "source:n1",
                {
                  status: { label: "当前渠道未备案", tone: "attention" as const },
                  action: { label: "备案这张图", run },
                },
              ],
            ])
          }
        />,
      );

    test("有备案状态时，点缩略图仍是定位到节点，不弹出菜单", async () => {
      located.length = 0;
      const { container, unmount } = await mountWithFiling(() => {});
      const thumb = container.querySelector<HTMLElement>(
        'button[aria-label="引用：图一，点击定位到节点"]',
      );
      expect(thumb).not.toBeNull();
      await dom.click(thumb);
      expect(located).toEqual(["n1"]);
      expect(dom.win.document.querySelector('[data-slot="dropdown-menu-content"]')).toBeNull();
      expect(dom.win.document.body.textContent).not.toContain("生成时必须使用备案");
      await unmount();
    });

    test("点缩略图上的状态角标直接进入备案，不打开菜单", async () => {
      located.length = 0;
      const run = mock(() => {});
      const { container, unmount } = await mountWithFiling(run);
      const badge = container.querySelector<HTMLElement>('button[aria-label="图一：备案这张图"]');
      expect(badge).not.toBeNull();
      await dom.click(badge);
      expect(run).toHaveBeenCalledTimes(1);
      // 点角标只进备案，不会同时定位节点
      expect(located).toEqual([]);
      expect(dom.win.document.querySelector('[data-slot="dropdown-menu-content"]')).toBeNull();
      await unmount();
    });
  });
});
