import { expect, spyOn, test } from "bun:test";
import i18n from "i18next";
import { renderToStaticMarkup } from "react-dom/server";

import { installPlugin } from "@/api/product-plugins";
import type { PluginPreflight } from "@/api/product-plugins/type";
import { PluginAuthor, readPluginAuthor } from "@/product-plugins/author";
import { installDom } from "@/tests/helpers/dom";
import service from "@/utils/requests/service";
import cases from "../../../../docs/contracts/plugin-author.json";

const author = { name: "quchenchen", url: "https://github.com/quchenchen/" };

test("作者声明遵守包协议，缺省和异常值不会生成作者链接", () => {
  for (const { author: value, valid } of cases) {
    expect(readPluginAuthor(value)).toEqual(valid ? value : undefined);
    if (!valid) {
      const html = renderToStaticMarkup(<PluginAuthor author={value as typeof author} />);
      expect(html).toContain("未署名");
      expect(html).not.toContain("href=");
    }
  }
  expect(renderToStaticMarkup(<PluginAuthor />)).toContain("未署名");
  expect(renderToStaticMarkup(<PluginAuthor author={{ name: "独立作者" }} />)).not.toContain(
    "href=",
  );
});

test("作者名按 Unicode 码点计长，拒绝无效代理、空白边界及控制字符", () => {
  const full = "🎬".repeat(64);
  expect(readPluginAuthor({ name: full })?.name).toBe(full);
  for (const name of [
    "",
    full + "a",
    "\u3000A",
    "A\u00a0",
    "\ud800",
    "A\u2028B",
    "A\u2029B",
    "A\u2066B",
    "A\u0000B",
  ]) {
    expect(readPluginAuthor({ name })).toBeUndefined();
  }
});

test("主页仅允许协议规定的 HTTPS 主机、端口和可见 ASCII 地址", () => {
  const prefix = "https://example.org/";
  const full = prefix.padEnd(2048, "a");
  const host = ["a".repeat(63), "b".repeat(63), "c".repeat(63), "d".repeat(61)].join(".");
  for (const url of [
    full,
    "https://" + host,
    "https://a-b.example.org:65535/works/%20?q=1#about",
    "https://example.org:1",
  ]) {
    expect(readPluginAuthor({ ...author, url })?.url).toBe(url);
  }
  for (const url of [
    full + "a",
    "https://" + host + "d",
    "https://" + "x".repeat(64) + ".org",
    "HTTPS://example.org",
    "https://@example.org",
    "https://example.org:",
    "https://example.org:0",
    "https://example.org:65536",
    "https://example.org:abc",
    "https://a..org",
    "https://-a.org",
    "https://a-.org",
    "https://站点.org/",
    prefix + "作品",
    prefix + "%2",
    prefix + "%ZZ",
    prefix + "<tag>",
    prefix + '"',
    prefix + "\u007f",
    prefix + "\t",
    prefix + "\n",
  ]) {
    expect(readPluginAuthor({ ...author, url })).toBeUndefined();
  }
});

test("作者主页只提供主动外链，紧凑展示可嵌入卡片，切换语言保留自报说明", async () => {
  const html = renderToStaticMarkup(<PluginAuthor author={author} />);
  expect(html).toContain('href="https://github.com/quchenchen/"');
  expect(html).toContain('target="_blank"');
  expect(html).toContain('rel="noopener noreferrer"');
  expect(html).toContain('referrerPolicy="no-referrer"');
  expect(html).toContain("新标签页");
  expect(html).not.toContain("src=");
  const inline = renderToStaticMarkup(<PluginAuthor author={author} compact />);
  expect(inline).toContain("quchenchen");
  expect(inline).toContain("自报");
  expect(inline).not.toContain("href=");
  try {
    await i18n.changeLanguage("en-US");
    expect(renderToStaticMarkup(<PluginAuthor author={author} />)).toContain("self-reported");
    expect(renderToStaticMarkup(<PluginAuthor />)).toContain("Not credited");
  } finally {
    await i18n.changeLanguage("zh-CN");
  }
});

test("安装预检显示包内自报作者，仍单列未认证和新增权限，安装请求不携带作者信息", async () => {
  const draft: PluginPreflight = {
    package: {
      manifest: {
        schemaVersion: 2,
        sdkVersion: 2,
        pluginId: "example.frames",
        version: "1.0.1",
        hostRange: "=0.8.5",
        title: "挑帧",
        author,
        contributions: [{ actionId: "frames", label: "挑帧", panel: "frames" }],
        permissions: ["canvas.video.frame"],
      },
      digest: "a".repeat(64),
      panel: { id: "frames", actionId: "frames", controls: [] },
      script: "",
    },
    uploadId: "example",
    expiresAt: "",
    expectedRevision: 2,
    addedPermissions: ["canvas.video.frame"],
  };
  const dom = await installDom();
  const post = spyOn(service, "post").mockResolvedValue(undefined as never);
  try {
    const { PluginInstallReview } = await import("@/pages/admin/product-plugins");
    const html = renderToStaticMarkup(<PluginInstallReview draft={draft} />);
    expect(html).toContain("作者（自报）");
    expect(html).toContain("quchenchen");
    expect(html).toContain("发布者未认证");
    expect(html).toContain("提取视频帧");
    expect(html).toContain("（新增）");
    await installPlugin(draft);
    expect(post.mock.calls).toEqual([
      [
        "/admin/product-plugins/install",
        {
          uploadId: "example",
          digest: draft.package.digest,
          acceptedPermissions: ["canvas.video.frame"],
          expectedRevision: 2,
        },
      ],
    ]);
  } finally {
    post.mockRestore();
    dom.restore();
  }
});
