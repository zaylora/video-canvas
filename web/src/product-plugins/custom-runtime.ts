import type { PluginBundle } from "@/api/product-plugins/type";

/** 插件代码只进入无同源权限的 iframe，通过私有消息通道拿到当前素材与提交结果。 */
const frameHTML = (sdkVersion: number) => `<!doctype html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline'; img-src blob: data:; media-src blob:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-src 'none'; object-src 'none'">
<style>html,body,#root{width:100%;height:100%;margin:0;overflow:hidden}</style>
</head><body><div id="root"></div><script>
let register;
window.definePluginUI = (version, actions) => {
  if (version !== ${sdkVersion} || !actions || register) throw new Error("Invalid UI registration");
  register = actions;
};
addEventListener("message", function initialize(event) {
  if (event.source !== parent || !event.ports[0]) return;
  removeEventListener("message", initialize);
  const port = event.ports[0];
  const data = event.data;
  const pending = new Map();
  let sequence = 0;
  port.onmessage = ({data}) => {
    const request = pending.get(data.id);
    if (!request) return;
    pending.delete(data.id);
    if (data.progress !== undefined) { pending.set(data.id, request); request.progress?.(data.progress); return; }
    if (data.ok) request.resolve(data.value);
    else request.reject(new Error(data.message || "Plugin result rejected"));
  };
  function call(method, input = {}, progress) {
    const id = ++sequence;
    return new Promise((resolve,reject)=>{
      pending.set(id,{resolve,reject,progress});
      port.postMessage({type:"video",id,method,input});
    });
  }
  const url = URL.createObjectURL(new Blob([data.script], {type:"text/javascript"}));
  const script = document.createElement("script");
  script.src = url;
  script.onerror = () => { URL.revokeObjectURL(url); port.postMessage({type:"failed"}); };
  script.onload = async () => {
    URL.revokeObjectURL(url);
    try {
      const action = register && Object.hasOwn(register, data.action) ? register[data.action] : undefined;
      if (typeof action !== "function") throw new Error("UI action not found");
      if (data.source) {
        await action({
          root: document.getElementById("root"),
          ...(data.context ? {
            video: data.source, context:data.context,
            api: {
              read:()=>call("read"), metadata:()=>call("metadata"),
              frame:input=>call("frame",input), thumbnails:input=>call("thumbnails",input),
              trim:(input,progress)=>call("trim",input,progress)
            }
          } : {image:data.source}),
          theme: data.theme,
          locale: data.locale,
          commit(result) {
            const id = ++sequence;
            return new Promise((resolve, reject) => {
              pending.set(id, {resolve, reject});
              port.postMessage({type:"commit", id, result});
            });
          },
          close() { port.postMessage({type:"close"}); }
        });
      }
      port.postMessage({type:"ready"});
    } catch { port.postMessage({type:"failed"}); }
  };
  document.head.append(script);
});
</script></body></html>`;

type RuntimeOptions = {
  source?: Blob;
  context?: object;
  onVideo?: (method: string, input: unknown, progress: (ratio: number) => void) => Promise<unknown>;
  theme?: string;
  locale?: string;
  onCommit?: (result: unknown) => Promise<void>;
  onClose?: () => void;
  onError?: () => void;
};

/** 创建自定义 UI 会话。预检时仅执行注册，不提供任何素材。 */
export function mountCustomPlugin(
  container: HTMLElement,
  bundle: PluginBundle,
  options: RuntimeOptions = {},
) {
  const frame = document.createElement("iframe");
  frame.className = "size-full border-0";
  frame.title = bundle.manifest.title;
  frame.setAttribute("sandbox", "allow-scripts");
  frame.referrerPolicy = "no-referrer";
  const channel = new MessageChannel();
  let closed = false,
    initialized = false,
    mounted = false,
    committing = false;
  let resolveReady: () => void;
  let rejectReady: (error: Error) => void;
  const ready = new Promise<void>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  const failure = () => new Error("Custom plugin UI failed");
  const release = () => {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    channel.port1.close();
    channel.port2.close();
    frame.remove();
    if (!mounted) rejectReady(failure());
  };
  const fail = () => {
    const wasMounted = mounted;
    release();
    if (wasMounted) options.onError?.();
  };
  const timer = window.setTimeout(fail, 10000);
  frame.addEventListener("load", () => {
    if (closed) return;
    if (initialized) {
      fail();
      return;
    }
    initialized = true;
    frame.contentWindow?.postMessage(
      {
        script: bundle.script,
        action: bundle.panel.actionId,
        source: options.source,
        context: options.context,
        theme: options.theme,
        locale: options.locale,
      },
      "*",
      [channel.port2],
    );
  });
  let videoBusy = false;
  channel.port1.onmessage = ({ data }) => {
    if (closed || !data || typeof data !== "object") return;
    if (
      data.type === "video" &&
      options.onVideo &&
      typeof data.method === "string" &&
      Number.isSafeInteger(data.id)
    ) {
      const id = data.id;
      if (videoBusy || committing) {
        channel.port1.postMessage({ id, ok: false });
        return;
      }
      videoBusy = true;
      void options
        .onVideo(data.method, data.input, (progress) => {
          if (!closed) channel.port1.postMessage({ id, progress });
        })
        .then(
          (value) => {
            if (!closed) channel.port1.postMessage({ id, ok: true, value });
          },
          () => {
            if (!closed) channel.port1.postMessage({ id, ok: false });
          },
        )
        .finally(() => {
          videoBusy = false;
        });
      return;
    }
    if (data.type === "ready") {
      if (!mounted) {
        mounted = true;
        clearTimeout(timer);
        resolveReady();
      }
    } else if (data.type === "failed") {
      fail();
    } else if (data.type === "close" && mounted) {
      options.onClose?.();
    } else if (
      data.type === "commit" &&
      mounted &&
      typeof data.id === "number" &&
      options.onCommit
    ) {
      const id = data.id;
      if (committing || videoBusy) {
        channel.port1.postMessage({ id, ok: false });
        return;
      }
      committing = true;
      void options
        .onCommit(data.result)
        .then(
          () => {
            if (!closed) channel.port1.postMessage({ id, ok: true });
          },
          (error) => {
            if (!closed)
              channel.port1.postMessage({
                id,
                ok: false,
                message: error instanceof Error ? error.message : undefined,
              });
          },
        )
        .finally(() => {
          committing = false;
        });
    }
  };
  frame.srcdoc = frameHTML(bundle.manifest.sdkVersion);
  container.append(frame);
  return { ready, close: release };
}

/** 安装前只检查 UI 入口注册，不挂载业务界面。 */
export async function trialCustomPlugin(bundle: PluginBundle) {
  const container = document.createElement("div");
  container.hidden = true;
  document.body.append(container);
  const runtime = mountCustomPlugin(container, bundle);
  try {
    await runtime.ready;
  } finally {
    runtime.close();
    container.remove();
  }
}
