// 技能预检只读取运行环境和权限，不进入提交、安装或画布同步流程。
import fs from "node:fs";
import path from "node:path";
import { APIError, request } from "../client.ts";
import { cliText as t } from "../locale.ts";
import type { Args, Ctx, Me, Model } from "../types.ts";
import { stringFlag } from "./args.ts";
import { canvasPath, collaborationRequest, tryCollaboration } from "./collaboration.ts";
import { isWireVersion } from "./collaboration-version.ts";
import { findExecutable } from "./media-tools.ts";
import { baseOf, emit } from "./shared.ts";

interface Item {
  name: string;
  status: "ok" | "warn" | "fail" | "skipped";
  detail: string;
}
const skipped = t("未指定，未检查", "Not specified, skipped");
const noLogin = t(
  "尚未登录或登录未验证，请执行 vc login",
  "Sign in with vc login to verify access.",
);
function tool(env: NodeJS.ProcessEnv, name: "ffmpeg" | "ffprobe") {
  const file = findExecutable(name, env);
  return { available: Boolean(file), path: file };
}

async function inspectCanvas(ctx: Ctx, id: string) {
  const snap = await tryCollaboration(ctx, id, "metadata");
  if (snap) {
    const actions = snap.capabilities?.actions;
    const allowed = (action: string) =>
      snap.role !== "viewer" && Array.isArray(actions) && actions.includes(action);
    return {
      id,
      mode: "collaboration",
      role: snap.role,
      revision: String(snap.canvas.revision),
      epoch: String(snap.epoch),
      canWriteBack: snap.canGenerate === true && allowed("generate"),
      compose: allowed("compose"),
    };
  }
  // 旧站点可能忽略详情接口的 view 参数，引起短剧同步。模式预览只读，且校验所有权。
  try {
    const preview = await collaborationRequest<{ currentActive: boolean; revision: unknown }>(
      ctx,
      canvasPath(id) + "/collaboration/mode",
      { query: { active: "false" } },
    );
    if (preview?.currentActive !== false || !isWireVersion(preview.revision)) throw new Error();
    return {
      id,
      mode: "personal",
      role: "owner",
      revision: String(preview.revision),
      canWriteBack: true,
      compose: false,
    };
  } catch (error) {
    if (!(error instanceof APIError && error.status === 404)) throw error;
  }
  const shared = await collaborationRequest<{ unchanged: boolean }>(
    ctx,
    canvasPath(id) + "/reader",
    { query: { access_only: "true" } },
  );
  if (shared?.unchanged !== true) throw new Error();
  return { id, mode: "shared", role: "viewer", canWriteBack: false, compose: false };
}

async function inspectModel(ctx: Ctx, key: string) {
  const models = await request<Model[]>({
    base: baseOf(ctx),
    token: ctx.token,
    path: "/models",
    fetchImpl: ctx.fetchImpl,
  });
  const model = models.find((item) => item.key === key);
  if (!model) return { key, found: false as const };
  const caps = model.capabilities;
  const ops = Array.isArray(caps?.ops) ? caps.ops.filter((op) => typeof op === "string") : [];
  const refs = ["image", "video", "audio"].filter((kind) => caps?.refs?.[kind]?.on === true);
  // 按服务端 modelcfg.RefKindsUsed 的规则，空 op 适用于文本和音频。
  const refsByOp = Object.fromEntries(
    (ops.length ? ops : [""]).map((op) => [
      op,
      op === "omni"
        ? refs
        : ["", "i2i", "i2v"].includes(op)
          ? refs.filter((kind) => kind === "image")
          : [],
    ]),
  );
  return { key, found: true as const, kind: model.kind, ops, refs, refsByOp };
}

function canvasItem(canvas: Awaited<ReturnType<typeof inspectCanvas>>): Item {
  const notes: string[] = [];
  if (canvas.role === "viewer") notes.push(t("仅可查看", "View only"));
  if (!canvas.canWriteBack)
    notes.push(
      t(
        "不能回填到本画布。可另行提交不带 --canvas 和 --node 的临时任务",
        "No write-back here. A temporary task omits --canvas and --node.",
      ),
    );
  else
    notes.push(
      t(
        "回填需要同时指定 --canvas 和 --node，提交时复核授权",
        "Use both --canvas and --node for write-back, subject to authorization.",
      ),
    );
  if (!canvas.compose)
    notes.push(
      canvas.mode === "personal"
        ? t("个人画布不支持协作 compose", "Personal canvases do not support collaborative compose")
        : t("当前不可用 compose", "Compose unavailable"),
    );
  else notes.push(t("可用 compose", "Compose available"));
  return {
    name: "canvas",
    status: canvas.canWriteBack && canvas.compose ? "ok" : "warn",
    detail: [canvas.mode, canvas.role, ...notes].join(" · "),
  };
}

function modelItem(model: Awaited<ReturnType<typeof inspectModel>>): Item {
  const { key } = model;
  if (!model.found)
    return {
      name: "model",
      status: "fail",
      detail: t(
        `找不到模型 ${key}，请用 vc model list 查看可用模型`,
        `Model ${key} unavailable. Run vc model list.`,
      ),
    };
  const notes = [key];
  const invalid = !model.ops.length && (model.kind === "image" || model.kind === "video");
  if (invalid) notes.push(t("没有声明可用生成方式", "No generation modes declared"));
  if (!model.refs.length) notes.push(t("未开启参考素材", "No references enabled"));
  const list = Object.entries(model.refsByOp)
    .map(([op, kinds]) => `${op || t("默认", "default")}=${kinds.join("/") || t("无", "none")}`)
    .join(t("；", ", "));
  notes.push(t("按生成方式有效参考：", "References by mode: ") + list);
  return { name: "model", status: invalid ? "warn" : "ok", detail: notes.join(" · ") };
}

// 每一项使用独立的超时。画布权限的各级查询共享同一个 5 秒预算。
async function check<T>(
  ctx: Ctx,
  items: Item[],
  name: string,
  label: string,
  read: (scoped: Ctx) => Promise<T>,
  describe: (data: T) => Item,
) {
  const signal = AbortSignal.timeout(5000);
  const scoped: Ctx = {
    ...ctx,
    fetchImpl: (input, init) => ctx.fetchImpl(input, { ...init, signal }),
  };
  try {
    const result = await read(scoped);
    items.push(describe(result));
    return result;
  } catch (error) {
    const reason = signal.aborted
      ? t("查询超时", "Timed out")
      : error instanceof APIError && error.status === 401
        ? t("登录已过期，请执行 vc login", "Session expired. Run vc login.")
        : t(
            "无法确认，请检查站点支持和访问权限",
            "Cannot verify. Check site support and permissions.",
          );
    items.push({ name, status: "fail", detail: label + " · " + reason });
  }
}

export async function skillCheck(ctx: Ctx, args: Args, dir: string) {
  const usage = "skill check [CANVAS] [--model KEY]";
  const id = args.positional[1];
  const key = args.flags.model === undefined ? undefined : stringFlag(args.flags, "model", usage);
  if (args.positional.length > 2 || id?.trim() === "" || key?.trim() === "")
    throw new APIError(-1, usage, 2);
  const skill = {
    path: dir,
    available:
      fs.statSync(path.join(dir, "SKILL.md"), { throwIfNoEntry: false })?.isFile() === true,
  };
  const items: Item[] = [
    {
      name: "skill",
      status: skill.available ? "ok" : "fail",
      detail: skill.available
        ? dir
        : t("缺少随包技能，请重新安装 CLI", "Bundled skill missing. Reinstall the CLI."),
    },
  ];
  const local = { ffmpeg: tool(ctx.env, "ffmpeg"), ffprobe: tool(ctx.env, "ffprobe") };
  for (const [name, result] of Object.entries(local)) {
    items.push({
      name,
      status: result.available ? "ok" : "warn",
      detail:
        result.path ??
        t(
          `本机未找到 ${name}，如需媒体处理请安装并加入 PATH`,
          `Install ${name} on PATH for local media operations.`,
        ),
    });
  }
  const me = ctx.token
    ? await check(
        ctx,
        items,
        "account",
        t("无法验证登录", "Cannot verify login"),
        async (scoped) => {
          const data = await request<Me>({
            base: baseOf(scoped),
            token: scoped.token,
            path: "/me",
            fetchImpl: scoped.fetchImpl,
          });
          if (typeof data?.username !== "string" || !data.username.trim()) throw new Error();
          return { loggedIn: true, role: typeof data.role === "string" ? data.role : undefined };
        },
        () => ({ name: "account", status: "ok", detail: t("已登录", "Signed in") }),
      )
    : undefined;
  if (!ctx.token) items.push({ name: "account", status: "warn", detail: noLogin });
  const account = me ?? { loggedIn: false };
  const canvas =
    me && id
      ? await check(
          ctx,
          items,
          "canvas",
          t(`无法读取画布 ${id}`, `Cannot verify canvas ${id}`),
          (c) => inspectCanvas(c, id),
          canvasItem,
        )
      : undefined;
  if (!me || !id) items.push({ name: "canvas", status: "skipped", detail: id ? noLogin : skipped });
  const model =
    me && key
      ? await check(
          ctx,
          items,
          "model",
          t("无法查询模型", "Cannot verify model"),
          (c) => inspectModel(c, key),
          modelItem,
        )
      : undefined;
  if (!me || !key)
    items.push({ name: "model", status: "skipped", detail: key ? noLogin : skipped });
  const degradations = items
    .filter((i) => i.status === "fail" || i.status === "warn")
    .map((i) => i.detail);
  emit(
    ctx,
    { ok: degradations.length === 0, skill, local, account, canvas, model, items, degradations },
    items.map((i) => `[${i.status}] ${i.name}  ${i.detail}`).join("\n"),
  );
}
