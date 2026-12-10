import { expect, mock, test } from "bun:test";

import { installDom } from "@/tests/helpers/dom";

test("集数网格复用工作室按钮样式并暴露选中状态", async () => {
  const dom = await installDom();
  const { EpisodeGrid } = await import("@/components/canvas/episode-grid");
  const onToggle = mock(() => {});
  const { container, unmount } = await dom.mount(
    <EpisodeGrid
      episodes={[
        { no: 1, title: "第一集" },
        { no: 2, title: "第二集" },
      ]}
      selected={[1]}
      onToggle={onToggle}
    />,
  );
  try {
    const [first, second] = container.querySelectorAll("button");
    expect(first?.getAttribute("aria-pressed")).toBe("true");
    expect(second?.getAttribute("aria-pressed")).toBe("false");
    expect(first?.title).toBe("第一集");
    await dom.click(second);
    expect(onToggle).toHaveBeenCalledWith(2);
  } finally {
    await unmount();
    dom.restore();
  }
});

test("禁用状态不能切换集数", async () => {
  const dom = await installDom();
  const { EpisodeGrid } = await import("@/components/canvas/episode-grid");
  const onToggle = mock(() => {});
  const { container, unmount } = await dom.mount(
    <EpisodeGrid episodes={[{ no: 3 }]} selected={[]} onToggle={onToggle} disabled />,
  );
  try {
    const button = container.querySelector("button")!;
    expect(button.disabled).toBe(true);
    await dom.click(button);
    expect(onToggle).not.toHaveBeenCalled();
  } finally {
    await unmount();
    dom.restore();
  }
});

test("共享出现集数弹层展示本地剧集并切换选中状态", async () => {
  const dom = await installDom();
  const { EpisodeUsagePopover } = await import("@/components/canvas/episode-usage-popover");
  const onToggle = mock(() => {});
  const { container, unmount } = await dom.mount(
    <EpisodeUsagePopover
      episodes={[
        { no: 1, title: "雾港" },
        { no: 2, title: "雨夜" },
      ]}
      selected={[1]}
      onToggle={onToggle}
      summary="第 1 集"
    />,
  );
  try {
    await dom.click(container.querySelector('[aria-label="出现集数"]'));
    const button = dom.win.document.body.querySelector('button[title="雨夜"]');
    expect(button?.getAttribute("aria-pressed")).toBe("false");
    await dom.click(button);
    expect(onToggle).toHaveBeenCalledWith(2);
  } finally {
    await unmount();
    dom.restore();
  }
});
