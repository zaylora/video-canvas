import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";

import {
  usePromptLibrary,
  type PromptLanguage,
} from "@/components/drama/prompts/use-prompt-library";
import { installDom, type DomEnv } from "@/tests/helpers/dom";
import service from "@/utils/requests/service";

/**
 * 提示词库的换语言行为：目录、内置正文、我的提示词都是一个语言一套，
 * 换语言时旧的那份要立刻清掉——留着它会让人选中中文正文去跑英文剧。
 * 状态串成一行渲染出来，断言直接读 DOM。
 */

let dom: DomEnv;
beforeAll(async () => {
  dom = await installDom();
});
afterAll(() => dom.restore());

const group = (language: "zh" | "en", name: string) => ({
  step: "plan",
  language,
  default_id: `${language}-plan`,
  items: [{ id: `${language}-plan`, revision: 1, name, description: "" }],
});

let get: ReturnType<typeof spyOn>;
afterEach(() => get.mockRestore());

/** 语言 | 目录状态 | 默认项名 | 内置正文 | 我的提示词 id */
const Probe = ({ target }: { target: PromptLanguage }) => {
  const library = usePromptLibrary();
  const state = [
    library.language,
    library.presetStatus,
    library.presets.plan?.items[0]?.name ?? "-",
    library.templates[0]?.pages[0]?.body ?? "-",
    library.mine.plan.map((item) => item.id).join(",") || "-",
  ].join("|");
  return (
    <div>
      <button type="button" onClick={() => library.setLanguage(target)}>
        切语言
      </button>
      <span data-slot="state">{state}</span>
    </div>
  );
};

const stateOf = (container: HTMLElement) =>
  container.querySelector('[data-slot="state"]')?.textContent ?? "";
const clickSwitch = async (container: HTMLElement) =>
  dom.click(container.querySelector("button") as HTMLButtonElement);

test("换语言：先清掉旧语言的目录与正文，再按新语言重拉", async () => {
  // 新语言的目录压着不放，好观察切换那一刻界面上的旧数据有没有被清掉
  let releaseCatalog: () => void = () => {};
  const catalogGate = new Promise<void>((resolve) => {
    releaseCatalog = resolve;
  });
  let catalogCalls = 0;
  get = spyOn(service, "get").mockImplementation((async (
    path: string,
    params?: Record<string, unknown>,
  ) => {
    if (path === "/drama-prompt-presets") {
      catalogCalls += 1;
      if (catalogCalls > 1) await catalogGate;
      return { items: [group("zh", "标准版"), group("en", "Standard")] };
    }
    if (path === "/drama-prompt-templates") {
      const body = params?.language === "en" ? "English body" : "中文正文";
      return { items: [{ step: "plan", pages: [{ key: "plan", label: "分集规划", body }] }] };
    }
    if (path === "/drama-prompts") {
      const language = params?.language === "en" ? "en" : "zh";
      return {
        items: [
          {
            id: `${language}-mine`,
            step: "plan",
            language,
            name: "我的规划",
            bodies: { plan: "x" },
            revision: 1,
            updated_at: "t",
          },
        ],
      };
    }
    return { items: [] };
  }) as never);

  const mounted = await dom.mount(<Probe target="en" />);
  try {
    await dom.flush();
    expect(stateOf(mounted.container)).toBe("zh|ready|标准版|中文正文|zh-mine");

    await clickSwitch(mounted.container);
    // 切换这一刻：旧语言那份立刻作废，界面按加载中走，不拿中文正文凑英文项目
    expect(stateOf(mounted.container).split("|").slice(0, 3)).toEqual(["en", "loading", "-"]);

    releaseCatalog();
    await dom.flush();
    expect(stateOf(mounted.container)).toBe("en|ready|Standard|English body|en-mine");
  } finally {
    await mounted.unmount();
  }
});

test("重复传入同一个语言是空操作，不清空已加载的目录", async () => {
  let calls = 0;
  get = spyOn(service, "get").mockImplementation((async (path: string) => {
    if (path === "/drama-prompt-presets") {
      calls += 1;
      return { items: [group("zh", "标准版")] };
    }
    if (path === "/drama-prompt-templates") {
      return {
        items: [{ step: "plan", pages: [{ key: "plan", label: "分集规划", body: "中文正文" }] }],
      };
    }
    return { items: [] };
  }) as never);

  const mounted = await dom.mount(<Probe target="zh" />);
  try {
    await dom.flush();
    expect(calls).toBe(1);
    await clickSwitch(mounted.container);
    await dom.flush();
    expect(stateOf(mounted.container).split("|").slice(1, 4)).toEqual([
      "ready",
      "标准版",
      "中文正文",
    ]);
    expect(calls).toBe(1);
  } finally {
    await mounted.unmount();
  }
});
