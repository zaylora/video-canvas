import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";

import type { Listing } from "@/api/product-plugins/market";
import type { PluginInstallation, PluginManifest } from "@/api/product-plugins/type";
import type { PluginMarket as PluginMarketType } from "@/pages/admin/product-plugins/market";
import { installDom, type DomEnv } from "@/tests/helpers/dom";
import service from "@/utils/requests/service";

/**
 * 后台插件商城的 App Store 风格界面：精选、分区列表、详情页和获取入口。
 */

const image: Listing = {
  id: "example.image-lighting",
  version: "1.1.0",
  digest: "a".repeat(64),
  title: "灯光调节",
  author: "连镜示例团队",
  node: "image",
  permissions: ["canvas.image.read", "canvas.asset.create"],
  cents: 0,
};
const video: Listing = {
  id: "example.video-cover",
  version: "1.0.1",
  digest: "b".repeat(64),
  title: "视频封面设计",
  author: "连镜示例团队",
  node: "video",
  permissions: ["canvas.video.read"],
  cents: 1200,
};

let dom: DomEnv;
let PluginMarket: typeof PluginMarketType;

beforeAll(async () => {
  dom = await installDom();
  PluginMarket = (await import("@/pages/admin/product-plugins/market")).PluginMarket;
});
afterAll(() => dom.restore());

async function mountMarket(rows: PluginInstallation[] = [], busy = false) {
  const read = spyOn(service, "get").mockResolvedValue({ items: [image, video] } as never);
  const picked: Listing[] = [];
  const mounted = await dom.mount(
    <PluginMarket rows={rows} busy={busy} pick={(item) => picked.push(item)} />,
  );
  await dom.flush();
  return { ...mounted, picked, read };
}

describe("后台插件商城", () => {
  test("推荐页展示横幅、精选卡和分区列表，并能点击获取", async () => {
    const mounted = await mountMarket();
    try {
      const text = mounted.container.textContent ?? "";
      expect(text).toContain("让画布长出你需要的工具");
      expect(text).toContain("我们喜爱的插件");
      expect(text).toContain("为图片节点精选的插件");
      expect(text).toContain("让视频动起来");
      expect(text).toContain("灯光调节");
      expect(text).toContain("视频封面设计");
      const get = mounted.container.querySelector<HTMLButtonElement>(
        '[data-market-get="example.image-lighting"]',
      );
      expect(get?.textContent).toContain("获取");
      await dom.click(get);
      expect(mounted.picked).toEqual([image]);
    } finally {
      await mounted.unmount();
      mounted.read.mockRestore();
    }
  });

  test("已安装和付费插件不可获取，状态文案正确", async () => {
    const rows: PluginInstallation[] = [
      {
        pluginId: image.id,
        active: "1.1.0",
        enabled: true,
        revision: 1,
        versions: [],
      },
    ];
    const mounted = await mountMarket(rows);
    try {
      const installed = mounted.container.querySelector(
        '[data-market-state="active"]',
      )?.textContent;
      expect(installed).toContain("已安装");
      const paid = mounted.container.querySelector('[data-market-state="paid"]')?.textContent;
      expect(paid).toContain("暂未开放购买");
      expect(mounted.container.querySelector('[data-market-get="example.video-cover"]')).toBeNull();
    } finally {
      await mounted.unmount();
      mounted.read.mockRestore();
    }
  });

  test("点击插件打开详情页，显示权限与插件信息，返回后回到列表", async () => {
    const mounted = await mountMarket();
    try {
      await dom.click(mounted.container.querySelector('[data-open="example.image-lighting"]'));
      const text = mounted.container.textContent ?? "";
      expect(text).toContain("灯光调节");
      expect(text).toContain("读取当前图片");
      expect(text).toContain("example.image-lighting");
      expect(text).toContain("返回插件商城");
      await dom.click(
        [...mounted.container.querySelectorAll("button")].find((b) =>
          b.textContent?.includes("返回插件商城"),
        ),
      );
      expect(mounted.container.textContent).toContain("我们喜爱的插件");
    } finally {
      await mounted.unmount();
      mounted.read.mockRestore();
    }
  });

  test("详情区分商城发布方和安装包作者，只采用同版本同摘要的声明", async () => {
    const manifest: PluginManifest = {
      schemaVersion: 1,
      sdkVersion: 1,
      pluginId: image.id,
      version: image.version,
      hostRange: "=0.8.5",
      title: image.title,
      contributions: [],
      permissions: image.permissions,
      author: { name: "包内作者" },
    };
    for (const [version, digest, match] of [
      [image.version, image.digest, true],
      [image.version, "c".repeat(64), false],
      ["1.0.0", image.digest, false],
    ] as const) {
      const mounted = await mountMarket([
        {
          pluginId: image.id,
          active: version,
          enabled: true,
          revision: 1,
          versions: [{ version, digest, manifest: { ...manifest, version } }],
        },
      ]);
      try {
        await dom.click(mounted.container.querySelector('[data-open="example.image-lighting"]'));
        const text = mounted.container.textContent ?? "";
        expect(text).toContain("商城发布方");
        expect(text).toContain(image.author);
        expect(text.includes("包内作者")).toBe(match);
        expect(text).not.toContain("未署名");
      } finally {
        await mounted.unmount();
        mounted.read.mockRestore();
      }
    }
  });

  test("筛选和搜索会切换为结果列表", async () => {
    const mounted = await mountMarket();
    try {
      const search = mounted.container.querySelector<HTMLInputElement>('input[type="search"]');
      await dom.type(search, "封面");
      let text = mounted.container.textContent ?? "";
      expect(text).toContain("视频封面设计");
      expect(text).not.toContain("灯光调节");
      expect(text).not.toContain("我们喜爱的插件");

      await dom.type(search, "");
      await dom.click(
        [...mounted.container.querySelectorAll("button")].find(
          (b) => b.textContent?.trim() === "视频节点",
        ),
      );
      text = mounted.container.textContent ?? "";
      expect(text).toContain("视频封面设计");
      expect(text).not.toContain("灯光调节");
    } finally {
      await mounted.unmount();
      mounted.read.mockRestore();
    }
  });
});
