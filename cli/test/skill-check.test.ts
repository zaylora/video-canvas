import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { ok, runCli, startSite, tempConfig } from "./helpers/site.ts";

const mkdir = (): string => fs.mkdtempSync(path.join(os.tmpdir(), "vc-skill-check-"));

function fakeBin(tools: string[]): string {
  const dir = mkdir();
  for (const tool of tools) {
    const file = path.join(dir, tool);
    fs.writeFileSync(file, "#!/bin/sh\nexit 0\n");
    fs.chmodSync(file, 0o755);
  }
  return dir;
}

test("skill check：本机依赖与登录缺失时给出明确降级提示", async (context) => {
  const emptyBin = mkdir();
  const root = tempConfig();
  context.after(() => fs.rmSync(emptyBin, { recursive: true, force: true }));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const res = await runCli(["skill", "check", "--json"], {
    PATH: emptyBin,
    XDG_CONFIG_HOME: root,
  });
  assert.equal(res.code, 0, res.stderr);
  const data = JSON.parse(res.stdout).data;
  assert.equal(data.ok, false);
  assert.equal(data.skill.available, true);
  assert.equal(data.local.ffmpeg.available, false);
  assert.equal(data.local.ffprobe.available, false);
  assert.equal(data.account.loggedIn, false);
  assert.equal(data.canvas, undefined);
  assert.equal(data.model, undefined);
  assert.deepEqual(
    data.items
      .filter((v: { status: string }) => v.status === "skipped")
      .map((v: { name: string }) => v.name),
    ["canvas", "model"],
  );
  assert.ok(data.degradations.some((line: string) => line.includes("ffmpeg")));
  assert.ok(data.degradations.some((line: string) => line.includes("ffprobe")));
  assert.ok(data.degradations.some((line: string) => line.includes("尚未登录")));
  assert.equal(data.items.find((item: { name: string }) => item.name === "ffmpeg").status, "warn");
});

test("skill check：协作查看者与模型能力缺失会提示权限与模型降级，且全程只读", async (context) => {
  const bin = fakeBin(["ffmpeg", "ffprobe"]);
  const site = await startSite(({ method, path }) => {
    if (method === "GET" && path === "/api/v1/me")
      return ok({ id: 1, username: "u", nickname: "小镜", role: "user" });
    if (method === "GET" && path === "/api/v1/canvas/c1/collaboration")
      return ok({
        epoch: 3,
        role: "viewer",
        canGenerate: false,
        canCopyToLibrary: false,
        canvas: {
          id: "c1",
          title: "协作画布",
          revision: 7,
          payload_json: { nodes: [], edges: [] },
        },
        capabilities: {
          protocolVersion: 1,
          maxRecordsPerBatch: 100,
          maxBatchBytes: 100000,
          actions: ["snapshot", "replay", "presence", "media-download"],
        },
      });
    if (method === "GET" && path === "/api/v1/models")
      return ok([
        {
          key: "veo",
          kind: "video",
          label: "Veo",
          capabilities: { ops: [], refs: {} },
        },
      ]);
    assert.fail(`意外的请求：${method} ${path}`);
  });
  context.after(() => site.close());
  const root = tempConfig({ base: site.base, token: "t" });
  context.after(() => fs.rmSync(bin, { recursive: true, force: true }));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const res = await runCli(["skill", "check", "c1", "--model", "veo", "--json"], {
    PATH: bin,
    XDG_CONFIG_HOME: root,
  });
  assert.equal(res.code, 0, res.stderr);
  const data = JSON.parse(res.stdout).data;
  assert.equal(data.ok, false);
  assert.deepEqual(data.local.ffmpeg.path, path.join(bin, "ffmpeg"));
  assert.equal(data.account.loggedIn, true);
  assert.equal(data.account.role, "user");
  assert.equal(data.canvas.id, "c1");
  assert.equal(data.canvas.mode, "collaboration");
  assert.equal(data.canvas.role, "viewer");
  assert.equal(data.canvas.canWriteBack, false);
  assert.equal(data.canvas.revision, "7");
  assert.equal(data.canvas.epoch, "3");
  assert.equal(data.canvas.compose, false);
  assert.equal(data.model.key, "veo");
  assert.equal(data.model.found, true);
  assert.deepEqual(data.model.ops, []);
  assert.deepEqual(data.model.refs, []);
  assert.ok(data.degradations.some((line: string) => line.includes("仅可查看")));
  assert.ok(data.degradations.some((line: string) => line.includes("compose")));
  assert.ok(data.degradations.some((line: string) => line.includes("没有声明可用生成方式")));
  assert.ok(data.degradations.some((line: string) => line.includes("未开启参考素材")));
  assert.equal(
    site.requests.every(({ method }) => method === "GET"),
    true,
    "能力检测不能发送任何写请求",
  );
});

test("skill check：协作编辑者具备 compose 与完整模型能力时全部通过", async (context) => {
  const bin = fakeBin(["ffmpeg", "ffprobe"]);
  const site = await startSite(({ method, path }) => {
    if (method === "GET" && path === "/api/v1/me")
      return ok({ id: 1, username: "u", nickname: "编辑者", role: "user" });
    if (method === "GET" && path === "/api/v1/canvas/c2/collaboration")
      return ok({
        epoch: 4,
        role: "editor",
        canGenerate: true,
        canCopyToLibrary: true,
        canvas: {
          id: "c2",
          title: "协作画布",
          revision: 9,
          payload_json: { nodes: [], edges: [] },
        },
        capabilities: {
          protocolVersion: 1,
          maxRecordsPerBatch: 100,
          maxBatchBytes: 100000,
          actions: ["snapshot", "commit", "generate", "compose"],
        },
      });
    if (method === "GET" && path === "/api/v1/models")
      return ok([
        {
          key: "seedream",
          kind: "image",
          label: "Seedream",
          capabilities: { ops: ["t2i", "i2i"], refs: { image: { on: true, max: 3 } } },
        },
      ]);
    assert.fail(`意外的请求：${method} ${path}`);
  });
  context.after(() => site.close());
  const root = tempConfig({ base: site.base, token: "t" });
  context.after(() => fs.rmSync(bin, { recursive: true, force: true }));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const res = await runCli(["skill", "check", "c2", "--model", "seedream", "--json"], {
    PATH: bin,
    XDG_CONFIG_HOME: root,
  });
  assert.equal(res.code, 0, res.stderr);
  const data = JSON.parse(res.stdout).data;
  assert.equal(data.ok, true);
  assert.deepEqual(data.degradations, []);
  assert.equal(data.canvas.mode, "collaboration");
  assert.equal(data.canvas.role, "editor");
  assert.equal(data.canvas.canWriteBack, true);
  assert.equal(data.canvas.compose, true);
  assert.equal(data.model.found, true);
  assert.deepEqual(data.model.ops, ["t2i", "i2i"]);
  assert.deepEqual(data.model.refs, ["image"]);
  assert.ok(data.items.every((item: { status: string }) => item.status === "ok"));
});

test("skill check：个人画布提示成片边界，模型不存在给出替换提示", async (context) => {
  const bin = fakeBin(["ffmpeg", "ffprobe"]);
  const site = await startSite(({ method, path, query }) => {
    if (method === "GET" && path === "/api/v1/me")
      return ok({ id: 1, username: "u", role: "user" });
    if (method === "GET" && path === "/api/v1/canvas/c1/collaboration")
      return { status: 404, body: { code: 404, msg: "not found" } };
    if (
      method === "GET" &&
      path === "/api/v1/canvas/c1/collaboration/mode" &&
      query.get("active") === "false"
    )
      return ok({
        id: "c1",
        currentActive: false,
        title: "个人画布",
        revision: 5,
        payload_json: { nodes: [], edges: [] },
      });
    if (method === "GET" && path === "/api/v1/models")
      return ok([
        {
          key: "seedream",
          kind: "image",
          label: "Seedream",
          capabilities: { ops: ["t2i"], refs: { image: { on: true, max: 2 } } },
        },
      ]);
    assert.fail(`意外的请求：${method} ${path}`);
  });
  context.after(() => site.close());
  const root = tempConfig({ base: site.base, token: "t" });
  context.after(() => fs.rmSync(bin, { recursive: true, force: true }));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const res = await runCli(["skill", "check", "c1", "--model", "ghost", "--json"], {
    PATH: bin,
    XDG_CONFIG_HOME: root,
  });
  assert.equal(res.code, 0, res.stderr);
  const data = JSON.parse(res.stdout).data;
  assert.equal(data.ok, false);
  assert.equal(data.canvas.mode, "personal");
  assert.equal(data.canvas.role, "owner");
  assert.equal(data.canvas.revision, "5");
  assert.equal(data.model.found, false);
  assert.ok(data.degradations.some((line: string) => line.includes("个人画布不支持")));
  assert.ok(data.degradations.some((line: string) => line.includes("模型 ghost")));
  assert.equal(
    site.requests.every(({ method }) => method === "GET"),
    true,
  );
  assert.equal(
    site.requests.some(
      ({ path, query }) =>
        path === "/api/v1/canvas/c1/collaboration/mode" && query.get("active") === "false",
    ),
    true,
    "个人画布能力检查应走只读元数据路径",
  );
});

test("skill check：模型参考开关保留原始值，并按生成方式列出有效参考类型", async (context) => {
  const bin = fakeBin(["ffmpeg", "ffprobe"]);
  const site = await startSite(({ method, path }) => {
    if (method === "GET" && path === "/api/v1/me")
      return ok({ id: 1, username: "u", role: "user" });
    if (method === "GET" && path === "/api/v1/models")
      return ok([
        {
          key: "omni-video",
          kind: "video",
          label: "全能视频",
          capabilities: {
            ops: ["t2v", "i2v", "omni"],
            refs: {
              image: { on: true, max: 3 },
              video: { on: true, max: 1 },
              audio: { on: true, max: 1 },
            },
          },
        },
      ]);
    assert.fail(`意外的请求：${method} ${path}`);
  });
  context.after(() => site.close());
  const root = tempConfig({ base: site.base, token: "t" });
  context.after(() => fs.rmSync(bin, { recursive: true, force: true }));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const res = await runCli(["skill", "check", "--model", "omni-video", "--json"], {
    PATH: bin,
    XDG_CONFIG_HOME: root,
  });
  assert.equal(res.code, 0, res.stderr);
  const data = JSON.parse(res.stdout).data;
  assert.deepEqual(data.model.refs, ["image", "video", "audio"]);
  assert.deepEqual(data.model.refsByOp, {
    t2v: [],
    i2v: ["image"],
    omni: ["image", "video", "audio"],
  });
  const modelItem = data.items.find((item: { name: string }) => item.name === "model");
  assert.match(modelItem.detail, /按生成方式有效参考：t2v=无；i2v=image；omni=image\/video\/audio/);
});

test("skill check：远程明文站点给出警告，离线 skill 子命令不警告", async (context) => {
  const bin = fakeBin(["ffmpeg", "ffprobe"]);
  const site = await startSite(({ method, path }) => {
    if (method === "GET" && path === "/api/v1/me")
      return ok({ id: 1, username: "u", role: "user" });
    if (method === "GET" && path === "/api/v1/models") return ok([]);
    assert.fail(`意外的请求：${method} ${path}`);
  });
  context.after(() => site.close());
  const insecureBase = site.base.replace("127.0.0.1", "0.0.0.0");
  const root = tempConfig({ base: insecureBase, token: "t" });
  context.after(() => fs.rmSync(bin, { recursive: true, force: true }));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const checked = await runCli(["skill", "check", "--model", "seedream", "--json"], {
    PATH: bin,
    XDG_CONFIG_HOME: root,
  });
  assert.equal(checked.code, 0, checked.stdout + checked.stderr);
  assert.match(checked.stderr, /警告：.*明文/);

  const offline = await runCli(["skill", "path", "--base", insecureBase, "--json"], {
    PATH: bin,
    XDG_CONFIG_HOME: root,
  });
  assert.equal(offline.code, 0, offline.stdout + offline.stderr);
  assert.doesNotMatch(offline.stderr, /警告：/);
});

test("skill check：画布探测继承 5 秒超时，超时不继续当成成功", async (context) => {
  const bin = fakeBin(["ffmpeg", "ffprobe"]);
  const root = tempConfig();
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    res.setHeader("content-type", "application/json");
    if (url.pathname === "/api/v1/me") {
      res.end(JSON.stringify({ code: 0, data: { id: 1, username: "u", role: "user" } }));
      return;
    }
    if (url.pathname === "/api/v1/canvas/c1/collaboration") {
      res.statusCode = 404;
      res.end(JSON.stringify({ code: 404, msg: "not found" }));
      return;
    }
    if (
      url.pathname === "/api/v1/canvas/c1/collaboration/mode" &&
      url.searchParams.get("active") === "false"
    ) {
      const timer = setTimeout(() => {
        if (res.destroyed) return;
        res.end(JSON.stringify({ code: 0, data: { id: "c1", title: "慢画布", revision: 5 } }));
      }, 9000);
      res.on("close", () => clearTimeout(timer));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ code: 404, msg: "not found" }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  context.after(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  const config = tempConfig({ base: `http://127.0.0.1:${port}`, token: "t" });
  context.after(() => fs.rmSync(bin, { recursive: true, force: true }));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  context.after(() => fs.rmSync(config, { recursive: true, force: true }));
  const res = await runCli(["skill", "check", "c1", "--json"], {
    PATH: bin,
    XDG_CONFIG_HOME: config,
  });
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const data = JSON.parse(res.stdout).data;
  assert.equal(data.canvas, undefined);
  const canvasItem = data.items.find((item: { name: string }) => item.name === "canvas");
  assert.equal(canvasItem.status, "fail");
  assert.match(canvasItem.detail, /无法读取画布 c1/);
  assert.ok(data.degradations.some((line: string) => line.includes("超时")));
});

test("skill check：只用共享访问检查，无法确认时不回退到画布详情", async (context) => {
  const site = await startSite(({ path, query }) => {
    if (path === "/api/v1/me") return ok({ username: "u" });
    if (path === "/api/v1/canvas/c1/reader" && query.get("access_only") === "true")
      return ok({ unchanged: true });
    return { status: 404, body: { code: 404, msg: "private-detail" } };
  });
  context.after(() => site.close());
  const config = tempConfig({ base: site.base, token: "test-token" });
  context.after(() => fs.rmSync(config, { recursive: true, force: true }));
  const env = { XDG_CONFIG_HOME: config, VC_LOCALE: "en-US" };
  const shared = await runCli(["skill", "check", "c1", "--json"], env);
  const data = JSON.parse(shared.stdout).data;
  assert.equal(data.canvas.mode, "shared");
  assert.equal(data.canvas.canWriteBack, false);
  const unknown = await runCli(["skill", "check", "c2", "--json"], env);
  assert.equal(JSON.parse(unknown.stdout).data.ok, false);
  assert.doesNotMatch(unknown.stdout, /private-detail/);
  assert.match(unknown.stdout, /Cannot verify/);
  assert.ok(site.requests.every((r) => r.method === "GET" && !/\/canvas\/c\d$/.test(r.path)));
});

test("skill check：协作编辑权限不代表生成授权，回填和成片分别判断", async (context) => {
  const site = await startSite(({ path, query }) => {
    if (path === "/api/v1/me") return ok({ username: "u" });
    if (path === "/api/v1/canvas/c1/collaboration" && query.get("view") === "metadata")
      return ok({
        epoch: 1,
        canvas: { id: "c1", revision: 1 },
        role: "editor",
        canGenerate: false,
        capabilities: { actions: ["commit", "compose"] },
      });
  });
  context.after(() => site.close());
  const config = tempConfig({ base: site.base, token: "test-token" });
  context.after(() => fs.rmSync(config, { recursive: true, force: true }));
  const result = await runCli(["skill", "check", "c1", "--json"], { XDG_CONFIG_HOME: config });
  const data = JSON.parse(result.stdout).data;
  assert.equal(data.canvas.canWriteBack, false);
  assert.equal(data.canvas.compose, true);
  assert.match(result.stdout, /临时任务/);
});

test("skill check：英文环境下缺少参数仅返回英文说明，保留用法错误退出码", async (context) => {
  const root = tempConfig();
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = { XDG_CONFIG_HOME: root, VC_LOCALE: "en-US" };
  for (const args of [["skill", "check", "--model"], ["skill"]]) {
    const result = await runCli([...args, "--json"], env);
    assert.equal(result.code, 2);
    assert.match(result.stdout, /skill check/);
    assert.doesNotMatch(result.stdout, /\p{Script=Han}/u);
  }
});
