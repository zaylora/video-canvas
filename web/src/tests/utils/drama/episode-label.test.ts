import { describe, expect, test } from "bun:test";

import { castLabel, episodeLabel } from "@/utils/drama/episode-label";

describe("集标题按成片语言显示", () => {
  test("中文项目保持「第 N 集 · 标题」", () => {
    expect(episodeLabel(3, "门槛上的雨", "zh")).toBe("第 3 集 · 门槛上的雨");
    // 标题里已经写了「第 3 集」也不动：中文剧本的标题本来就不带集号，保持原样最省事
    expect(episodeLabel(3, "第 3 集 门槛上的雨", "zh")).toBe("第 3 集 · 第 3 集 门槛上的雨");
  });

  test("英文项目用标题本身，不再拼中文的「第 N 集」", () => {
    // 分集规划产出的英文标题自带集号，再拼一遍就是「第 1 集 · Episode 1: …」
    expect(episodeLabel(1, "Episode 1: The Forbidden Garden", "en")).toBe(
      "Episode 1: The Forbidden Garden",
    );
    expect(episodeLabel(2, "episode 2 - the scarecrow", "en")).toBe("episode 2 - the scarecrow");
  });

  test("英文项目手写的集没有集号时补上 Episode N", () => {
    expect(episodeLabel(5, "The Long Night", "en")).toBe("Episode 5 · The Long Night");
    expect(episodeLabel(5, "  ", "en")).toBe("Episode 5");
  });

  test("场次人物行前缀", () => {
    expect(castLabel("zh")).toBe("出场人物");
    expect(castLabel("en")).toBe("Cast");
  });
});
