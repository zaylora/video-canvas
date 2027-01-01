import { expect, spyOn, test } from "bun:test";
import { MemoryRouter } from "react-router";
import { installStaticMotionDom } from "@/tests/helpers/dom";
import { ApiError } from "@/utils/requests/request";
import service from "@/utils/requests/service";
import { homePageTitle } from "@/utils/page-title";
import type { PluginContribution } from "@/api/product-plugins/type";
import { readApps } from "@/api/product-plugins/apps";
import { appLink } from "@/pages/apps/market-card";

const image: PluginContribution = {
  digest: "a".repeat(64),
  revision: 7,
  manifest: {
    pluginId: "sample.image",
    schemaVersion: 1,
    sdkVersion: 1,
    title: "颜色工具",
    version: "1.2.0",
    hostRange: "^0.8.5",
    permissions: ["canvas.image.read", "unknown.permission"],
    contributions: [{ actionId: "palette", label: "提取颜色", panel: "colors" }],
  },
};
const video: PluginContribution = {
  digest: "b".repeat(64),
  revision: 8,
  manifest: {
    ...image.manifest,
    pluginId: "sample.video",
    schemaVersion: 2,
    sdkVersion: 2,
    title: "挑帧",
    permissions: ["canvas.video.read"],
    contributions: [
      { actionId: "frames", label: "提取视频帧", panel: "frames", nodeTypes: ["video"] },
    ],
  },
};
const missing = new ApiError("missing", "HTTP_404", 404);
const button = (scope: ParentNode, text: string) =>
  Array.from(scope.querySelectorAll("button")).find((b) => b.textContent?.trim() === text);

async function render(url = "/apps") {
  const dom = await installStaticMotionDom();
  const { default: Apps } = await import("@/pages/apps");
  const view = await dom.mount(
    <MemoryRouter initialEntries={[url]}>
      <Apps />
    </MemoryRouter>,
  );
  await dom.flush();
  return {
    dom,
    root: view.container,
    close: async () => {
      await view.unmount();
      dom.restore();
    },
  };
}

test("广场标题和分享链接只保留应用 ID，不携带登录信息", () => {
  expect(homePageTitle("/apps")).toContain("应用广场");
  expect(appLink("a&b", "https://canvas.example/path?other=1")).toBe(
    "https://canvas.example/apps?app=a%26b",
  );
});

test("旧宿主只读画布贡献，支持未注明节点的图片、搜索动作、节点切换和权限核对", async () => {
  const read = spyOn(service, "get").mockImplementation(async (path) => {
    if (path === "/apps") throw missing;
    return [image, video] as never;
  });
  const write = spyOn(service, "post").mockResolvedValue({} as never);
  const { dom, root, close } = await render();
  try {
    expect(read.mock.calls.map(([path]) => path)).toEqual([
      "/apps",
      "/product-plugin-contributions",
    ]);
    expect(root.textContent).toContain("颜色工具");
    expect(root.textContent).toContain("挑帧");
    expect(root.textContent).toContain("未署名");
    expect(root.textContent).not.toContain("我的应用");
    await dom.click(button(root, "图片"));
    expect(root.textContent).not.toContain("挑帧");
    await dom.type(root.querySelector("input"), "PALETTE");
    expect(root.textContent).toContain("颜色工具");
    await dom.click(button(root, "查看权限"));
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("读取当前图片");
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("未署名");
    expect(document.querySelector('[role="dialog"] a')).toBeNull();
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("unknown.permission");
    expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain("确认安装");
    expect(write).not.toHaveBeenCalled();
  } finally {
    await close();
    read.mockRestore();
    write.mockRestore();
  }
});

test("当前署名仅在权限弹窗提供主页链接，历史版本不沿用当前作者", async () => {
  const author = { name: "示例团队", url: "https://author.example/" };
  const listing = {
    ...video,
    manifest: { ...video.manifest, author },
    personal: true,
    added: false,
  };
  const read = spyOn(service, "get").mockImplementation(async (path) =>
    path === "/apps"
      ? ([listing] as never)
      : ([{ version: "1.0.0", digest: "c".repeat(64), active: false }] as never),
  );
  const write = spyOn(service, "post").mockResolvedValue({} as never);
  const { dom, root, close } = await render();
  try {
    const card = root.querySelector("article");
    expect(card?.textContent).toContain(author.name);
    expect(card?.textContent).toContain("作者（自报）");
    expect(card?.querySelector('[data-slot="plugin-author"] a')).toBeNull();
    await dom.click(root.querySelector("button[aria-label*=版本]"));
    const history = document.querySelector('[role="dialog"]');
    expect(history?.textContent).toContain("1.0.0");
    expect(history?.textContent).not.toContain(author.name);
    expect(history?.querySelector("a")).toBeNull();
    await dom.click(button(document, "关闭"));
    await dom.click(button(root, "安装"));
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain(author.name);
    expect(dialog?.textContent).toContain("作者（自报）");
    expect(dialog?.querySelector("a")?.getAttribute("href")).toBe(author.url);
    expect(dialog?.querySelector("a")?.getAttribute("rel")).toBe("noopener noreferrer");
    expect(dialog?.querySelector("a")?.getAttribute("target")).toBe("_blank");
    expect(read.mock.calls.map(([path]) => path)).toEqual(["/apps", "/apps/sample.video/versions"]);
    expect(write).not.toHaveBeenCalled();
  } finally {
    await close();
    read.mockRestore();
    write.mockRestore();
  }
});

test("异常作者主页不生成外链，不从目录发布方补署名", async () => {
  const listing = {
    ...image,
    author: "目录发布方",
    manifest: { ...image.manifest, author: { name: "异常声明", url: "https://user@example.org/" } },
  };
  const read = spyOn(service, "get").mockResolvedValue([listing] as never);
  const { dom, root, close } = await render();
  try {
    expect(root.textContent).toContain("未署名");
    expect(root.textContent).not.toContain(listing.author);
    await dom.click(button(root, "查看权限"));
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain("未署名");
    expect(dialog?.textContent).toContain("发布者未认证");
    expect(dialog?.textContent).not.toContain("异常声明");
    expect(dialog?.querySelector("a")).toBeNull();
  } finally {
    await close();
    read.mockRestore();
  }
});

test("个人目录拒绝访问、超时或出错时不会退回实例目录", async () => {
  for (const status of [403, 500, 0]) {
    const read = spyOn(service, "get").mockRejectedValue(
      new ApiError("denied", "UNKNOWN_ERROR", status),
    );
    try {
      await expect(readApps()).rejects.toThrow("denied");
      expect(read).toHaveBeenCalledTimes(1);
    } finally {
      read.mockRestore();
    }
  }
});

test("只在确认后按本次摘要安装或移除，个人范围按服务端结果刷新", async () => {
  let added = false;
  const read = spyOn(service, "get").mockImplementation(
    async () => [{ ...image, kind: "tool", personal: true, added }] as never,
  );
  const write = spyOn(service, "post").mockImplementation(async (_, body) => {
    added = (body as { added: boolean }).added;
    return { added } as never;
  });
  const { dom, root, close } = await render();
  try {
    expect(button(root, "安装")?.classList.contains("w-auto")).toBe(true);
    await dom.click(button(root, "安装"));
    expect(write).not.toHaveBeenCalled();
    await dom.click(button(document, "确认安装"));
    await dom.flush();
    expect(write.mock.calls[0]?.slice(0, 2)).toEqual([
      "/apps/sample.image",
      { added: true, digest: image.digest, revision: 7 },
    ]);
    await dom.click(button(root, "我的应用"));
    expect(root.textContent).toContain("颜色工具");
    await dom.click(button(root, "移除"));
    await dom.click(button(document, "确认移除"));
    await dom.flush();
    expect(write.mock.calls[1]?.slice(0, 2)).toEqual([
      "/apps/sample.image",
      { added: false, digest: image.digest, revision: 7 },
    ]);
    expect(root.textContent).not.toContain("颜色工具");
    expect(read.mock.calls.every(([path]) => path === "/apps")).toBe(true);
  } finally {
    await close();
    read.mockRestore();
    write.mockRestore();
  }
});

test("无效分享可清空，版本按需读取，冲突后不沿用旧版授权", async () => {
  let active = image;
  const read = spyOn(service, "get").mockImplementation(async (path) =>
    path === "/apps"
      ? ([{ ...active, kind: "tool", personal: true, added: false }] as never)
      : ([{ version: "1.2.0", digest: image.digest, active: true }] as never),
  );
  const write = spyOn(service, "post").mockImplementation(async () => {
    active = video;
    throw new ApiError("changed", "HTTP_409", 409);
  });
  const { dom, root, close } = await render("/apps?app=gone");
  try {
    expect(root.textContent).not.toContain("颜色工具");
    await dom.click(button(root, "显示全部应用"));
    expect(read).toHaveBeenCalledTimes(1);
    await dom.click(root.querySelector("button[aria-label*=版本]"));
    expect(read.mock.calls[1]?.[0]).toBe("/apps/sample.image/versions");
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(image.digest);
    await dom.click(button(document, "关闭"));
    expect(button(root, "安装")?.classList.contains("w-auto")).toBe(true);
    await dom.click(button(root, "安装"));
    await dom.click(button(document, "确认安装"));
    await dom.flush();
    expect(write).toHaveBeenCalledTimes(1);
    expect(root.textContent).toContain("挑帧");
    expect(root.textContent).not.toContain("颜色工具");
  } finally {
    await close();
    read.mockRestore();
    write.mockRestore();
  }
});

test("新目录的实例级工具不提供个人移除按钮", async () => {
  const read = spyOn(service, "get").mockResolvedValue([
    { ...image, kind: "tool", personal: false, added: false },
  ] as never);
  const { root, close } = await render();
  try {
    expect(root.textContent).toContain("实例已启用");
    expect(button(root, "安装")).toBeUndefined();
    expect(button(root, "移除")).toBeUndefined();
  } finally {
    await close();
    read.mockRestore();
  }
});

test("加载失败可重试，后返回的旧目录不会覆盖新目录", async () => {
  let finish: (value: never) => void = () => {};
  const delayed = new Promise<never>((resolve) => {
    finish = resolve;
  });
  const read = spyOn(service, "get")
    .mockRejectedValueOnce(new ApiError("offline", "NETWORK_ERROR", 0))
    .mockImplementationOnce(() => delayed)
    .mockResolvedValue([{ ...video, personal: false, added: false }] as never);
  const { dom, root, close } = await render();
  try {
    expect(root.textContent).toContain("加载失败");
    await dom.click(button(root, "重新加载"));
    await dom.act(async () => {
      window.dispatchEvent(new dom.win.Event("focus"));
    });
    await dom.flush();
    expect(root.textContent).toContain("挑帧");
    await dom.act(async () => {
      finish([{ ...image, personal: true, added: true }] as never);
    });
    expect(root.textContent).not.toContain("颜色工具");
    expect(root.textContent).toContain("挑帧");
  } finally {
    await close();
    read.mockRestore();
  }
});
