import assert from "node:assert/strict";
import fs from "node:fs";

import test from "node:test";

import { ok, runCli, startSite, tempConfig } from "./helpers/site.ts";

test("协作画布：node arrange 按真实画幅计算间距，环路按绝对 y、x 排序", async (context) => {
  const graph = {
    nodes: [
      { id: "end", position: { x: 20, y: 0 }, data: { kind: "video" } },
      { id: "a", position: { x: 0, y: 10 }, data: { kind: "image", params: { ratio: "9:16" } } },
      { id: "b", position: { x: 0, y: 20 }, data: { kind: "image", mediaAspect: 2 } },
      { id: "c", parentId: "group", position: { x: 0, y: 5 }, data: { kind: "audio" } },
      { id: "group", type: "group", position: { x: 10, y: 20 } },
      { id: "outside", position: { x: 10000, y: 999 } },
    ],
    edges: [
      ["a", "b"],
      ["b", "a"],
      ["a", "b"],
      ["a", "end"],
      ["b", "end"],
      ["c", "end"],
      ["outside", "a"],
      ["a", "a"],
      ["gone", "c"],
    ].map(([source, target]) => ({ source, target })),
  };
  const site = await startSite(({ method, path, body }) => {
    if (method === "GET" && path.endsWith("/collaboration")) {
      return ok({
        epoch: 3,
        role: "editor",
        canvas: { id: "c1", revision: 7, payload_json: graph },
      });
    }
    if (path.endsWith("/me")) return ok({ id: 1 });
    if (path.endsWith("/collaboration/ops")) return ok({ opId: body.opId, epoch: 3, revision: 8 });
  });
  context.after(() => site.close());
  const root = tempConfig({ base: site.base, token: "t" });
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = { XDG_CONFIG_HOME: root };

  const arrange = (...ids: string[]) =>
    runCli(
      [
        "canvas",
        "node",
        "arrange",
        "c1",
        ...ids,
        "--mode",
        "auto",
        "--epoch",
        "3",
        "--revision",
        "7",
        "--json",
      ],
      env,
    );
  const denied = await arrange("group", "a");
  assert.notEqual(denied.code, 0);
  assert.equal(
    site.requests.some((r) => r.method === "POST"),
    false,
  );
  const result = await arrange("end", "b", "c", "a", "a");
  assert.equal(result.code, 0, result.stdout + result.stderr);
  assert.deepEqual(site.requests.find((r) => r.method === "POST")?.body.changes, [
    { kind: "node", id: "end", fields: { position: { x: 1212, y: 0 } } },
    { kind: "node", id: "b", fields: { position: { x: 444, y: 0 } } },
    { kind: "node", id: "c", fields: { position: { x: -10, y: 636 } } },
    { kind: "node", id: "a", fields: { position: { x: 0, y: 0 } } },
  ]);
});
