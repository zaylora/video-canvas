import type { VideoEvent } from "@/api/product-plugins/video-type";
import type { PluginBundle } from "@/api/product-plugins/type";
import type { Crop } from "./result";
import { trialCustomPlugin } from "./custom-runtime";

export type PluginEvent = {
  event: string;
  value?: string;
  crop: Crop;
  image: { width: number; height: number };
};

const workerPrelude = (sdkVersion: number) => `
"use strict";
let productPluginActions;
function definePlugin(sdkVersion, actions) {
  if (sdkVersion !== ${sdkVersion} || !actions || productPluginActions) throw new Error("Invalid SDK registration");
  productPluginActions = actions;
}
`;

const workerProtocol = `
self.onmessage = async ({ data }) => {
  try {
    const action = Object.hasOwn(productPluginActions || {}, data.action)
      ? productPluginActions[data.action]
      : undefined;
    if (typeof action !== "function") throw new Error("Action not found");
    const value = data.input ? await action(data.input) : null;
    const payload = JSON.stringify(value === undefined ? null : value);
    if (payload.length > 4096) throw new Error("Result too large");
    self.postMessage({ id: data.id, payload });
  } catch {
    self.postMessage({ id: data.id });
  }
};
`;

/** 这段脚本只在不带同源权限的 iframe 运行。插件入口始终交给 Worker。 */
const frameHTML = `<!doctype html>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; worker-src blob:; connect-src 'none'">
<script>
addEventListener("message", function initialize(event) {
  if (event.source !== parent || !event.ports[0] || typeof event.data !== "string") return;
  removeEventListener("message", initialize);
  const port = event.ports[0];
  const url = URL.createObjectURL(new Blob([event.data], {type:"text/javascript"}));
  let worker;
  try {
    worker = new Worker(url);
  } catch {
    port.postMessage({});
    URL.revokeObjectURL(url);
    return;
  }
  let expected;
  worker.onerror = () => port.postMessage({});
  worker.onmessage = ({data}) => {
    if (expected === undefined || !data || data.id !== expected) return;
    expected = undefined;
    port.postMessage({ id: data.id, payload: typeof data.payload === "string" && data.payload.length <= 4096 ? data.payload : undefined });
  };
  port.onmessage = ({data}) => {
    expected = data.id;
    worker.postMessage(data);
  };
  addEventListener("pagehide", () => {
    worker.terminate();
    URL.revokeObjectURL(url);
    port.close();
  }, {once:true});
});
</script>`;

type Response = { id?: number; payload?: string };
type Pending = {
  id: number;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: number;
};

/** 每次打开动作都创建只有一条私有消息通道的 Worker，会话结束时销毁。 */
export function createPluginRuntime(bundle: PluginBundle) {
  const frame = document.createElement("iframe");
  frame.hidden = true;
  frame.setAttribute("sandbox", "allow-scripts");
  frame.srcdoc = frameHTML;
  const channel = new MessageChannel();
  let pending: Pending | undefined;
  let closed = false;
  let sequence = 0;
  const failure = () => new Error("Canvas plugin runtime failed");

  const close = () => {
    if (closed) return;
    closed = true;
    if (pending) {
      clearTimeout(pending.timer);
      pending.reject(failure());
      pending = undefined;
    }
    channel.port1.close();
    frame.remove();
  };
  frame.addEventListener(
    "load",
    () => {
      frame.contentWindow?.postMessage(
        workerPrelude(bundle.manifest.sdkVersion) + "\n" + bundle.script + "\n" + workerProtocol,
        "*",
        [channel.port2],
      );
    },
    { once: true },
  );
  channel.port1.onmessage = ({ data }: MessageEvent<Response>) => {
    if (!pending) return;
    if (data.id !== pending.id || typeof data.payload !== "string") {
      close();
      return;
    }
    const current = pending;
    pending = undefined;
    clearTimeout(current.timer);
    try {
      current.resolve(JSON.parse(data.payload));
    } catch {
      current.reject(failure());
      close();
    }
  };
  document.body.append(frame);

  return {
    close,
    invoke(input?: PluginEvent | VideoEvent): Promise<unknown> {
      if (closed || pending) return Promise.reject(failure());
      return new Promise((resolve, reject) => {
        const id = ++sequence;
        pending = { id, resolve, reject, timer: window.setTimeout(close, 2500) };
        channel.port1.postMessage({ id, action: bundle.panel.actionId, input });
      });
    },
  };
}

/** 安装前核对入口能完成注册，试加载没有画布或素材。 */
export async function trialPlugin(bundle: PluginBundle) {
  if (bundle.panel.layout === "custom") return trialCustomPlugin(bundle);
  const runtime = createPluginRuntime(bundle);
  try {
    await runtime.invoke();
  } finally {
    runtime.close();
  }
}
