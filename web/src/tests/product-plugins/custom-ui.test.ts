import { expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import type { PluginBundle } from "@/api/product-plugins/type";
import { mountCustomPlugin } from "@/product-plugins/custom-runtime";
import { readCustomImageResult } from "@/product-plugins/custom-result";

const grants = [
  "canvas.image.read",
  "canvas.asset.create",
  "canvas.node.create",
  "canvas.history.commit",
];
const image = new Blob(["test"], { type: "image/png" });

const bundle: PluginBundle = {
  manifest: {
    schemaVersion: 1,
    sdkVersion: 1,
    pluginId: "example.custom",
    title: "自定义",
    version: "1.0.0",
    hostRange: ">=0.8.5",
    contributions: [{ actionId: "edit", label: "自定义", panel: "edit" }],
    permissions: grants,
  },
  digest: "test",
  panel: { id: "edit", actionId: "edit", layout: "custom", controls: [] },
  script: "definePluginUI(1, {edit() {}});",
};

test("自定义 UI 使用无同源权限的隔离窗口和私有会话端口", async () => {
  const dom = new JSDOM("<body></body>");
  const oldWindow = globalThis.window,
    oldDocument = globalThis.document;
  globalThis.window = dom.window as unknown as Window & typeof globalThis;
  globalThis.document = dom.window.document;
  let runtime: ReturnType<typeof mountCustomPlugin> | undefined;
  try {
    const sent: unknown[] = [];
    let remote: MessagePort | undefined;
    runtime = mountCustomPlugin(document.body, bundle, {
      source: image,
      onCommit: async (result) => {
        sent.push(result);
      },
    });
    const iframe = document.querySelector("iframe")!;
    expect(iframe.getAttribute("sandbox")).toBe("allow-scripts");
    expect(iframe.srcdoc).toContain("connect-src 'none'");
    iframe.contentWindow!.postMessage = (
      data: unknown,
      _origin: unknown,
      ports?: Transferable[],
    ) => {
      expect(data).toMatchObject({ source: image, action: "edit" });
      remote = ports?.[0] as MessagePort;
      remote.postMessage({ type: "ready" });
    };
    await runtime.ready;
    const committed = { type: "create-node", image };
    const ack = new Promise<unknown>((resolve) => {
      remote!.onmessage = (event) => resolve(event.data);
    });
    remote!.postMessage({ type: "commit", id: 1, result: committed });
    expect(await ack).toMatchObject({ id: 1, ok: true });
    expect(sent).toEqual([committed]);
  } finally {
    runtime?.close();
    dom.window.close();
    globalThis.window = oldWindow;
    globalThis.document = oldDocument;
  }
});

test("插件生成的图片只能通过授权意图提交", () => {
  expect(
    readCustomImageResult(
      { type: "create-node", image, label: "自定义 UI", linkFromSource: false },
      grants,
    ),
  ).toMatchObject({ image, linkFromSource: false });
  expect(() => readCustomImageResult({ type: "create-node", image }, [])).toThrow();
  expect(() => readCustomImageResult({ type: "replace-node", image }, grants)).toThrow();
  expect(() =>
    readCustomImageResult({ type: "create-node", image, nodeId: "foreign" }, grants),
  ).toThrow();
  expect(() =>
    readCustomImageResult(
      { type: "create-node", image: new Blob(["<script>"], { type: "text/html" }) },
      grants,
    ),
  ).toThrow();
  expect(() =>
    readCustomImageResult({ type: "create-node", image, linkFromSource: "other" }, grants),
  ).toThrow();
});

test("自定义界面声明的图片结果可以替换当前图片", () => {
  const permissions = [...grants.filter((p) => p !== "canvas.node.create"), "canvas.node.replace"];
  expect(readCustomImageResult({ type: "replace-node", image }, permissions)).toMatchObject({
    type: "replace-node",
    image,
  });
});
