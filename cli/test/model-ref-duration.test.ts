import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { ok, runCli, startSite, tempConfig } from "./helpers/site.ts";

test("model show 仅展示启用的音视频参考时长上限，保留原始 JSON 配置", async (context) => {
  const refs = {
    audio: { on: true, max: 2, max_mb: 10, max_total_seconds: 15 },
    video: { on: true, max: 4, max_mb: 100, max_total_seconds: 30 },
  };
  const site = await startSite(() =>
    ok([{ key: "demo", kind: "video", capabilities: { ops: ["omni"], refs } }]),
  );
  context.after(() => site.close());
  const config = tempConfig({ base: site.base, token: "test-token" });
  context.after(() => fs.rmSync(config, { recursive: true, force: true }));
  const show = (...args: string[]) =>
    runCli(["model", "show", "demo", ...args], { XDG_CONFIG_HOME: config });
  const result = await show();
  assert.match(result.stdout, /audio.*总时长.*15 秒/);
  assert.match(result.stdout, /video.*总时长.*30 秒/);
  assert.deepEqual(JSON.parse((await show("--json")).stdout).data.capabilities.refs, refs);
  const english = await runCli(["model", "show", "demo"], {
    XDG_CONFIG_HOME: config,
    VC_LOCALE: "en-US",
  });
  assert.match(english.stdout, /audio.*total duration up to 15s/);
  assert.match(english.stdout, /video.*total duration up to 30s/);
  assert.doesNotMatch(english.stdout, /\p{Script=Han}/u);
  refs.audio.on = false;
  refs.video.max_total_seconds = 0;
  assert.doesNotMatch((await show()).stdout, /总时长/);
});
