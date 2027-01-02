import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { MemoryRouter } from "react-router";

import type LoginType from "@/pages/login";
import type { DomEnv } from "@/tests/helpers/dom";

/**
 * 登录页底部的作品字幕和登录 / 注册卡片：屏幕放不下时两者会重叠，字幕层级又在卡片上面，
 * 会挡住「再次输入密码」和提交按钮。所以卡片展开时，字幕这一层不拦点击，窄屏和矮屏整块收起。
 * jsdom 不做布局，这里只核对字幕容器上的响应式类名。
 */

const realAuth = await import("@/api/auth");
mock.module("@/api/auth", () => ({
  ...realAuth,
  getAuthConfig: async () => ({ register_enabled: true, email_verify_required: true }),
}));

const realShowcase = await import("@/api/showcase");
mock.module("@/api/showcase", () => ({
  ...realShowcase,
  getShowcase: async () => ({
    settings: { clipSeconds: 7, showOnLogin: true, posterOnSaveData: true },
    items: [
      {
        id: "1",
        videoUrl: "/files/a.mp4",
        posterUrl: null,
        prompt: "夜晚的城市俯瞰",
        modelLabel: "",
        startSec: 0,
        width: null,
        height: null,
        byteSize: null,
      },
    ],
  }),
}));

let dom: DomEnv;
let Login: typeof LoginType;

beforeAll(async () => {
  const { installDom } = await import("@/tests/helpers/dom");
  dom = await installDom();
  // jsdom 没有实现视频播放，背景轮播挂载时会调用
  dom.win.HTMLMediaElement.prototype.play = async () => {};
  dom.win.HTMLMediaElement.prototype.pause = () => {};
  Login = (await import("@/pages/login")).default;
});

afterAll(() => {
  dom.restore();
  mock.module("@/api/auth", () => realAuth);
  mock.module("@/api/showcase", () => realShowcase);
});

beforeEach(() => {
  document.body.innerHTML = "";
});

/** 打开登录页，等展示作品和注册配置都取到 */
async function open(url: string) {
  const view = await dom.mount(
    <MemoryRouter initialEntries={[url]}>
      <Login />
    </MemoryRouter>,
  );
  await dom.flush();
  return view;
}

/** 字幕所在的底部容器 */
const footer = (container: HTMLElement) =>
  container.querySelector('[data-slot="showcase-caption"]')?.closest("footer");

const dockOpen = (container: HTMLElement) =>
  container.querySelector('[data-slot="idea-dock"]')?.getAttribute("data-open");

const button = (container: HTMLElement, text: string) =>
  [...container.querySelectorAll("button")].find((el) => el.textContent?.includes(text));

describe("登录页：字幕不挡卡片", () => {
  test("卡片收着时，字幕照常显示", async () => {
    const { container, unmount } = await open("/login");
    expect(dockOpen(container)).toBe("false");
    expect(footer(container)).toBeTruthy();
    expect(footer(container)?.className).not.toContain("invisible");
    expect(footer(container)?.className).not.toContain("pointer-events-none");
    await unmount();
  });

  test.each([
    ["注册", "/login?tab=register", "#reg-confirm"],
    ["登录", "/login?next=/assets", "#password"],
  ])("%s卡片展开时，字幕层不拦点击，窄屏和矮屏收起，桌面照常显示", async (_name, url, field) => {
    const { container, unmount } = await open(url);
    expect(dockOpen(container)).toBe("true");
    expect(container.querySelector(field)).not.toBeNull();
    const classes = footer(container)?.className.split(/\s+/) ?? [];
    expect(classes).toContain("pointer-events-none");
    expect(classes).toContain("max-md:invisible");
    expect(classes).toContain("[@media(max-height:620px)]:invisible");
    expect(classes).not.toContain("invisible");
    // 桌面上「做同款」还看得见，要照样能点
    expect(button(container, "做同款")?.className).toContain("pointer-events-auto");
    await unmount();
  });

  test("点「做同款」展开卡片后收起字幕，关闭卡片后恢复", async () => {
    const { container, unmount } = await open("/login");
    await dom.click(button(container, "做同款"));
    expect(dockOpen(container)).toBe("true");
    expect(footer(container)?.className).toContain("max-md:invisible");
    await dom.click(container.querySelector('[aria-label="关闭（Esc）"]'));
    expect(dockOpen(container)).toBe("false");
    expect(footer(container)?.className).not.toContain("invisible");
    expect(footer(container)?.className).not.toContain("pointer-events-none");
    await unmount();
  });
});
