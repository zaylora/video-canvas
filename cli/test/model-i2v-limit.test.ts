import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { ok, runCli, startSite, tempConfig } from "./helpers/site.ts";

test("model show 区分图生视频和通用的图片上限，保留原始 JSON", async (context) => {
  const refs = { image: { on: true, max: 9, max_mb: 10, max_i2v: 2 } };
  const site = await startSite(() =>
    ok([{ key: "demo", kind: "video", capabilities: { ops: ["i2v", "omni"], refs } }]),
  );
  context.after(() => site.close());
  const config = tempConfig({ base: site.base, token: "test-token" });
  context.after(() => fs.rmSync(config, { recursive: true, force: true }));
  const show = (...args: string[]) =>
    runCli(["model", "show", "demo", ...args], { XDG_CONFIG_HOME: config });
  const result = await show();
  assert.match(result.stdout, /image.*最多 9 个[\s\S]*图生视频最多 2 张/);
  assert.deepEqual(JSON.parse((await show("--json")).stdout).data.capabilities.refs, refs);
  const english = await runCli(["model", "show", "demo"], {
    XDG_CONFIG_HOME: config,
    VC_LOCALE: "en-US",
  });
  assert.match(english.stdout, /Image-to-video: up to 2 images/);
  assert.doesNotMatch(english.stdout, /\p{Script=Han}/u);
  assert.match(english.stdout, /image.*up to 9/);
  refs.image.max = 1;
  assert.doesNotMatch((await show()).stdout, /图生视频最多 2 张/);
  refs.image.max_i2v = 0;
  assert.doesNotMatch((await show()).stdout, /图生视频最多/);
});
