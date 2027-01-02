import { describe, expect, test } from "bun:test";

import type { Capabilities } from "@/api/model/type";
import type { NodeCharacter } from "@/types";
import type { RefAsset } from "@/utils/drama/segment-assets";
import { boardLine } from "@/utils/drama/board";
import { planSegmentInput } from "@/utils/drama/segment-input";

/** 角色卡节点自带的数据：补充图 2、音频音色 9（素材 id 在 payload 里是字符串） */
const roleData = (patch: Partial<NodeCharacter> = {}): NodeCharacter => ({
  name: "林川",
  look: "",
  description: "",
  extras: [{ assetId: "2", src: "https://cdn/2" }],
  voice: { mode: "audio", assetId: "9", src: "https://cdn/9", origin: "upload" },
  ...patch,
});

/** 角色卡节点资产：主图 1（节点自己的 assetId / src） */
const character = (id: string, patch: Partial<RefAsset> = {}): RefAsset => ({
  id,
  type: "character",
  name: "林川",
  look: "",
  label: "林川",
  episodes: [],
  kind: "character",
  src: "https://cdn/1",
  mediaType: "image",
  assetId: "1",
  character: roleData(),
  generating: false,
  ...patch,
});

const scene = (id: string, patch: Partial<RefAsset> = {}): RefAsset => ({
  id,
  type: "scene",
  name: "村口",
  look: "",
  label: "村口",
  episodes: [],
  kind: "image",
  src: "https://cdn/s",
  mediaType: "image",
  assetId: "5",
  generating: false,
  ...patch,
});

/** 画布上的音频节点资产：没有形象图，只提供参考音频 */
const audio = (id: string, patch: Partial<RefAsset> = {}): RefAsset => ({
  id,
  type: "audio",
  name: "旁白",
  look: "",
  label: "旁白",
  episodes: [],
  kind: "audio",
  src: "https://cdn/a",
  mediaType: "audio",
  assetId: "24",
  generating: false,
  ...patch,
});

/** 全能参考视频模型：参考图 ≤ max、可选参考音频，时长 4–15 */
const video = (
  over: { ops?: Capabilities["ops"]; max?: number; audio?: boolean } = {},
): Capabilities => ({
  ops: over.ops ?? ["t2v", "i2v", "omni"],
  refs: {
    image: { on: true, max: over.max ?? 9, max_mb: 10 },
    audio: { on: over.audio ?? true, max: 3, max_mb: 10 },
    video: { on: false, max: 0, max_mb: 0 },
  },
  prompt: { max_length: 2000 },
  params: {
    duration: { type: "number", label: "时长", open: true, min: 4, max: 15, default: 5 },
  },
});

const base = {
  seconds: 12,
  ratio: "9:16",
  overrides: {},
};

describe("planSegmentInput：@ 解析与参考素材组装（契约 §13）", () => {
  const assets = [character("n1"), scene("n2")];

  test("角色卡展开成主图 + 补充图（参考图）和声音（参考音频），@ 在提示词里换成名字 / 图片编号", () => {
    const plan = planSegmentInput({
      ...base,
      caps: video(),
      prompt: "@[林川](n1)走进@[村口](n2)",
      assets,
    });
    expect(plan.op).toBe("omni");
    expect(plan.input.images).toEqual([5, 1, 2]);
    expect(plan.input.audios).toEqual([9]);
    expect(plan.input.prompt).toStartWith("林川（图片2中的人物）走进图片1");
    expect(plan.input.prompt).toContain("林川（图片2中的人物）说话时，音色参考音频1。");
    expect(plan.input.duration).toBe(12);
    expect(plan.errors).toEqual({});
    expect(plan.imageCount).toBe(3);
    expect(plan.imageMax).toBe(9);
    // 角色卡音色也算素材：素材条据此显示「音频 n/上限」，不然音色带没带看不出来
    expect(plan.audioCount).toBe(1);
    expect(plan.audioMax).toBe(3);
    const linkedChar = plan.refs.find((ref) => ref.id === "n1");
    expect(linkedChar).toMatchObject({ state: "image", imageCount: 2, voice: "used" });
  });

  test("超出参考图上限按顺序截断，提示第几张起未带入，角色卡被截的部分标出来", () => {
    const plan = planSegmentInput({
      ...base,
      caps: video({ max: 2 }),
      prompt: "@[村口](n2)@[林川](n1)",
      assets,
    });
    expect(plan.input.images).toEqual([5, 1]);
    expect(plan.notices.join("")).toContain("参考图最多 2 张");
    expect(plan.refs.find((ref) => ref.id === "n1")).toMatchObject({
      imageCount: 1,
      truncated: true,
    });
  });

  test("模型不收参考音频：阻止提交，角色标记为声音被忽略", () => {
    const plan = planSegmentInput({
      ...base,
      caps: video({ audio: false }),
      prompt: "@[林川](n1)",
      assets,
    });
    expect(plan.input.audios).toBeUndefined();
    expect(plan.errors.audios).toBeTruthy();
    expect(plan.refs[0].voice).toBe("ignored");
  });

  test("角色没有声音：不带音频，也不提示", () => {
    const plan = planSegmentInput({
      ...base,
      caps: video(),
      prompt: "@[林川](n1)",
      assets: [character("n1", { character: roleData({ voice: null }) }), scene("n2")],
    });
    expect(plan.input.audios).toBeUndefined();
    expect(plan.refs[0].voice).toBe("none");
  });

  test("音频资产 @ 后作为参考音频提交；没有参考图时退回全能参考，不报缺参考素材", () => {
    const plan = planSegmentInput({
      ...base,
      caps: video(),
      prompt: "旁白用@[旁白](a1)的音色",
      assets: [audio("a1")],
    });
    expect(plan.op).toBe("omni");
    expect(plan.input.audios).toEqual([24]);
    expect(plan.input.prompt).toBe("旁白用音频1的音色");
    expect(plan.refs[0]).toMatchObject({ id: "a1", state: "audio", imageCount: 0 });
    expect(plan.errors).toEqual({});
  });

  test("音频和角色卡同时引用：音频在前占音频1，角色声音排在后面", () => {
    const plan = planSegmentInput({
      ...base,
      caps: video(),
      prompt: "@[林川](n1)看着窗外。旁白用@[旁白](a1)的音色",
      assets: [character("n1"), audio("a1")],
    });
    expect(plan.input.audios).toEqual([24, 9]);
    expect(plan.input.prompt).toContain("旁白用音频1的音色");
    expect(plan.input.prompt).toContain("林川（图片1中的人物）说话时，音色参考音频2。");
  });

  test("音频节点还没有素材：不当参考音频，标成只用文字", () => {
    const caps = video();
    caps.params.generate_audio = {
      type: "boolean",
      label: "生成音频",
      open: true,
      default: false,
    };
    const plan = planSegmentInput({
      ...base,
      caps,
      prompt: "旁白用@[旁白](a1)的音色",
      assets: [audio("a1", { src: null, assetId: undefined })],
    });
    expect(plan.input.audios).toBeUndefined();
    expect(plan.refs[0]).toMatchObject({ state: "text" });
    expect(plan.op).toBe("t2v");
    // 音频没带进请求，就不能因为默认关声音而拦下这个纯文字片段
    expect(plan.errors.generate_audio).toBeUndefined();
  });

  test("模型不支持参考音频：@ 了旁白就阻止提交，不静默丢掉音色", () => {
    const plan = planSegmentInput({
      ...base,
      caps: video({ ops: ["t2v", "i2v"] }),
      prompt: "旁白用@[旁白](a1)的音色",
      assets: [audio("a1")],
    });
    expect(plan.input.audios).toBeUndefined();
    expect(plan.errors.audios).toBeTruthy();
  });

  test("模型支持全能参考但没开参考音频：旁白同样阻止提交", () => {
    const plan = planSegmentInput({
      ...base,
      caps: video({ audio: false }),
      prompt: "@[村口](n2)，旁白用@[旁白](a1)的音色",
      assets: [scene("n2"), audio("a1")],
    });
    expect(plan.input.audios).toBeUndefined();
    expect(plan.errors.audios).toBeTruthy();
  });

  test("带独立旁白音频时关闭声音生成：报错要求开启", () => {
    const caps = video();
    caps.params.generate_audio = {
      type: "boolean",
      label: "生成音频",
      open: true,
      default: true,
    };
    const plan = planSegmentInput({
      ...base,
      caps,
      overrides: { generate_audio: false },
      prompt: "旁白用@[旁白](a1)的音色",
      assets: [audio("a1")],
    });
    expect(plan.errors.generate_audio).toBeTruthy();
  });

  test("声音仍在生成时阻止片段提交，失败后可复用已经绑定的声音", () => {
    for (const voiceTaskStatus of ["running", "failed"]) {
      const plan = planSegmentInput({
        ...base,
        caps: video(),
        prompt: "@[林川](n1)说话",
        assets: [character("n1", { voiceTaskId: "101", voiceTaskStatus })],
      });
      expect(Boolean(plan.errors.audios)).toBe(voiceTaskStatus === "running");
      expect(plan.input.audios).toEqual([9]);
    }
  });

  test("没有图的资产只保留文字：空角色节点（没有形象图也没音色）、场景没有素材都不进参考图，也不算失效", () => {
    const plan = planSegmentInput({
      ...base,
      caps: video(),
      prompt: "@[林川](n1)在@[村口](n2)",
      assets: [
        character("n1", { src: null, assetId: undefined, character: roleData({ voice: null }) }),
        scene("n2", { src: null, assetId: undefined }),
      ],
    });
    expect(plan.refs.map((ref) => ref.state)).toEqual(["text", "text"]);
    expect(plan.input.images).toBeUndefined();
    expect(plan.input.prompt).toBe("林川在村口");
    // 一张图都没有且模型有文生视频：退回 t2v，不报缺参考素材，也没有别的要拦的
    expect(plan.op).toBe("t2v");
    expect(plan.errors).toEqual({});
  });

  test("有音色没有主图的旁白只带音色：不报缺图，按画外音提交", () => {
    const plan = planSegmentInput({
      ...base,
      caps: video(),
      prompt: "@[林川](n1)说：“走吧。”",
      assets: [character("n1", { src: null, assetId: undefined })],
    });
    // 只 @ 了角色卡的声音也算有参考素材，走全能参考；文生视频没有参考音频口
    expect(plan.op).toBe("omni");
    expect(plan.input.images).toBeUndefined();
    expect(plan.input.audios).toEqual([9]);
    expect(plan.errors).toEqual({});
    expect(String(plan.input.prompt)).toContain(
      "【人物音色对应】\n林川（画外音）：音色参考音频1。",
    );
    expect(String(plan.input.prompt)).not.toContain("【人物参考】");
  });

  test("引用的节点已被删：标成失效、记下名字，提示词退回成名字，不阻断", () => {
    const plan = planSegmentInput({
      ...base,
      caps: video(),
      prompt: "@[旧场景](gone)里@[村口](n2)",
      assets: [scene("n2")],
    });
    expect(plan.deadLabels).toEqual(["旧场景"]);
    expect(plan.refs[0]).toMatchObject({ id: "gone", label: "旧场景", state: "dead" });
    expect(plan.input.prompt).toBe("旧场景里图片1");
    expect(plan.errors).toEqual({});
  });

  test("音色素材已失效：保留角色文字引用，跳过音频并提示失效", () => {
    const plan = planSegmentInput({
      ...base,
      caps: video(),
      prompt: "@[林川](n1)",
      assets: [character("n1", { voiceUnavailable: true })],
    });
    expect(plan.deadLabels).toEqual(["林川"]);
    expect(plan.refs[0]?.voice).toBe("invalid");
    expect(plan.input.audios).toBeUndefined();
  });

  test("已保存的失效标记也提示音色失效，同时保留角色图", () => {
    const role = character("n1", { voice: { ...audio } });
    const plan = planSegmentInput({
      ...base,
      caps: video(),
      prompt: "@[林川](n1)",
      assets: [
        {
          ...role,
          character: { ...role.character!, voice: { ...role.character!.voice!, invalid: true } },
        },
      ],
    });
    expect(plan.deadLabels).toEqual(["林川"]);
    expect(plan.refs[0]).toMatchObject({ state: "image", voice: "invalid" });
    expect(plan.input.audios).toBeUndefined();
  });

  test("角色节点正在生成形象：assetId 还指着上一版，不当参考图，只用文字", () => {
    const plan = planSegmentInput({
      ...base,
      caps: video(),
      prompt: "@[林川](n1)",
      assets: [character("n1", { generating: true })],
    });
    expect(plan.refs[0].state).toBe("text");
    expect(plan.input.images).toBeUndefined();
  });

  test("角色节点缺角色数据（异常数据）：按失效处理，记下名字，不阻断", () => {
    const plan = planSegmentInput({
      ...base,
      caps: video(),
      prompt: "@[林川](n1)",
      assets: [character("n1", { character: undefined })],
    });
    expect(plan.refs[0].state).toBe("dead");
    expect(plan.deadLabels).toEqual(["林川"]);
  });

  test("同一个资产引用多次只算一次，按第一次出现的顺序", () => {
    const plan = planSegmentInput({
      ...base,
      caps: video(),
      prompt: "@[村口](n2)@[林川](n1)@[村口](n2)",
      assets,
    });
    expect(plan.refs.map((ref) => ref.id)).toEqual(["n2", "n1"]);
    expect(plan.input.images).toEqual([5, 1, 2]);
  });
});

describe("planSegmentInput：时长与校验", () => {
  test("片段时长超出模型范围：按上限提交，并提示", () => {
    const plan = planSegmentInput({
      ...base,
      seconds: 20,
      caps: video(),
      prompt: "一个镜头",
      assets: [],
    });
    expect(plan.input.duration).toBe(15);
    expect(plan.notices.join("")).toContain("15");
  });

  test("提示词为空：报错并指向提示词", () => {
    const plan = planSegmentInput({
      ...base,
      caps: video(),
      prompt: "  ",
      assets: [],
    });
    expect(plan.errors.prompt).toBeTruthy();
  });

  test("只有全能参考的模型又没有任何参考图：报错要求至少一个参考素材", () => {
    const plan = planSegmentInput({
      ...base,
      caps: video({ ops: ["omni"] }),
      prompt: "一个镜头",
      assets: [],
    });
    expect(plan.op).toBe("omni");
    expect(plan.errors.images).toBeTruthy();
  });

  test("模型能力还没加载：不组装", () => {
    const plan = planSegmentInput({
      ...base,
      caps: undefined,
      prompt: "x",
      assets: [],
    });
    expect(plan.input).toEqual({});
  });
});

describe("planSegmentInput：故事板作为第一张参考图", () => {
  const assets = [character("n1"), scene("n2")];
  const board = { assetId: "31", src: "https://cdn/31.png", stale: false, shotCount: 3 };
  const prompt = "@[林川](n1)走进@[村口](n2)";

  test("有故事板：排在参考图第一张，提示词开头加说明行，其余引用从图片2起编号", () => {
    const plan = planSegmentInput({ ...base, caps: video(), prompt, assets, board });
    expect(plan.op).toBe("omni");
    expect(plan.input.images).toEqual([31, 5, 1, 2]);
    // 说明行按故事板的镜头数和短剧画幅写，并原样交给片场预览
    const line = boardLine(3, "9:16");
    expect(plan.boardLine).toBe(line);
    expect(plan.input.prompt).toStartWith(`${line}\n林川（图片3中的人物）走进图片2`);
    expect(plan.board).toEqual({ state: "image", reason: "" });
    expect(plan.errors).toEqual({});
    expect(plan.imageCount).toBe(4);
    // 参考素材条只列提示词里的资产，故事板单独显示
    expect(plan.refs.map((ref) => ref.id)).toEqual(["n1", "n2"]);
  });

  test("没有引用任何资产也能带故事板：从文生视频变成全能参考", () => {
    const plan = planSegmentInput({
      ...base,
      caps: video(),
      prompt: "一个人走进村口",
      assets,
      board,
    });
    expect(plan.op).toBe("omni");
    expect(plan.input.images).toEqual([31]);
    const without = planSegmentInput({ ...base, caps: video(), prompt: "一个人走进村口", assets });
    expect(without.op).toBe("t2v");
    expect(without.input.images).toBeUndefined();
  });

  test("提示词是英文（H3 转写稿）：说明行也用英文", () => {
    const english =
      "integrated_multimodal_description: [Shot 1] @[林川](n1) walks into @[村口](n2).";
    const plan = planSegmentInput({ ...base, caps: video(), prompt: english, assets, board });
    const line = boardLine(3, "9:16", "en");
    expect(plan.boardLine).toBe(line);
    expect(plan.input.prompt).toStartWith(`${line}\n`);
  });

  test("故事板过期：照样带上，并提示已过期", () => {
    const plan = planSegmentInput({
      ...base,
      caps: video(),
      prompt,
      assets,
      board: { ...board, stale: true },
    });
    expect((plan.input.images as number[])[0]).toBe(31);
    expect(plan.board.state).toBe("stale");
    expect(plan.notices).toContain("故事板已过期，原稿在出图之后改过");
  });

  test("片段参考图计数显示当前方式的上限", () => {
    const caps = video({ ops: ["i2v"], max: 30 });
    caps.refs.image.max_i2v = 2;
    expect(planSegmentInput({ ...base, caps, prompt, assets }).imageMax).toBe(2);
    caps.ops = ["i2v", "omni"];
    expect(planSegmentInput({ ...base, caps, prompt, assets }).imageMax).toBe(30);
  });

  test("只有图生视频的模型会把第一张图当首帧：不带故事板", () => {
    const plan = planSegmentInput({
      ...base,
      caps: video({ ops: ["t2v", "i2v"] }),
      prompt,
      assets,
      board,
    });
    expect(plan.op).toBe("i2v");
    expect(plan.input.images).not.toContain(31);
    expect(plan.input.prompt).not.toContain("分镜宫格图");
    expect(plan.boardLine).toBe("");
    expect(plan.board).toEqual({
      state: "unsupported",
      reason: "当前模型把第一张图当首帧，故事板未带入",
    });
  });

  test("只能文生视频的模型：不带故事板", () => {
    const plan = planSegmentInput({
      ...base,
      caps: video({ ops: ["t2v"] }),
      prompt: "走进村口",
      assets,
      board,
    });
    expect(plan.input.images).toBeUndefined();
    expect(plan.board).toEqual({
      state: "unsupported",
      reason: "当前模型不收参考图，故事板未带入",
    });
  });

  test("本次关掉故事板：不带，和没有故事板时一样组装", () => {
    const off = planSegmentInput({ ...base, caps: video(), prompt, assets, board, boardOff: true });
    const none = planSegmentInput({ ...base, caps: video(), prompt, assets });
    expect(off.input).toEqual(none.input);
    expect(off.board).toEqual({ state: "off", reason: "本次已关掉故事板" });
    expect(none.board).toEqual({ state: "none", reason: "" });
  });

  test("带上故事板后超出参考图上限：故事板仍在第一张，报错提示可以关掉故事板", () => {
    const plan = planSegmentInput({ ...base, caps: video({ max: 2 }), prompt, assets, board });
    expect((plan.input.images as number[])[0]).toBe(31);
    expect(plan.errors.images).toContain("关掉故事板");
  });
});

/** H3 全参考六段转写稿：引用只在 subject_definitions，正文用 <Subject N>（官方 ref-en 指南） */
const h3Reference = [
  "subject_definitions:",
  "<Subject 1> is the young man in @[林川](n1), with short black hair.",
  "<Subject 2> is the village entrance in @[村口](n2), with a stone archway.",
  "",
  "summary:",
  "[reference generation + audio reference] <Subject 1> walks through <Subject 2>.",
  "",
  "retention_analysis:",
  "<Subject 1> (appears in [Shot 1], [Shot 2]): fully_preserved - his face and hair are retained.",
  "<Subject 2> (appears in [Shot 1]): fully_preserved - the archway is retained.",
  "",
  "detailed_description:",
  "The target video is live-action with warm dusk light.",
  "[Shot 1] <Subject 1> walks through <Subject 2>.",
  "[Shot 2] At 00:05.000, the shot cuts to a close-up of <Subject 1> (S1), who says: <d>[Chinese] 到了。</d>",
  "",
  "overall_soundscape:",
  "Footsteps on gravel.",
  "",
  "non_diegetic_music:",
  "N/A",
].join("\n");

/** 文生三字段转写稿 */
const h3Text =
  "integrated_multimodal_description: [Shot 1] Live-action, a man walks into a village.\n\noverall_soundscape: Wind.\n\nnon_diegetic_music: N/A";

const h3Caps = (over: Parameters<typeof video>[0] = {}): Capabilities => ({
  ...video(over),
  prompt_format: "h3",
});

describe("planSegmentInput：H3 全参考写法按官方格式组装", () => {
  const assets = [character("n1"), scene("n2")];
  const board = { assetId: "31", src: "https://cdn/31.png", stale: false, shotCount: 2 };

  test("引用换成 <Picture N>，故事板和角色音色写成定义行，不追加中文人物块", () => {
    const plan = planSegmentInput({ ...base, caps: h3Caps(), prompt: h3Reference, assets, board });
    expect(plan.op).toBe("omni");
    expect(plan.errors).toEqual({});
    expect(plan.input.images).toEqual([31, 5, 1, 2]);
    expect(plan.input.audios).toEqual([9]);
    const prompt = plan.input.prompt as string;
    expect(prompt).toStartWith(
      "subject_definitions:\n<Picture 1> is a storyboard reference for [Shot 1] to [Shot 2]",
    );
    expect(prompt).toContain(
      "<Subject 1> is the young man in <Picture 3> and <Picture 4>, with short black hair.",
    );
    expect(prompt).toContain(
      "<Subject 2> is the village entrance in <Picture 2>, with a stone archway.",
    );
    expect(prompt).toContain("<Audio 1> is the voice-timbre reference for <Subject 1> (S1).");
    expect(prompt).toContain(
      "retention_analysis:\n<Picture 1> (storyboard for [Shot 1] to [Shot 2]): partially_preserved - ",
    );
    expect(prompt).toContain("reframed for 9:16");
    expect(prompt).toMatch(/\n<Audio 1>: reference - [^\n]*<Subject 1>/);
    for (const gone of ["@[", "图片", "【人物参考】", "【人物音色对应】", "Image 1 is"]) {
      expect(prompt).not.toContain(gone);
    }
    // 六段仍按官方顺序
    const order = [
      "subject_definitions:",
      "summary:",
      "retention_analysis:",
      "detailed_description:",
      "overall_soundscape:",
      "non_diegetic_music:",
    ].map((name) => prompt.indexOf(name));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    // 片场预览显示故事板加进去的两行：定义 + 保留说明（故事板 §18 的要求都在里面）
    expect(plan.boardLine).toStartWith(
      "<Picture 1> is a storyboard reference for [Shot 1] to [Shot 2]",
    );
    expect(plan.boardLine).toContain(
      " <Picture 1> (storyboard for [Shot 1] to [Shot 2]): partially_preserved",
    );
    for (const want of [
      "panels 3-4 are unused",
      "continuity between shots",
      "follow the subject definitions",
      "style described in detailed_description",
      "grid lines, borders, panel numbers, annotation text, linework and colors do not appear",
    ]) {
      expect(plan.boardLine).toContain(want);
    }
  });

  test("没有故事板：编号从图片 1 起，不写故事板定义", () => {
    const plan = planSegmentInput({ ...base, caps: h3Caps(), prompt: h3Reference, assets });
    const prompt = plan.input.prompt as string;
    expect(plan.input.images).toEqual([5, 1, 2]);
    expect(prompt).toContain("<Subject 2> is the village entrance in <Picture 1>,");
    expect(prompt).toContain("in <Picture 2> and <Picture 3>,");
    expect(prompt).not.toContain("storyboard");
    expect(plan.boardLine).toBe("");
  });

  test("只有声音的引用（旁白音频）换成 <Audio N>，角色音色排在它后面", () => {
    const withNarrator = h3Reference
      .replace(
        "with a stone archway.\n",
        "with a stone archway.\n@[旁白](n3) is the voice-timbre reference for the narrator (S2).\n",
      )
      .replace(
        "the archway is retained.\n",
        "the archway is retained.\n@[旁白](n3): reference - only the narrator's timbre is followed.\n",
      );
    const plan = planSegmentInput({
      ...base,
      caps: h3Caps(),
      prompt: withNarrator,
      assets: [...assets, audio("n3")],
    });
    const prompt = plan.input.prompt as string;
    expect(plan.input.audios).toEqual([24, 9]);
    expect(prompt).toContain("<Audio 1> is the voice-timbre reference for the narrator (S2).");
    expect(prompt).toContain("<Audio 1>: reference - only the narrator's timbre is followed.");
    expect(prompt).toContain("<Audio 2> is the voice-timbre reference for <Subject 1> (S1).");
    expect(prompt).not.toContain("<Audio 1> is the voice-timbre reference for <Subject 1>");
  });

  test("没图的资产按名字写，不编造编号", () => {
    const plan = planSegmentInput({
      ...base,
      caps: h3Caps(),
      prompt: h3Reference,
      assets: [character("n1"), scene("n2", { src: null, assetId: undefined })],
    });
    const prompt = plan.input.prompt as string;
    expect(prompt).toContain("<Subject 2> is the village entrance in 村口,");
    expect(prompt).toContain("in <Picture 1> and <Picture 2>,");
  });

  test("超出提示词长度上限：按组装后的英文全文算", () => {
    const caps = { ...h3Caps(), prompt: { max_length: 200 } };
    const plan = planSegmentInput({ ...base, caps, prompt: h3Reference, assets });
    expect(plan.errors.prompt).toBe("提示词不能超过 200 个字");
  });

  test("全参考稿但这次一张参考图都带不上：阻止提交，提示重新转写", () => {
    const plan = planSegmentInput({
      ...base,
      caps: h3Caps(),
      prompt: h3Reference,
      assets: [
        character("n1", {
          src: null,
          assetId: undefined,
          character: roleData({ voice: undefined }),
        }),
        scene("n2", { src: null, assetId: undefined }),
      ],
    });
    expect(plan.op).toBe("t2v");
    expect(plan.errors.prompt).toContain("重新转写");
  });

  test("转写后移除了角色的全部形象图、只留音色：外观定义不填成音频编号，阻止提交并提示恢复角色图或重新转写", () => {
    const plan = planSegmentInput({
      ...base,
      caps: h3Caps(),
      prompt: h3Reference,
      assets: [
        character("n1", { src: null, assetId: undefined, character: roleData({ extras: [] }) }),
        scene("n2"),
      ],
    });
    expect(plan.input.prompt as string).not.toMatch(/<Subject 1> is the young man in <Audio/);
    expect(plan.errors.prompt).toContain("林川");
    expect(plan.errors.prompt).toContain("重新转写");
  });

  /** 旁白角色转写时只有音色：转写稿里它只出现在音色定义行和保留说明行，不是 <Subject N> */
  const narratorVoiceLines = h3Reference
    .replace(
      "with a stone archway.\n",
      "with a stone archway.\n@[旁白](n4) is the voice-timbre reference for the narrator (S2).\n",
    )
    .replace(
      "the archway is retained.\n",
      "the archway is retained.\n@[旁白](n4): reference - only the narrator's timbre is followed.\n",
    );
  const narratorVoice: NodeCharacter["voice"] = {
    mode: "audio",
    assetId: "19",
    src: "https://cdn/19",
    origin: "upload",
  };
  /** 旁白角色卡：主图 7、补充图 8、音色 19（withVoice 为假时没有音色） */
  const narrator = (withVoice = true) =>
    character("n4", {
      name: "旁白",
      label: "旁白",
      assetId: "7",
      src: "https://cdn/7",
      character: roleData({
        name: "旁白",
        extras: [{ assetId: "8", src: "https://cdn/8" }],
        voice: withVoice ? narratorVoice : undefined,
      }),
    });

  test("旁白转写后又补了角色图：音色定义仍指向原音频，转写稿没用到的形象图不带入", () => {
    const plan = planSegmentInput({
      ...base,
      caps: h3Caps(),
      prompt: narratorVoiceLines,
      assets: [...assets, narrator()],
    });
    expect(plan.errors).toEqual({});
    expect(plan.input.images).toEqual([5, 1, 2]);
    expect(plan.input.audios).toEqual([9, 19]);
    const prompt = plan.input.prompt as string;
    expect(prompt).toContain("<Audio 2> is the voice-timbre reference for the narrator (S2).");
    expect(prompt).toContain("<Audio 2>: reference - only the narrator's timbre is followed.");
    expect(prompt).toContain("<Audio 1> is the voice-timbre reference for <Subject 1> (S1).");
    // 不再为旁白补一行音色定义：转写稿已经写了
    expect(prompt.match(/is the voice-timbre reference for/g)).toHaveLength(2);
    expect(prompt).not.toContain("<Picture 4>");
    const view = plan.refs.find((ref) => ref.id === "n4");
    expect(view).toMatchObject({ imageCount: 0, voice: "used" });
    expect(plan.notices.join("")).toContain("旁白");
    expect(plan.notices.join("")).toContain("重新转写");
  });

  test.each([
    ["角色音色被移除", () => narrator(false)],
    [
      "只有音色的旁白角色移除了音色",
      () => ({
        ...narrator(false),
        src: null,
        assetId: undefined,
        character: roleData({ name: "旁白", extras: [], voice: undefined }),
      }),
    ],
    ["旁白音频没有素材", () => audio("n4", { src: null, assetId: undefined })],
  ])(
    "转写稿把引用当音色参考、这次却没带上声音（%s）：不填成图片编号，阻止提交并提示恢复音色或重新转写",
    (_, make) => {
      const plan = planSegmentInput({
        ...base,
        caps: h3Caps(),
        prompt: narratorVoiceLines,
        assets: [...assets, make()],
      });
      expect(plan.input.prompt as string).not.toMatch(
        /<Picture \d+> is the voice-timbre reference/,
      );
      expect(plan.errors.prompt).toContain("旁白");
      expect(plan.errors.prompt).toContain("音色");
      expect(plan.errors.prompt).toContain("重新转写");
    },
  );

  test("转写稿给有形象的角色也写了音色定义行：那一行填音频编号，不再重复补一行", () => {
    const both = h3Reference.replace(
      "with short black hair.\n",
      "with short black hair.\n@[林川](n1) is the voice-timbre reference for <Subject 1> (S1).\n",
    );
    const withRetention = both.replace(
      "his face and hair are retained.",
      "his face and hair are retained.\n@[林川](n1): reference - only his voice timbre is followed.",
    );
    const plan = planSegmentInput({ ...base, caps: h3Caps(), prompt: withRetention, assets });
    expect(plan.errors).toEqual({});
    const prompt = plan.input.prompt as string;
    expect(prompt).toContain("in <Picture 2> and <Picture 3>, with short black hair.");
    expect(prompt).toContain("<Audio 1>: reference - only his voice timbre is followed.");
    expect(
      prompt.match(/<Audio 1> is the voice-timbre reference for <Subject 1> \(S1\)\./g),
    ).toHaveLength(1);
    expect(prompt).not.toMatch(/<Picture \d+> is the voice-timbre reference/);
  });

  test("只支持全能参考的模型、这次一个参考素材都带不上：阻止提交，提示先准备参考素材", () => {
    const empty = [
      character("n1", {
        src: null,
        assetId: undefined,
        character: roleData({ extras: [], voice: undefined }),
      }),
      scene("n2", { src: null, assetId: undefined }),
    ];
    for (const prompt of [h3Reference, h3Text]) {
      const plan = planSegmentInput({
        ...base,
        caps: h3Caps({ ops: ["omni"] }),
        prompt,
        assets: empty,
      });
      expect(plan.op).toBe("omni");
      expect(plan.input.images).toBeUndefined();
      expect(plan.input.audios).toBeUndefined();
      expect(Object.values(plan.errors).join("|")).toContain("参考素材");
    }
  });

  test("旧的三字段稿遇到带参考素材的生成：照旧组装提交，不拦", () => {
    const legacy =
      "integrated_multimodal_description: [Shot 1] @[林川](n1) walks into @[村口](n2).";
    const plan = planSegmentInput({ ...base, caps: h3Caps(), prompt: legacy, assets, board });
    expect(plan.errors).toEqual({});
    expect(plan.boardLine).toBe(boardLine(2, "9:16", "en"));
    expect(plan.input.prompt).toStartWith(`${plan.boardLine}\n`);
    expect(plan.input.prompt).toContain("【人物参考】");
  });

  test("文生三字段稿、没有参考素材：原样提交，不提示", () => {
    const plan = planSegmentInput({ ...base, caps: h3Caps(), prompt: h3Text, assets });
    expect(plan.op).toBe("t2v");
    expect(plan.input.prompt).toBe(h3Text);
    expect(plan.notices).toEqual([]);
  });

  test("不是 H3 模型：六段稿也不改写（只按通用规则展开）", () => {
    const plan = planSegmentInput({ ...base, caps: video(), prompt: h3Reference, assets });
    expect(plan.input.prompt).toContain("【人物参考】");
  });
});
