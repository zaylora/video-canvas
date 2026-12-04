import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { act, type Context as ReactContext } from "react";

import type { DramaJob, EpisodeSummary } from "@/api/drama/type";
import type { AssetPromptsRecovery as RecoveryType } from "@/pages/drama/workspace/asset-prompts-recovery";
import type { DramaWorkspace } from "@/pages/drama/workspace/use-workspace";
import { installDom, type DomEnv } from "@/tests/helpers/dom";

/** 资产提示词恢复入口：拆解第二步失败后，用户能从这个按钮补写提示词 */

const submitted: Array<{ sid: string; body: { step: string; episodes: number[] } }> = [];
// 组件收可注入的提交函数：不走全局 mock，免得影响别的测试文件
const fakeSubmit = async (sid: string, body: { step: string; episodes: number[] }) => {
  submitted.push({ sid, body });
  return {
    id: "next",
    step: body.step,
    episodes: body.episodes,
    status: "queued",
    progress: 0,
  } as DramaJob;
};

let dom: DomEnv;
let AssetPromptsRecovery: typeof RecoveryType;
let Context: ReactContext<DramaWorkspace | null>;
beforeAll(async () => {
  dom = await installDom();
  AssetPromptsRecovery = (await import("@/pages/drama/workspace/asset-prompts-recovery"))
    .AssetPromptsRecovery;
  Context = (await import("@/pages/drama/workspace/context")).DramaWorkspaceContext;
}, 60_000);
afterAll(() => dom?.restore());

const episode = (no: number, pending: boolean): EpisodeSummary =>
  ({
    no,
    title: `第${no}集`,
    scriptStatus: "ready",
    locked: true,
    assetPromptsPending: pending,
  }) as EpisodeSummary;

const job = (patch: Partial<DramaJob>): DramaJob =>
  ({
    id: "j1",
    step: "asset_prompts",
    episodes: [1],
    status: "failed",
    progress: 0,
    ...patch,
  }) as DramaJob;

async function render(episodes: EpisodeSummary[], jobs: DramaJob[] = [], ep = 0) {
  submitted.length = 0;
  const view = await dom.mount(
    <Context.Provider
      value={
        { drama: { id: "d1", episodes }, jobs, refresh: () => void 0 } as unknown as DramaWorkspace
      }
    >
      <AssetPromptsRecovery ep={ep} submit={fakeSubmit} />
    </Context.Provider>,
  );
  const button = [...view.container.querySelectorAll("button")].find((b) =>
    (b.textContent ?? "").includes("补写资产提示词"),
  );
  const text = view.container.textContent ?? "";
  const result = {
    button,
    text,
    submit: async () => {
      await act(async () => {
        button?.click();
        await Promise.resolve();
      });
      return [...submitted];
    },
  };
  return result;
}

describe("资产管理：资产提示词恢复入口", () => {
  test("有集提示词待补：显示按钮，列出集号，点击提交 asset_prompts", async () => {
    const view = await render([episode(1, true), episode(2, false), episode(3, true)]);
    expect(view.button).toBeTruthy();
    expect(view.text).toContain("第 1、3 集");
    const calls = await view.submit();
    expect(calls).toEqual([{ sid: "d1", body: { step: "asset_prompts", episodes: [1, 3] } }]);
  });

  test("全部已补写：不显示入口", async () => {
    const view = await render([episode(1, false), episode(2, false)]);
    expect(view.button).toBeUndefined();
  });

  test("已有提示词任务在跑：按钮禁用，防止重复提交", async () => {
    const view = await render([episode(1, true)], [job({ status: "running", progress: 40 })]);
    expect(view.button?.disabled).toBe(true);
  });

  test("只针对当前选中的集：选第 2 集时不带第 1 集", async () => {
    const view = await render([episode(1, true), episode(2, true)], [], 2);
    expect(view.text).toContain("第 2 集");
    expect(view.text).not.toContain("第 1 集");
    const calls = await view.submit();
    expect(calls).toEqual([{ sid: "d1", body: { step: "asset_prompts", episodes: [2] } }]);
  });

  test("选中的集没有待补：不显示入口", async () => {
    const view = await render([episode(1, true), episode(2, false)], [], 2);
    expect(view.button).toBeUndefined();
  });
});
