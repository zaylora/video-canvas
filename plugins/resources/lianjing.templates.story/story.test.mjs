import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("分镜叙事模板保留原画布引用和提示词用途", () => {
  const pack = JSON.parse(readFileSync(new URL("./manifest.json", import.meta.url), "utf8"));
  assert.deepEqual(Object.keys(pack).sort(), [
    "author",
    "pluginId",
    "surface",
    "templates",
    "version",
  ]);
  assert.equal(pack.pluginId, "lianjing.templates.story");
  assert.equal(pack.version, "1.0.1");
  assert.deepEqual(pack.author, { name: "quchenchen", url: "https://github.com/quchenchen/" });
  assert.equal(pack.surface, "canvas.imagePrompt.templates");
  const expected = [
    ["storyboard_25_grid", "film", "5x5"],
    ["story_pitch_four_grid", "grid", "2x2"],
    ["image_projection_after_3s", "clock", "3 seconds later"],
    ["image_projection_before_5s", "history", "5 seconds before"],
  ];
  assert.equal(pack.templates.length, expected.length);
  pack.templates.forEach((item, i) => {
    const [id, icon, phrase] = expected[i];
    assert.deepEqual(Object.keys(item).sort(), ["group", "icon", "id", "name", "prompt", "usage"]);
    assert.equal(item.id, id);
    assert.equal(item.icon, icon);
    assert.equal(item.group, "分镜叙事");
    assert.ok(item.name.trim() && item.usage.trim());
    assert.ok(item.prompt.includes(phrase), id);
  });
});

test("宫格分镜与前后帧推演保留各自的输出画幅和时间方向", () => {
  const { templates } = JSON.parse(
    readFileSync(new URL("./manifest.json", import.meta.url), "utf8"),
  );
  const prompts = new Map(templates.map(({ id, prompt }) => [id, prompt]));
  assert.match(prompts.get("storyboard_25_grid"), /twenty-five same-ratio frames.*5x5 grid/);
  assert.match(prompts.get("story_pitch_four_grid"), /four same-ratio frames.*2x2 grid/);
  for (const [id, direction] of [
    ["image_projection_before_5s", "past"],
    ["image_projection_after_3s", "future"],
  ]) {
    assert.ok(prompts.get(id).includes(direction + " keyframe"));
    assert.match(prompts.get(id), /one single frame with no collage/);
  }
});
