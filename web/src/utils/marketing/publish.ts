import type { MarketingPlatform, PublishResult, Script } from "@/api/marketing/type";
import { canEnterAdmin } from "@/utils/admin/role";

/** 文案上限：TikTok 与 Instagram 的 caption 都是 2200 字 */
export const CAPTION_MAX = 2200;

/**
 * 脚本上要不要出现「发布」入口：平台在后端给的可发布列表里（配置了 Upload-Post 才有），且当前用户是管理员。
 * 站点共用一个 Upload-Post 账号，后端只对管理员开放；这里只决定入口显不显示。
 */
export const canPublishTo = (
  publishPlatforms: MarketingPlatform[],
  platform: MarketingPlatform,
  role: string | null | undefined,
): boolean => canEnterAdmin(role) && publishPlatforms.includes(platform);

/** 发布文案的默认值：脚本的钩子，没有就用标题 */
export const defaultCaption = (script: Pick<Script, "hook" | "title">): string =>
  (script.hook.trim() || script.title.trim()).slice(0, CAPTION_MAX);

/** 发布结果给用户的提示 */
export interface PublishNotice {
  tone: "success" | "error" | "warning" | "info";
  text: string;
}

/**
 * 把发布状态翻成提示。结果未知（对方出错、断网）时不能说失败：可能已经发出，提示不要重复发布。
 * @param result 发布状态
 * @param platformName 平台展示名
 */
export function publishNotice(result: PublishResult, platformName: string): PublishNotice {
  switch (result.status) {
    case "completed":
      return { tone: "success", text: `已发布到 ${platformName}` };
    case "failed":
      return {
        tone: "error",
        text: result.message
          ? `发布到 ${platformName} 失败：${result.message}`
          : `发布到 ${platformName} 失败`,
      };
    case "unknown":
      return {
        tone: "warning",
        text: "发布结果未知：可能已经发出，请不要重复发布，稍后在 Upload-Post 查看",
      };
    default:
      return { tone: "info", text: `仍在发布到 ${platformName}，稍后在 Upload-Post 查看结果` };
  }
}
