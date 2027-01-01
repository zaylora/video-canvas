import { expect, spyOn, test } from "bun:test";
import i18n from "i18next";
import { MemoryRouter } from "react-router";

import { getCurrentLocale, setCurrentLocale } from "@/i18n/current";
import { installDom } from "@/tests/helpers/dom";
import service from "@/utils/requests/service";

test("首页语言切换放在顶栏主题按钮旁，账号菜单不再重复显示", async () => {
  const previousLanguage = i18n.language;
  const previousLocale = getCurrentLocale();
  const dom = await installDom();
  const { SiteHeader } = await import("@/components/home/site-header");
  const { SidebarAccount } = await import("@/components/home/sidebar-account");
  const { SidebarProvider } = await import("@/components/ui/sidebar");
  const get = spyOn(service, "get").mockResolvedValue([]);
  const view = await dom.mount(
    <MemoryRouter>
      <SidebarProvider>
        <SiteHeader />
        <SidebarAccount />
      </SidebarProvider>
    </MemoryRouter>,
  );
  try {
    const header = view.container.querySelector('[data-slot="site-header"]');
    const language = header?.querySelector('button[aria-label="语言"]');
    expect(language?.textContent).toContain("简体中文");
    expect(language?.nextElementSibling?.querySelector("svg")).not.toBeNull();
    await dom.click(view.container.querySelector('[data-slot="nav-user"] button'));
    expect(document.querySelector('[role="menu"]')?.textContent).not.toContain("语言");
    await dom.click(language);
    const option = [...document.querySelectorAll('[role="menuitemradio"]')].find(
      (item) => item.textContent === "English",
    );
    expect(option).toBeDefined();
    await dom.click(option);
    expect(i18n.language).toBe("en-US");
    expect(document.documentElement.lang).toBe("en-US");
    expect(getCurrentLocale()).toBe("en-US");
    expect(header?.querySelector('button[aria-label="Language"]')?.textContent).toContain(
      "English",
    );
  } finally {
    await view.unmount();
    // 请求和日期格式化从独立的语言状态读取，切回 i18next 不会同步它。
    await i18n.changeLanguage(previousLanguage);
    setCurrentLocale(previousLocale);
    get.mockRestore();
    dom.restore();
  }
  expect(i18n.language).toBe(previousLanguage);
  expect(getCurrentLocale()).toBe(previousLocale);
});
