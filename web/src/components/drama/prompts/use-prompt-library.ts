import { useCallback, useEffect, useRef, useState } from "react";

import {
  createMyPrompt,
  deleteMyPrompt,
  listDramaSkills,
  listMyPrompts,
  listPromptPresets,
  listPromptTemplates,
  updateMyPrompt,
} from "@/api/drama";
import type {
  DramaSkill,
  MyPrompt,
  PromptLanguage,
  PromptPresetGroup,
  PromptStep,
  PromptTemplate,
} from "@/api/drama/type";
import { SKILL_STEPS } from "@/utils/drama/prompts";
import type { PromptDraft } from "@/utils/drama/prompts";

/** 提示词库：内置正文、我的提示词、可用技能，以及对「我的提示词」的增改删 */
export interface PromptLibrary {
  /** 是否已加载完（成功或失败） */
  ready: boolean;
  /** 当前取用的语言 */
  language: PromptLanguage;
  /** 切换语言：目录、内置正文与我的提示词都会重新按新语言拉一遍；旧语言的那份立刻作废 */
  setLanguage: (language: PromptLanguage) => void;
  /** 当前语言的预设目录：中英文各一套，界面上只会看到自己这一种 */
  presets: Partial<Record<PromptStep, PromptPresetGroup>>;
  presetStatus: "loading" | "ready" | "error";
  refreshPresets: () => void;
  /** 各环节的内置正文 */
  templates: PromptTemplate[];
  templateStatus: "loading" | "ready" | "error";
  /** 各环节的我的提示词，按更新时间倒序 */
  mine: Record<PromptStep, MyPrompt[]>;
  /** 各环节可用的技能 */
  skills: Record<PromptStep, DramaSkill[]>;
  /**
   * 保存草稿：新建或修改；67017 / 409 等错误向上抛，由编辑器就地展示
   * @param draft 编辑器里的草稿
   * @returns 保存后的条目
   */
  save: (draft: PromptDraft) => Promise<MyPrompt>;
  /**
   * 删除一条我的提示词；已建的短剧不受影响（快照）
   * @param item 要删的条目
   */
  remove: (item: MyPrompt) => Promise<void>;
}

const emptyByStep = <T>(): Record<PromptStep, T[]> => ({
  plan: [],
  scripts: [],
  assets: [],
  asset_prompts: [],
  video: [],
  board: [],
});

/**
 * 提示词库：挂载时一次拉齐内置正文、我的提示词和各环节的可用技能；
 * 开拍设置弹窗与工作台「提示词设置」共用。读取失败的那一项按空处理（全局 toast 已提示）。
 *
 * language 是项目 / 表单的成片语言：目录、内置正文和我的提示词都只取同一语言的那份。
 * 混着列会让人选中中文正文去跑英文剧，那是最难发现的一类错。
 * 开拍设置里用户随时可以切成片语言，所以语言由 setLanguage 驱动而不是只读传入。
 * @param initialLanguage 初始语言，默认中文
 */
export function usePromptLibrary(initialLanguage: PromptLanguage = "zh"): PromptLibrary {
  const [language, setLanguageState] = useState<PromptLanguage>(initialLanguage);
  const [ready, setReady] = useState(false);
  const [presets, setPresets] = useState<PromptLibrary["presets"]>({});
  const [presetStatus, setPresetStatus] = useState<PromptLibrary["presetStatus"]>("loading");
  const [request, setRequest] = useState(0);
  const [templates, setTemplates] = useState<PromptTemplate[]>([]);
  const [templateStatus, setTemplateStatus] = useState<PromptLibrary["templateStatus"]>("loading");
  const [mine, setMine] = useState<Record<PromptStep, MyPrompt[]>>(emptyByStep);
  const [skills, setSkills] = useState<Record<PromptStep, DramaSkill[]>>(emptyByStep);
  const alive = useRef(true);
  /** 已经生效的语言：setLanguage 用它判断是不是真的换了语言（重复传入是空操作） */
  const currentLanguage = useRef<PromptLanguage>(initialLanguage);

  /**
   * 换语言时先把旧语言那份清掉：目录、内置正文和我的提示词都是一个语言一套，
   * 留着旧的会让人选中中文正文去跑英文剧（后端只会回一句「这条提示词是另一种语言的」）。
   * 新的那份由下面的 effect 重新拉，这期间界面按「加载中」走，不会拿旧正文去估价或建剧。
   */
  const setLanguage = useCallback((next: PromptLanguage) => {
    if (currentLanguage.current === next) return;
    currentLanguage.current = next;
    setLanguageState(next);
    setPresets({});
    setTemplates([]);
    setMine(emptyByStep<MyPrompt>());
    setPresetStatus("loading");
    setTemplateStatus("loading");
  }, []);

  useEffect(() => {
    let current = true;
    void listPromptPresets().then(
      (groups) => {
        if (!current) return;
        // 目录一次返回六环节 × 两种语言，这里只留当前语言的，按环节建索引
        const mine = groups.filter((group) => group.language === language);
        setPresets(Object.fromEntries(mine.map((group) => [group.step, group])));
        setPresetStatus("ready");
      },
      () => {
        if (current) setPresetStatus("error");
      },
    );
    void listPromptTemplates(language).then(
      (items) => {
        if (!current) return;
        setTemplates(items);
        setTemplateStatus("ready");
      },
      () => {
        if (current) setTemplateStatus("error");
      },
    );
    return () => {
      current = false;
    };
  }, [request, language]);

  const refreshPresets = useCallback(() => {
    setPresetStatus("loading");
    setTemplateStatus("loading");
    setRequest((previous) => previous + 1);
  }, []);

  useEffect(() => {
    alive.current = true;
    let current = true;
    void (async () => {
      const [mineAll, ...skillLists] = await Promise.allSettled([
        listMyPrompts(undefined, language),
        ...SKILL_STEPS.map((item) => listDramaSkills(item.key)),
      ]);
      if (!current) return;
      if (mineAll.status === "fulfilled") {
        const grouped = emptyByStep<MyPrompt>();
        for (const item of mineAll.value) grouped[item.step]?.push(item);
        setMine(grouped);
      }
      const bySkill = emptyByStep<DramaSkill>();
      skillLists.forEach((result, index) => {
        if (result.status === "fulfilled") bySkill[SKILL_STEPS[index].key] = result.value;
      });
      setSkills(bySkill);
      setReady(true);
    })();
    return () => {
      current = false;
      alive.current = false;
    };
  }, [language]);

  const save = useCallback(
    async (draft: PromptDraft): Promise<MyPrompt> => {
      const input = {
        step: draft.step,
        language,
        name: draft.name.trim(),
        bodies: draft.bodies,
      };
      const saved = draft.id
        ? await updateMyPrompt(draft.id, { ...input, revision: draft.revision })
        : await createMyPrompt(input);
      if (alive.current) {
        setMine((prev) => ({
          ...prev,
          [saved.step]: [saved, ...prev[saved.step].filter((item) => item.id !== saved.id)],
        }));
      }
      return saved;
    },
    [language],
  );
  const remove = useCallback(async (item: MyPrompt) => {
    await deleteMyPrompt(item.id);
    if (alive.current) {
      setMine((prev) => ({
        ...prev,
        [item.step]: prev[item.step].filter((entry) => entry.id !== item.id),
      }));
    }
  }, []);

  return {
    ready,
    language,
    setLanguage,
    templates,
    templateStatus,
    mine,
    skills,
    presets,
    presetStatus,
    refreshPresets,
    save,
    remove,
  };
}
