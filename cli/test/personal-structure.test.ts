import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { hasPty, ok, runCli, runInPty, startSite, tempConfig } from "./helpers/site.ts";

const canvas = {
  id: "c1",
  title: "个人画布",
  revision: 3,
  payload_json: {
    nodes: [
      {
        id: "a",
        type: "canvas",
        position: { x: 100, y: 50 },
        data: { kind: "script", label: "A" },
      },
      {
        id: "b",
        type: "canvas",
        position: { x: 900, y: 450 },
        data: { kind: "image", label: "B" },
      },
      {
        id: "c",
        type: "canvas",
        position: { x: 300, y: 700 },
        data: { kind: "video", label: "C" },
      },
      {
        id: "g",
        type: "group",
        position: { x: 0, y: 0 },
        width: 400,
        height: 300,
        data: { label: "组" },
      },
      {
        id: "m",
        type: "canvas",
        parentId: "g",
        position: { x: 20, y: 30 },
        data: { kind: "image", label: "M" },
      },
    ],
    edges: [
      { id: "e1", source: "a", target: "b" },
      { id: "e2", source: "b", target: "c" },
    ],
  },
};

async function personalSite() {
  return startSite(({ method, path, body }) => {
    if (method === "GET" && path === "/api/v1/canvas/c1") return ok(canvas);
    if (method === "POST" && path === "/api/v1/canvas/c1/ops")
      return ok({ revision: 4, changes: [], id_map: {} });
    if (method === "GET" && path === "/api/v1/canvas/c1/collaboration")
      return { status: 404, body: { code: 404, msg: "not found" } };
    if (method === "GET" && path === "/api/v1/me") return ok({ id: 1 });
    assert.fail(`意外的请求：${method} ${path} ${JSON.stringify(body)}`);
  });
}

test(
  "个人画布：node move 提交 move 与分组调整 ops",
  { skip: !hasPty && "需要 python3 造 pty" },
  async (context) => {
    const site = await personalSite();
    context.after(() => site.close());
    const env = { XDG_CONFIG_HOME: tempConfig({ base: site.base, token: "t" }) };

    const moved = await runInPty(
      ["canvas", "node", "move", "c1", "a", "--at", "80,40"],
      env,
      "yes",
    );
    assert.equal(moved.code, 0, moved.stdout + moved.stderr);

    const intoGroup = await runInPty(
      ["canvas", "node", "move", "c1", "a", "--group", "g", "--at", "30,40"],
      env,
      "yes",
    );
    assert.equal(intoGroup.code, 0, intoGroup.stdout + intoGroup.stderr);

    const outOfGroup = await runInPty(
      ["canvas", "node", "move", "c1", "m", "--group", "none", "--at", "5,6"],
      env,
      "yes",
    );
    assert.equal(outOfGroup.code, 0, outOfGroup.stdout + outOfGroup.stderr);

    const posts = site.requests.filter(
      ({ method, path }) => method === "POST" && path.endsWith("/ops"),
    );
    assert.deepEqual(
      posts.map(({ body }) => ({ revision: body.revision, ops: body.ops })),
      [
        { revision: 3, ops: [{ op: "move", id: "a", position: { x: 80, y: 40 } }] },
        {
          revision: 3,
          ops: [
            { op: "set_group", id: "g", addMembers: ["a"] },
            { op: "move", id: "a", position: { x: 30, y: 40 } },
          ],
        },
        {
          revision: 3,
          ops: [
            { op: "set_group", id: "g", removeMembers: ["m"] },
            { op: "move", id: "m", position: { x: 5, y: 6 } },
          ],
        },
      ],
    );
  },
);

test(
  "个人画布：node arrange 按原有横向顺序排开",
  { skip: !hasPty && "需要 python3 造 pty" },
  async (context) => {
    const site = await personalSite();
    context.after(() => site.close());
    const env = { XDG_CONFIG_HOME: tempConfig({ base: site.base, token: "t" }) };
    const result = await runInPty(
      ["canvas", "node", "arrange", "c1", "a", "b", "c", "--mode", "row"],
      env,
      "yes",
    );
    assert.equal(result.code, 0, result.stdout + result.stderr);
    const post = site.requests.find(
      ({ method, path }) => method === "POST" && path.endsWith("/ops"),
    );
    assert.deepEqual(post?.body.ops, [
      { op: "move", id: "a", position: { x: 100, y: 50 } },
      { op: "move", id: "c", position: { x: 796, y: 50 } },
      { op: "move", id: "b", position: { x: 1492, y: 50 } },
    ]);
  },
);

test(
  "个人画布：按服务端分配的组编号创建分组，允许改名和移动",
  { skip: !hasPty && "需要 python3 造 pty" },
  async (context) => {
    const site = await personalSite();
    context.after(() => site.close());
    const env = { XDG_CONFIG_HOME: tempConfig({ base: site.base, token: "t" }) };
    for (const params of [
      ["add", "c1", "--label", "场景", "--at", "20,30"],
      ["set", "c1", "g", "--label", "新组", "--at", "40,50"],
    ]) {
      const result = await runInPty(["canvas", "group", ...params], env, "yes");
      assert.equal(result.code, 0, result.stdout + result.stderr);
    }
    const posts = site.requests.filter(({ method }) => method === "POST");
    assert.deepEqual(
      posts.map(({ body }) => body),
      [
        { revision: 3, ops: [{ op: "create_group", label: "场景", position: { x: 20, y: 30 } }] },
        {
          revision: 3,
          ops: [
            { op: "set_group", id: "g", label: "新组" },
            { op: "move", id: "g", position: { x: 40, y: 50 } },
          ],
        },
      ],
    );
  },
);

test("个人画布：当前节点接口不能指定组 ID、尺寸或删除组，在确认前拒绝", async (context) => {
  const site = await personalSite();
  context.after(() => site.close());
  const env = { XDG_CONFIG_HOME: tempConfig({ base: site.base, token: "t" }) };
  for (const [params, message] of [
    [["add", "c1", "g1"], /自动分配/],
    [["add", "c1", "--width", "500"], /组框尺寸/],
    [["set", "c1", "g", "--height", "200"], /组框尺寸/],
    [["rm", "c1", "g"], /在画布中解组/],
  ] as const) {
    const result = await runCli(["canvas", "group", ...params, "--json"], env);
    assert.equal(result.code, 2, result.stdout);
    assert.match(JSON.parse(result.stdout).error.message, message);
  }
  assert.equal(
    site.requests.some(({ method }) => method === "POST"),
    false,
  );
});

test(
  "个人画布：group set 只改坐标时只提交 move",
  { skip: !hasPty && "需要 python3 造 pty" },
  async (context) => {
    const site = await personalSite();
    context.after(() => site.close());
    const env = { XDG_CONFIG_HOME: tempConfig({ base: site.base, token: "t" }) };
    const result = await runInPty(
      ["canvas", "group", "set", "c1", "g", "--at", "40,50"],
      env,
      "yes",
    );
    assert.equal(result.code, 0, result.stdout + result.stderr);
    const post = site.requests.find(
      ({ method, path }) => method === "POST" && path.endsWith("/ops"),
    );
    assert.deepEqual(post?.body.ops, [{ op: "move", id: "g", position: { x: 40, y: 50 } }]);
  },
);

test("个人画布结构命令不需要协作版本参数，非交互仍拒绝写入", async (context) => {
  const site = await personalSite();
  context.after(() => site.close());
  const env = { XDG_CONFIG_HOME: tempConfig({ base: site.base, token: "t" }) };
  const result = await runCli(["canvas", "node", "arrange", "c1", "a", "b", "--mode", "row"], env);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /需要交互确认/);
  assert.equal(
    site.requests.some(({ method }) => method === "POST"),
    false,
  );
});

test("个人画布：node arrange 超过 30 个节点时在确认前拒绝", async (context) => {
  const site = await personalSite();
  context.after(() => site.close());
  const env = { XDG_CONFIG_HOME: tempConfig({ base: site.base, token: "t" }) };
  const ids = Array.from({ length: 31 }, (_, index) => `n${index}`);
  const result = await runCli(
    ["canvas", "node", "arrange", "c1", ...ids, "--mode", "row", "--json"],
    env,
  );
  assert.equal(result.code, 2, result.stdout);
  assert.match(JSON.parse(result.stdout).error.message, /最多排列 30 个节点/);
  assert.equal(
    site.requests.some(({ method, path }) => method === "POST" || path === "/api/v1/canvas/c1"),
    false,
  );
});

test("结构命令带显式 --epoch/--revision 时遇到失效协作会话不回退个人通道", async (context) => {
  const failures = [
    { status: 404, body: { code: 404, msg: "not found" } },
    { status: 409, body: { code: 30018, msg: "协作会话已变更" } },
    { status: 409, body: { code: 30019, msg: "画布不在协作中" } },
  ];
  const commands = [
    ["canvas", "node", "move", "c1", "a", "--at", "80,40"],
    ["canvas", "node", "arrange", "c1", "a", "b", "--mode", "row"],
    ["canvas", "group", "set", "c1", "g", "--label", "新组"],
  ];
  for (const failure of failures) {
    const site = await startSite(({ path }) => {
      if (path === "/api/v1/canvas/c1/collaboration") return failure;
      return { status: 404, body: { code: 404, msg: "not found" } };
    });
    context.after(() => site.close());
    const env = { XDG_CONFIG_HOME: tempConfig({ base: site.base, token: "t" }) };
    for (const command of commands) {
      const result = await runCli([...command, "--epoch", "1", "--revision", "2", "--json"], env);
      assert.equal(result.code, 1, `${command.join(" ")}: ${result.stdout} ${result.stderr}`);
      const error = JSON.parse(result.stdout).error;
      assert.equal(error.code, 30018, `${command.join(" ")}: ${result.stdout}`);
      assert.equal(error.reason, "epoch_expired");
      assert.match(error.message, /请重新读取当前协作会话/);
    }
    assert.equal(
      site.requests.some(({ method }) => method === "POST"),
      false,
      "显式协作版本下不能静默写入个人画布",
    );
  }
});

test("探测后切换到协作画布时停止操作，不向任一通道写入", { skip: !hasPty }, async (context) => {
  let probes = 0;
  const site = await startSite(({ path }) => {
    if (path === "/api/v1/me") return ok({ id: 1 });
    if (path.endsWith("/collaboration")) {
      if (++probes === 1) return;
      return ok({ epoch: 9, role: "owner", canvas });
    }
    if (path === "/api/v1/canvas/c1")
      return ok({ ...canvas, collaboration_active: true, collaboration_epoch: 9 });
  });
  context.after(() => site.close());
  const env = { XDG_CONFIG_HOME: tempConfig({ base: site.base, token: "t" }) };
  const result = await runInPty(["canvas", "node", "move", "c1", "a", "--at", "80,40"], env, "yes");
  assert.notEqual(result.code, 0);
  assert.match(result.stdout + result.stderr, /请重新读取当前协作会话/);
  assert.ok(site.requests.every((r) => r.method === "GET"));
});

test(
  "英文环境下移动、排列与个人组框限制均可读，不改输入参数",
  { skip: !hasPty },
  async (context) => {
    const site = await personalSite();
    context.after(() => site.close());
    const root = tempConfig({ base: site.base, token: "t" });
    context.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const env = { XDG_CONFIG_HOME: root, VC_LOCALE: "en-US" };
    const rejected = await runCli(["canvas", "group", "add", "c1", "my-id", "--json"], env);
    assert.equal(rejected.code, 2);
    assert.match(rejected.stdout, /group ID/);
    assert.doesNotMatch(rejected.stdout, /\p{Script=Han}/u);
    const moved = await runInPty(["canvas", "node", "move", "c1", "a", "--at", "80,40"], env, "no");
    assert.equal(moved.code, 4, moved.stdout + moved.stderr);
    assert.match(moved.stdout, /Move/);
    assert.match(moved.stdout, /Position 80,40/);
    assert.match(moved.stdout, /Cancelled/);
    const arranged = await runInPty(
      ["canvas", "node", "arrange", "c1", "a", "b", "--mode", "row"],
      env,
      "yes",
    );
    assert.equal(arranged.code, 0, arranged.stdout + arranged.stderr);
    assert.match(arranged.stdout, /Arrange 2 nodes/);
    assert.match(arranged.stdout, /Saved.*revision 4/);
    assert.equal(site.requests.filter((r) => r.method === "POST").length, 1);
  },
);
