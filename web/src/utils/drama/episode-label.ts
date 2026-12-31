import i18n from "i18next";

/** 成片语言的两种取值，与后端 drama.NormalizeLanguage 对齐 */
export type ScriptLanguage = "zh" | "en";

/**
 * 集标题的显示文本。
 *
 * 中文项目按界面语言显示集号，保留剧本原题。英文项目的集标题本身就写成 `Episode 3: The Door`（分集规划的产物），
 * 再拼一遍「第 3 集」就变成「第 3 集 · Episode 3: …」——编号重复、还夹着中文，所以英文下直接用标题；
 * 标题没带集号（手写的集）才补一个 `Episode 3 ·`。
 * @param no 集号
 * @param title 集标题
 * @param language 成片语言
 */
export function episodeLabel(no: number, title: string, language: ScriptLanguage): string {
  const text = title.trim();
  if (language !== "en") return i18n.t("home:dramaWorkspace.episodeTitle", { no, title: text });
  if (/^episode\s+\d+/i.test(text)) return text;
  return text ? `Episode ${no} · ${text}` : `Episode ${no}`;
}

/** 英文项目里的「场次人物」行前缀；中文项目仍然是「出场人物：」 */
export const castLabel = (language: ScriptLanguage): string =>
  language === "en" ? "Cast" : "出场人物";
