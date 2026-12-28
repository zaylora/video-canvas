import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  ok,
  runCli,
  runInPty,
  hasPty,
  startSite,
  tempConfig,
  type Json,
  type Site,
} from "./helpers/site.ts";

const canvas = {
  id: "c1",
  title: "测试画布",
  revision: 3,
  payload_json: {
    nodes: [{ id: "n_v", type: "canvas", data: { kind: "video", label: "旧镜头" } }],
    edges: [],
  },
};

const workflow = {
  nodes: [
    {
      key: "s1",
      kind: "script",
      label: "旁白",
      text: "第一句",
      position: { x: 10, y: 20 },
    },
    {
      key: "i1",
      kind: "image",
      label: "主图",
      prompt: "雨夜街道",
      model: "m1",
      params: { ratio: "16:9" },
      mode: "i2i",
      position: { x: 320, y: 20 },
    },
  ],
  edges: [
    { source: "s1", target: "i1" },
    { source: "i1", target: "n_v" },
  ],
};

const expectedOps = [
  {
    op: "create_node",
    tempId: "s1",
    kind: "script",
    label: "旁白",
    prompt: "第一句",
    position: { x: 10, y: 20 },
  },
  {
    op: "create_node",
    tempId: "i1",
    kind: "image",
    label: "主图",
    prompt: "雨夜街道",
    model: "m1",
    params: { ratio: "16:9" },
    mode: "i2i",
    position: { x: 320, y: 20 },
  },
  { op: "connect", source: "s1", target: "i1" },
  { op: "connect", source: "i1", target: "n_v" },
];

async function workflowSite(): Promise<Site> {
  return startSite((req) => {
    if (
      req.method === "GET" &&
      ["/api/v1/canvas/c1", "/api/v1/canvas/c1/snapshot"].includes(req.path)
    )
      return ok(canvas);
    if (req.method === "POST" && req.path === "/api/v1/canvas/c1/ops") {
      return ok({
        revision: 4,
        changes: [{ kind: "node", op: "create", id: "n_new" }],
        id_map: { s1: "n_1", i1: "n_2" },
        warnings: [],
      });
    }
  });
}

function writeInput(dir: string, value: unknown): string {
  const file = path.join(dir, "workflow.json");
  fs.writeFileSync(file, JSON.stringify(value));
  return file;
}

function flattened(data: Json): string {
  const paths = (data.nodes as Json[]).map((node) => node.key);
  return [paths, data.edges, data.ops].map((item) => JSON.stringify(item)).join("|");
}

test("workflow build --dry-run：只读取画布并打印节点、连线与 ops，不提交", async (context) => {
  const site = await workflowSite();
  context.after(() => site.close());
  const config = tempConfig({ base: site.base, token: "test-token" });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vc-workflow-"));
  context.after(() => fs.rmSync(config, { recursive: true, force: true }));
  context.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = writeInput(dir, workflow);

  const result = await runCli(
    ["canvas", "workflow", "build", "c1", "--input", file, "--dry-run", "--json"],
    { XDG_CONFIG_HOME: config },
  );
  assert.equal(result.code, 0, `${result.stdout} ${result.stderr}`);
  const data = JSON.parse(result.stdout).data;
  assert.equal(data.dryRun, true);
  assert.equal(data.canvasId, "c1");
  assert.equal(data.revision, 3);
  assert.deepEqual(data.ops, expectedOps);
  assert.deepEqual(data.edges, workflow.edges);
  assert.deepEqual(
    (data.nodes as Json[]).map((node) => ({ key: node.key, kind: node.kind, label: node.label })),
    [
      { key: "s1", kind: "script", label: "旁白" },
      { key: "i1", kind: "image", label: "主图" },
    ],
  );
  assert.equal(site.requests.length, 1, "dry-run 只能读取画布，不能提交");
  assert.equal(site.requests[0]?.method, "GET");
  assert.equal(site.requests[0]?.path, "/api/v1/canvas/c1/snapshot");
  assert.ok(flattened(data).includes("s1"));
});

test("workflow build --dry-run：旧服务没有快照接口时不回退到可能同步文稿的详情接口", async (context) => {
  const site = await startSite(({ method, path }) => {
    if (method === "GET" && path === "/api/v1/canvas/c1") return ok(canvas);
  });
  context.after(() => site.close());
  const config = tempConfig({ base: site.base, token: "test-token" });
  context.after(() => fs.rmSync(config, { recursive: true, force: true }));
  const result = await runCli(
    ["canvas", "workflow", "build", "c1", "--input", "-", "--dry-run", "--json"],
    { XDG_CONFIG_HOME: config },
    { input: JSON.stringify(workflow) },
  );
  assert.notEqual(result.code, 0);
  assert.match(JSON.parse(result.stdout).error.message, /只读快照.*升级/);
  assert.equal(site.requests[0]?.path, "/api/v1/canvas/c1/snapshot");
  assert.ok(site.requests.every((req) => req.method === "GET" && req.path !== "/api/v1/canvas/c1"));
});

test("workflow build --dry-run：支持从 stdin 读取输入", async (context) => {
  const site = await workflowSite();
  context.after(() => site.close());
  const config = tempConfig({ base: site.base, token: "test-token" });
  context.after(() => fs.rmSync(config, { recursive: true, force: true }));

  const result = await runCli(
    ["canvas", "workflow", "build", "c1", "--input", "-", "--dry-run", "--json"],
    { XDG_CONFIG_HOME: config },
    { input: JSON.stringify(workflow) },
  );
  assert.equal(result.code, 0, `${result.stdout} ${result.stderr}`);
  const data = JSON.parse(result.stdout).data;
  assert.equal(data.dryRun, true);
  assert.deepEqual(data.ops, expectedOps);
});

test("workflow build --dry-run：输入或引用不合法时先报用法错误且不提交", async (context) => {
  const site = await workflowSite();
  context.after(() => site.close());
  const config = tempConfig({ base: site.base, token: "test-token" });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vc-workflow-"));
  context.after(() => fs.rmSync(config, { recursive: true, force: true }));
  context.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const cases: Array<{ input: unknown; message: RegExp }> = [
    {
      input: {
        nodes: [
          { key: "a", kind: "script" },
          { key: "a", kind: "video" },
        ],
      },
      message: /重复/,
    },
    {
      input: { nodes: [{ key: "a", kind: "director" }] },
      message: /导演台/,
    },
    {
      input: {
        nodes: [{ key: "a", kind: "script", prompt: "写错字段" }],
      },
      message: /text/,
    },
    {
      input: {
        nodes: [{ key: "a", kind: "image", prompt: "x" }],
        edges: [{ source: "a", target: "missing" }],
      },
      message: /missing/,
    },
    {
      input: { nodes: [{ key: "n_v", kind: "script" }] },
      message: /冲突/,
    },
    {
      input: {
        nodes: Array.from({ length: 31 }, (_, i) => ({ key: `n${i}`, kind: "script" })),
      },
      message: /30/,
    },
  ];
  for (const [index, entry] of cases.entries()) {
    const file = writeInput(dir, entry.input);
    const result = await runCli(
      ["canvas", "workflow", "build", "c1", "--input", file, "--dry-run", "--json"],
      { XDG_CONFIG_HOME: config },
    );
    assert.equal(result.code, 2, `case ${index}: ${result.stdout} ${result.stderr}`);
    assert.match(String(JSON.parse(result.stdout).error.message), entry.message);
    assert.equal(
      site.requests.filter((req) => req.path.endsWith("/ops")).length,
      0,
      `case ${index} 不能提交`,
    );
  }
});

test("workflow build：非交互终端直接拒绝且不发出请求", async (context) => {
  const site = await workflowSite();
  context.after(() => site.close());
  const config = tempConfig({ base: site.base, token: "test-token" });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vc-workflow-"));
  context.after(() => fs.rmSync(config, { recursive: true, force: true }));
  context.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = writeInput(dir, workflow);

  const result = await runCli(["canvas", "workflow", "build", "c1", "--input", file], {
    XDG_CONFIG_HOME: config,
  });
  assert.equal(result.code, 2);
  assert.match(result.stderr, /需要交互确认/);
  assert.equal(site.requests.length, 0);
});

test(
  "workflow build：终端输入 yes 后原子提交节点与连线，并显示 key → id 映射",
  { skip: !hasPty && "需要 python3 造 pty" },
  async (context) => {
    const site = await workflowSite();
    context.after(() => site.close());
    const config = tempConfig({ base: site.base, token: "test-token" });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vc-workflow-"));
    context.after(() => fs.rmSync(config, { recursive: true, force: true }));
    context.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = writeInput(dir, workflow);

    const result = await runInPty(
      ["canvas", "workflow", "build", "c1", "--input", file],
      { XDG_CONFIG_HOME: config },
      "yes",
    );
    assert.equal(result.code, 0, `${result.stdout} ${result.stderr}`);
    assert.match(result.stdout, /已保存，版本 4/);
    assert.match(result.stdout, /s1 → n_1/);
    assert.match(result.stdout, /i1 → n_2/);
    const posts = site.requests.filter((req) => req.method === "POST");
    assert.equal(posts.length, 1);
    assert.equal(posts[0]?.path, "/api/v1/canvas/c1/ops");
    const body = posts[0]?.body as Json;
    assert.equal(body.revision, 3, "必须用确认时看到的版本提交");
    assert.deepEqual(body.ops, expectedOps);
    assert.equal(body.deleteNodeIds, undefined);
  },
);

test(
  "workflow build：输入非 yes 时取消，画布一个字节都不改",
  { skip: !hasPty && "需要 python3 造 pty" },
  async (context) => {
    const site = await workflowSite();
    context.after(() => site.close());
    const config = tempConfig({ base: site.base, token: "test-token" });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vc-workflow-"));
    context.after(() => fs.rmSync(config, { recursive: true, force: true }));
    context.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = writeInput(dir, workflow);

    const result = await runInPty(
      ["canvas", "workflow", "build", "c1", "--input", file],
      { XDG_CONFIG_HOME: config },
      "no",
    );
    assert.equal(result.code, 4);
    assert.equal(site.requests.filter((req) => req.method === "POST").length, 0);
  },
);

test("workflow build --dry-run：省略 position 的节点按依赖拓扑自动分列", async (context) => {
  const site = await workflowSite();
  context.after(() => site.close());
  const config = tempConfig({ base: site.base, token: "test-token" });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vc-workflow-"));
  context.after(() => fs.rmSync(config, { recursive: true, force: true }));
  context.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = writeInput(dir, {
    nodes: [
      { key: "s", kind: "script", label: "旁白" },
      { key: "i1", kind: "image", label: "首帧" },
      { key: "i2", kind: "image", label: "尾帧" },
      { key: "v", kind: "video", label: "镜头" },
    ],
    edges: [
      { source: "s", target: "i1" },
      { source: "s", target: "i2" },
      { source: "i1", target: "v" },
      { source: "i2", target: "v" },
    ],
  });
  const result = await runCli(
    ["canvas", "workflow", "build", "c1", "--input", file, "--dry-run", "--json"],
    { XDG_CONFIG_HOME: config },
  );
  assert.equal(result.code, 0, `${result.stdout} ${result.stderr}`);
  const data = JSON.parse(result.stdout).data;
  const positions = Object.fromEntries(
    (data.nodes as Json[]).map((node) => [node.key, node.position]),
  );
  // 已有节点 n_v（576×324）右侧 120 起第一列；按 s→图→v 分三列，同列 i1 上 i2 下（行距 80）。
  assert.deepEqual(positions, {
    s: { x: 696, y: 0 },
    i1: { x: 1392, y: 0 },
    i2: { x: 1392, y: 404 },
    v: { x: 2088, y: 0 },
  });
  assert.deepEqual(
    (data.ops as Json[]).filter((op) => op.op === "create_node").map((op) => op.position),
    [
      { x: 696, y: 0 },
      { x: 1392, y: 0 },
      { x: 1392, y: 404 },
      { x: 2088, y: 0 },
    ],
  );
});

test("workflow build --dry-run：支持分组定义并按成员贴合组框", async (context) => {
  const site = await workflowSite();
  context.after(() => site.close());
  const config = tempConfig({ base: site.base, token: "test-token" });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vc-workflow-"));
  context.after(() => fs.rmSync(config, { recursive: true, force: true }));
  context.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = writeInput(dir, {
    nodes: [
      { key: "s", kind: "script", label: "脚本", position: { x: 100, y: 100 } },
      { key: "i", kind: "image", label: "关键帧", position: { x: 800, y: 100 } },
      { key: "v", kind: "video", label: "镜头", position: { x: 1500, y: 100 } },
    ],
    edges: [
      { source: "s", target: "i" },
      { source: "i", target: "v" },
    ],
    groups: [
      { key: "g1", label: "镜头组", members: ["s", "i"] },
      { key: "g2", label: "空组", position: { x: 100, y: 700 } },
    ],
  });
  const result = await runCli(
    ["canvas", "workflow", "build", "c1", "--input", file, "--dry-run", "--json"],
    { XDG_CONFIG_HOME: config },
  );
  assert.equal(result.code, 0, `${result.stdout} ${result.stderr}`);
  const data = JSON.parse(result.stdout).data;
  const groupOps = (data.ops as Json[]).filter((op) => op.op === "create_group");
  assert.deepEqual(groupOps, [
    { op: "create_group", tempId: "g1", label: "镜头组", memberIds: ["s", "i"] },
    {
      op: "create_group",
      tempId: "g2",
      label: "空组",
      position: { x: 100, y: 700 },
    },
  ]);
  assert.deepEqual(data.groups, [
    {
      key: "g1",
      label: "镜头组",
      members: ["s", "i"],
      position: { x: 52, y: 28 },
      width: 1372,
      height: 444,
    },
    {
      key: "g2",
      label: "空组",
      members: [],
      position: { x: 100, y: 700 },
      width: 200,
      height: 140,
    },
  ]);
});

test("workflow build --dry-run：分组引用画布已有节点时保持其绝对位置", async (context) => {
  const site = await workflowSite();
  context.after(() => site.close());
  const config = tempConfig({ base: site.base, token: "test-token" });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vc-workflow-"));
  context.after(() => fs.rmSync(config, { recursive: true, force: true }));
  context.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = writeInput(dir, {
    nodes: [{ key: "s", kind: "script", label: "脚本", position: { x: 100, y: 100 } }],
    edges: [],
    groups: [{ key: "g", label: "旧组", members: ["n_v", "s"] }],
  });
  const result = await runCli(
    ["canvas", "workflow", "build", "c1", "--input", file, "--dry-run", "--json"],
    { XDG_CONFIG_HOME: config },
  );
  assert.equal(result.code, 0, `${result.stdout} ${result.stderr}`);
  const data = JSON.parse(result.stdout).data;
  assert.deepEqual(data.groups, [
    {
      key: "g",
      label: "旧组",
      members: ["n_v", "s"],
      position: { x: -48, y: -72 },
      width: 772,
      height: 544,
    },
  ]);
  const groupOp = (data.ops as Json[]).find((op) => op.op === "create_group");
  assert.deepEqual(groupOp, {
    op: "create_group",
    tempId: "g",
    label: "旧组",
    memberIds: ["n_v", "s"],
  });
});

async function collaborationWorkflowSite() {
  return startSite(({ method, path, body }) => {
    if (method === "GET" && path === "/api/v1/canvas/c1/collaboration") {
      return ok({
        epoch: 3,
        role: "editor",
        canvas: {
          id: "c1",
          revision: 7,
          payload_json: {
            nodes: [{ id: "n_v", type: "canvas", data: { kind: "video", label: "旧镜头" } }],
            edges: [],
          },
        },
      });
    }
    if (method === "GET" && path === "/api/v1/me") return ok({ id: 1 });
    if (method === "POST" && path === "/api/v1/canvas/c1/collaboration/ops") {
      return ok({ opId: body.opId, epoch: 3, revision: 8 });
    }
    return { status: 404, body: { code: 404, msg: "not found" } };
  });
}

test(
  "workflow build：协作画布省略 position 也自动排版，分组写入 parentId 与相对坐标",
  { skip: !hasPty && "需要 python3 造 pty" },
  async (context) => {
    const site = await collaborationWorkflowSite();
    context.after(() => site.close());
    const config = tempConfig({ base: site.base, token: "test-token" });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vc-workflow-"));
    context.after(() => fs.rmSync(config, { recursive: true, force: true }));
    context.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = writeInput(dir, {
      nodes: [
        { key: "s", kind: "script", label: "脚本", position: { x: 100, y: 100 } },
        { key: "i", kind: "image", label: "关键帧", position: { x: 800, y: 100 } },
        { key: "v", kind: "video", label: "镜头" },
      ],
      edges: [
        { source: "s", target: "i" },
        { source: "i", target: "v" },
      ],
      groups: [{ key: "g1", label: "镜头组", members: ["s", "i"] }],
    });
    const result = await runInPty(
      ["canvas", "workflow", "build", "c1", "--input", file],
      { XDG_CONFIG_HOME: config },
      "yes",
    );
    assert.equal(result.code, 0, `${result.stdout} ${result.stderr}`);
    const post = site.requests.find(
      ({ method, path }) => method === "POST" && path.endsWith("/ops"),
    );
    const changes = post?.body.changes as Json[];
    const nodeChange = (label: string): Json => {
      const found = changes.find(
        (change) =>
          change.kind === "node" && change.action === "create" && change.value.data.label === label,
      );
      assert.ok(found, `找不到节点变更 ${label}`);
      return found;
    };
    const groupChange = changes.find((change) => change.kind === "group");
    assert.ok(groupChange);
    const groupId = groupChange.id as string;
    // 自动节点 v 放在已有内容与显式节点右侧一列（最右 1376 + 间距 120），纵坐标对齐内容上沿 0。
    assert.deepEqual(nodeChange("镜头").value.position, { x: 1496, y: 0 });
    assert.equal(nodeChange("镜头").value.parentId, undefined);
    // s/i 入组后坐标相对组框左上角（组框见下方贴合计算）。
    assert.equal(nodeChange("脚本").value.parentId, groupId);
    assert.equal(nodeChange("关键帧").value.parentId, groupId);
    assert.deepEqual(groupChange.value, {
      position: { x: 52, y: 28 },
      width: 1372,
      height: 444,
      data: { label: "镜头组" },
    });
    assert.deepEqual(nodeChange("脚本").value.position, { x: 48, y: 72 });
    assert.deepEqual(nodeChange("关键帧").value.position, { x: 748, y: 72 });
    // 自动节点布局依据依赖：s(0) → i(1)、v 在 i 后 (2)，但 s/i 有显式位置不参与 auto 列；
    // v 自身显式缺省时从右侧开始按依赖单独成列。
  },
);

test(
  "workflow build：协作画布分组引用已有节点时提交父组与相对坐标更新",
  { skip: !hasPty && "需要 python3 造 pty" },
  async (context) => {
    const site = await collaborationWorkflowSite();
    context.after(() => site.close());
    const config = tempConfig({ base: site.base, token: "test-token" });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vc-workflow-"));
    context.after(() => fs.rmSync(config, { recursive: true, force: true }));
    context.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = writeInput(dir, {
      nodes: [{ key: "s", kind: "script", label: "脚本", position: { x: 100, y: 100 } }],
      edges: [],
      groups: [{ key: "g", label: "旧组", members: ["n_v", "s"] }],
    });
    const result = await runInPty(
      ["canvas", "workflow", "build", "c1", "--input", file],
      { XDG_CONFIG_HOME: config },
      "yes",
    );
    assert.equal(result.code, 0, `${result.stdout} ${result.stderr}`);
    const post = site.requests.find(
      ({ method, path }) => method === "POST" && path.endsWith("/ops"),
    );
    const changes = post?.body.changes as Json[];
    const group = changes.find((change) => change.kind === "group");
    assert.deepEqual(group?.value, {
      position: { x: -48, y: -72 },
      width: 772,
      height: 544,
      data: { label: "旧组" },
    });
    const created = changes.find((change) => change.kind === "node" && change.action === "create");
    assert.deepEqual(created?.value.position, { x: 148, y: 172 });
    assert.equal(created?.value.parentId, group?.id);
    const existing = changes.find(
      (change) => change.kind === "node" && change.id === "n_v" && change.fields,
    );
    assert.deepEqual(existing?.fields, {
      parentId: group?.id,
      position: { x: 48, y: 72 },
    });
  },
);

test("workflow build：角色卡需要结构化 character，个人与协作写入都携带完整数据", async (context) => {
  const site = await workflowSite();
  context.after(() => site.close());
  const config = tempConfig({ base: site.base, token: "test-token" });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vc-workflow-"));
  context.after(() => fs.rmSync(config, { recursive: true, force: true }));
  context.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const input = {
    nodes: [
      {
        key: "hero",
        kind: "character",
        label: "",
        character: {
          name: " 阿青 ",
          look: "雨夜造型",
          description: "短发",
          voicePrompt: "清亮",
        },
      },
    ],
  };
  const file = writeInput(dir, input);
  const preview = await runCli(
    ["canvas", "workflow", "build", "c1", "--input", file, "--dry-run", "--json"],
    { XDG_CONFIG_HOME: config },
  );
  assert.equal(preview.code, 0, `${preview.stdout} ${preview.stderr}`);
  const data = JSON.parse(preview.stdout).data;
  assert.equal(data.channel, "personal");
  assert.deepEqual(data.limits, { records: 1, maxRecords: 30 });
  assert.equal(data.nodes[0].label, "阿青 · 雨夜造型");
  assert.deepEqual(data.ops[0].character, {
    name: "阿青",
    look: "雨夜造型",
    description: "短发",
    voicePrompt: "清亮",
  });

  if (hasPty) {
    const commit = await runInPty(
      ["canvas", "workflow", "build", "c1", "--input", file],
      { XDG_CONFIG_HOME: config },
      "yes",
    );
    assert.equal(commit.code, 0, `${commit.stdout} ${commit.stderr}`);
    const post = site.requests.find((req) => req.method === "POST");
    assert.deepEqual(post?.body.ops[0].character, {
      name: "阿青",
      look: "雨夜造型",
      description: "短发",
      voicePrompt: "清亮",
    });
  }
});

test("workflow build --dry-run：拒绝角色卡结构缺失、非法模式与不合法的连线", async (context) => {
  const site = await workflowSite();
  context.after(() => site.close());
  const config = tempConfig({ base: site.base, token: "test-token" });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vc-workflow-"));
  context.after(() => fs.rmSync(config, { recursive: true, force: true }));
  context.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cases: Array<{ input: unknown; message: RegExp }> = [
    {
      input: { nodes: [{ key: "hero", kind: "character" }] },
      message: /character/,
    },
    {
      input: { nodes: [{ key: "hero", kind: "character", character: {} }] },
      message: /name/,
    },
    {
      input: {
        nodes: [{ key: "img", kind: "image", character: { name: "阿青" } }],
      },
      message: /character/,
    },
    {
      input: {
        nodes: [{ key: "img", kind: "image", model: "m1", mode: "t2v" }],
      },
      message: /生成方式/,
    },
    {
      input: {
        nodes: [{ key: "vid", kind: "video", model: "m1", mode: "t2i" }],
      },
      message: /生成方式/,
    },
    {
      input: { nodes: [{ key: "sb", kind: "storyboard", prompt: "不该写" }] },
      message: /分镜表/,
    },
    {
      input: { nodes: [{ key: "out", kind: "compose" }] },
      message: /kind 只能是/,
    },
    {
      input: {
        nodes: [
          { key: "vid", kind: "video" },
          { key: "still", kind: "image" },
        ],
        edges: [{ source: "vid", target: "still" }],
      },
      message: /不能连到/,
    },
    {
      input: {
        nodes: [{ key: "a", kind: "script" }],
        groups: [{ key: "g", members: ["a"] }],
        edges: [{ source: "a", target: "g" }],
      },
      message: /组不能连线|分组/,
    },
  ];
  for (const [index, entry] of cases.entries()) {
    const file = writeInput(dir, entry.input);
    const result = await runCli(
      ["canvas", "workflow", "build", "c1", "--input", file, "--dry-run", "--json"],
      { XDG_CONFIG_HOME: config },
    );
    assert.equal(result.code, 2, `case ${index}: ${result.stdout} ${result.stderr}`);
    assert.match(JSON.parse(result.stdout).error.message, entry.message);
  }
  assert.equal(site.requests.filter((req) => req.method === "POST").length, 0);
});

test(
  "workflow build：协作角色卡写入完整结构、重新挂组要求基线版本并回显 id 映射",
  { skip: !hasPty && "需要 python3 造 pty" },
  async (context) => {
    const site = await collaborationWorkflowSite();
    context.after(() => site.close());
    const config = tempConfig({ base: site.base, token: "test-token" });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vc-workflow-"));
    context.after(() => fs.rmSync(config, { recursive: true, force: true }));
    context.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = writeInput(dir, {
      nodes: [{ key: "hero", kind: "character", character: { name: "阿青" } }],
      groups: [{ key: "cast", label: "角色组", members: ["hero", "n_v"] }],
    });
    const result = await runInPty(
      ["canvas", "workflow", "build", "c1", "--input", file],
      { XDG_CONFIG_HOME: config },
      "yes",
    );
    assert.equal(result.code, 0, `${result.stdout} ${result.stderr}`);
    const post = site.requests.find(
      ({ method, path }) => method === "POST" && path.endsWith("/collaboration/ops"),
    );
    assert.equal(post?.body.requireBaseRevision, true);
    const changes = post?.body.changes as Json[];
    const created = changes.find((change) => change.kind === "node" && change.action === "create");
    const group = changes.find((change) => change.kind === "group" && change.action === "create");
    const reparented = changes.find((change) => change.kind === "node" && change.id === "n_v");
    assert.deepEqual(created?.value.data, {
      kind: "character",
      label: "阿青 · 基础形象",
      character: {
        name: "阿青",
        look: "基础形象",
        description: "",
        extras: [],
        voice: null,
      },
    });
    assert.equal(created?.value.parentId, group?.id);
    assert.equal(reparented?.fields?.parentId, group?.id);
    assert.match(result.stdout, new RegExp(`hero → ${created?.id}`));
    assert.match(result.stdout, new RegExp(`cast → ${group?.id}`));
  },
);

test("workflow build --dry-run：显示协作通道并检查展开后的变更条数与字节上限", async (context) => {
  const existing = Array.from({ length: 100 }, (_, index) => ({
    id: `existing${index}`,
    type: "canvas",
    data: { kind: "script" },
  }));
  const state: { capabilities?: Json } = {};
  const site = await startSite(({ method, path, body }) => {
    if (method === "GET" && path === "/api/v1/canvas/c1/collaboration") {
      return ok({
        epoch: 3,
        role: "editor",
        ...(state.capabilities ? { capabilities: state.capabilities } : {}),
        canvas: {
          id: "c1",
          revision: 7,
          payload_json: { nodes: existing, edges: [] },
        },
      });
    }
    if (method === "GET" && path === "/api/v1/me") return ok({ id: 1 });
    if (method === "POST") return ok({ opId: body.opId, epoch: 3, revision: 8 });
  });
  context.after(() => site.close());
  const config = tempConfig({ base: site.base, token: "t" });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vc-workflow-"));
  context.after(() => fs.rmSync(config, { recursive: true, force: true }));
  context.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const small = writeInput(dir, { nodes: [{ key: "a", kind: "script" }] });
  const preview = await runCli(
    ["canvas", "workflow", "build", "c1", "--input", small, "--dry-run", "--json"],
    { XDG_CONFIG_HOME: config },
  );
  assert.equal(preview.code, 0, `${preview.stdout} ${preview.stderr}`);
  const data = JSON.parse(preview.stdout).data;
  assert.equal(data.channel, "collaboration");
  assert.equal(data.limits.records, 1);
  assert.equal(data.limits.maxRecords, 100);
  assert.equal(data.limits.maxBytes, 256 * 1024);
  assert.ok(data.limits.bytes > 0);

  // 1 个新节点 + 1 个组 + 100 个已有成员换组 = 102 条展开变更，超过 100 条上限。
  const expanded = path.join(dir, "expanded.json");
  fs.writeFileSync(
    expanded,
    JSON.stringify({
      nodes: [{ key: "new", kind: "script" }],
      groups: [{ key: "big", members: existing.map((node) => node.id) }],
    }),
  );
  const over = await runCli(
    ["canvas", "workflow", "build", "c1", "--input", expanded, "--dry-run", "--json"],
    { XDG_CONFIG_HOME: config },
  );
  assert.equal(over.code, 2, `${over.stdout} ${over.stderr}`);
  assert.match(JSON.parse(over.stdout).error.message, /最多 100 条变更/);

  state.capabilities = {
    protocolVersion: 1,
    maxRecordsPerBatch: 1,
    maxBatchBytes: 4096,
    actions: ["commit"],
  };
  state.capabilities.protocolVersion = 2;
  const unsupported = await runCli(
    ["canvas", "workflow", "build", "c1", "--input", small, "--dry-run", "--json"],
    { XDG_CONFIG_HOME: config },
  );
  assert.notEqual(unsupported.code, 0);
  assert.match(JSON.parse(unsupported.stdout).error.message, /协作协议版本/);
  state.capabilities.protocolVersion = 1;
  const pair = writeInput(dir, {
    nodes: [
      { key: "a", kind: "script" },
      { key: "b", kind: "script" },
    ],
  });
  const tight = await runCli(
    ["canvas", "workflow", "build", "c1", "--input", pair, "--dry-run", "--json"],
    { XDG_CONFIG_HOME: config },
  );
  assert.equal(tight.code, 2, `${tight.stdout} ${tight.stderr}`);
  assert.match(JSON.parse(tight.stdout).error.message, /最多 1 条变更/);
  assert.equal(site.requests.filter((req) => req.method === "POST").length, 0);
});

test("workflow build --dry-run：分组定义不合法时报用法错误", async (context) => {
  const site = await workflowSite();
  context.after(() => site.close());
  const config = tempConfig({ base: site.base, token: "test-token" });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vc-workflow-"));
  context.after(() => fs.rmSync(config, { recursive: true, force: true }));
  context.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cases: Array<{ input: unknown; message: RegExp }> = [
    {
      input: {
        nodes: [{ key: "a", kind: "script" }],
        groups: [{ key: "a", label: "同名" }],
      },
      message: /重复/,
    },
    {
      input: {
        nodes: [{ key: "a", kind: "script" }],
        groups: [{ key: "n_v", label: "撞已有节点" }],
      },
      message: /冲突/,
    },
    {
      input: {
        nodes: [{ key: "a", kind: "script" }],
        groups: [{ key: "g", members: ["missing"] }],
      },
      message: /不存在/,
    },
    {
      input: {
        nodes: [{ key: "a", kind: "script" }],
        groups: [
          { key: "g1", members: [] },
          { key: "g2", members: ["g1"] },
        ],
      },
      message: /不能嵌套/,
    },
    {
      input: {
        nodes: [{ key: "a", kind: "script" }],
        groups: [
          { key: "g1", members: ["a"] },
          { key: "g2", members: ["a"] },
        ],
      },
      message: /不能同时属于/,
    },
  ];
  for (const [index, entry] of cases.entries()) {
    const file = writeInput(dir, entry.input);
    const result = await runCli(
      ["canvas", "workflow", "build", "c1", "--input", file, "--dry-run", "--json"],
      { XDG_CONFIG_HOME: config },
    );
    assert.equal(result.code, 2, `case ${index}: ${result.stdout} ${result.stderr}`);
    assert.match(String(JSON.parse(result.stdout).error.message), entry.message);
  }
});

test("workflow build --dry-run：按真实画幅、mediaAspect 与音频尺寸计算落点和组框", async (context) => {
  const canvas = {
    id: "c1",
    title: "尺寸画布",
    revision: 3,
    payload_json: {
      nodes: [
        {
          id: "tall",
          type: "canvas",
          position: { x: 0, y: 0 },
          data: { kind: "image", label: "竖图", params: { ratio: "9:16" } },
        },
        {
          id: "wide",
          type: "canvas",
          position: { x: 500, y: 0 },
          data: { kind: "image", label: "宽图", mediaAspect: 3 },
        },
      ],
      edges: [],
    },
  };
  const site = await startSite(({ method, path }) => {
    if (method === "GET" && path === "/api/v1/canvas/c1/snapshot") return ok(canvas);
  });
  context.after(() => site.close());
  const config = tempConfig({ base: site.base, token: "test-token" });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vc-workflow-"));
  context.after(() => fs.rmSync(config, { recursive: true, force: true }));
  context.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const input = {
    nodes: [
      { key: "a", kind: "image", params: { ratio: "9:16" } },
      { key: "b", kind: "image", params: { ratio: "9:16" } },
      { key: "voice", kind: "audio" },
    ],
    groups: [{ key: "g", members: ["wide"] }],
  };
  const file = writeInput(dir, input);
  const result = await runCli(
    ["canvas", "workflow", "build", "c1", "--input", file, "--dry-run", "--json"],
    { XDG_CONFIG_HOME: config },
  );
  assert.equal(result.code, 0, `${result.stdout} ${result.stderr}`);
  const data = JSON.parse(result.stdout).data;
  const positions = Object.fromEntries(
    (data.nodes as Json[]).map((node) => [node.key, node.position]),
  );
  assert.deepEqual(positions, {
    a: { x: 1592, y: 0 },
    b: { x: 1592, y: 656 },
    voice: { x: 1592, y: 1312 },
  });
  assert.deepEqual(data.groups, [
    {
      key: "g",
      label: "分组",
      members: ["wide"],
      position: { x: 452, y: -72 },
      width: 1068,
      height: 444,
    },
  ]);
});

test(
  "个人画布：显式指定组框尺寸时预览和执行一致拒绝，不提交",
  { skip: !hasPty && "需要 python3 造 pty" },
  async (context) => {
    const site = await workflowSite();
    context.after(() => site.close());
    const config = tempConfig({ base: site.base, token: "t" });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vc-workflow-"));
    context.after(() => fs.rmSync(config, { recursive: true, force: true }));
    context.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = writeInput(dir, {
      nodes: [{ key: "s", kind: "script" }],
      groups: [{ key: "g", width: 400 }],
    });
    const args = ["canvas", "workflow", "build", "c1", "--input", file];
    const env = { XDG_CONFIG_HOME: config };
    const preview = await runCli([...args, "--dry-run", "--json"], env);
    assert.equal(preview.code, 2, preview.stdout);
    assert.match(JSON.parse(preview.stdout).error.message, /组框尺寸/);
    const apply = await runInPty(args, env, "yes");
    assert.equal(apply.code, 2, apply.stdout + apply.stderr);
    assert.match(apply.stdout + apply.stderr, /组框尺寸/);
    assert.equal(
      site.requests.some((r) => r.method === "POST"),
      false,
    );
  },
);

test("英文环境下工作流预览和用法错误使用英文，用户提供的节点标题和操作不变", async (context) => {
  const site = await workflowSite();
  context.after(() => site.close());
  const root = tempConfig({ base: site.base, token: "t" });
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = { XDG_CONFIG_HOME: root, VC_LOCALE: "en-US" };
  const args = ["canvas", "workflow", "build", "c1", "--input", "-", "--dry-run"];
  const preview = await runCli(args, env, { input: JSON.stringify(workflow) });
  assert.equal(preview.code, 0, preview.stdout + preview.stderr);
  assert.match(preview.stdout, /Dry run/);
  assert.match(preview.stdout, /Create.*旁白/);
  assert.match(preview.stdout, /Connect s1/);
  const json = await runCli([...args, "--json"], env, { input: JSON.stringify(workflow) });
  assert.deepEqual(JSON.parse(json.stdout).data.ops, expectedOps);
  for (const input of [
    { nodes: [] },
    { nodes: [{ key: "n", kind: "director" }] },
    {
      nodes: [
        { key: "n", kind: "image" },
        { key: "n", kind: "image" },
      ],
    },
  ]) {
    const invalid = await runCli([...args, "--json"], env, { input: JSON.stringify(input) });
    assert.equal(invalid.code, 2, invalid.stdout + invalid.stderr);
    assert.doesNotMatch(invalid.stdout, /\p{Script=Han}/u);
  }
  assert.ok(site.requests.every((r) => r.method === "GET"));
});

test("英文环境下损坏的输入文件会给出英文 JSON 提示，不提交写入", async (context) => {
  const site = await startSite(() => undefined);
  context.after(() => site.close());
  const root = tempConfig({ base: site.base, token: "t" });
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "invalid.json");
  fs.writeFileSync(file, "{");
  const env = { XDG_CONFIG_HOME: root, VC_LOCALE: "en-US" };
  const result = await runCli(
    ["canvas", "workflow", "build", "c1", "--dry-run", "--input", file, "--json"],
    env,
  );
  assert.equal(result.code, 2);
  assert.match(result.stdout + result.stderr, /Invalid JSON/);
  assert.ok(site.requests.every((r) => r.method === "GET"));
});
