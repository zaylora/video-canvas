import { describe, expect, test } from "bun:test";

import type { PublishResult } from "@/api/marketing/type";
import {
  CAPTION_MAX,
  canPublishTo,
  defaultCaption,
  publishNotice,
} from "@/utils/marketing/publish";

const result = (patch: Partial<PublishResult> = {}): PublishResult => ({
  requestId: "vc-1",
  platform: "tiktok",
  status: "pending",
  message: "",
  postUrl: "",
  ...patch,
});

describe("utils/marketing/publish", () => {
  test("发布入口：平台可发布且是管理员才显示", () => {
    expect(canPublishTo(["tiktok", "reels"], "tiktok", "admin")).toBe(true);
    expect(canPublishTo(["tiktok", "reels"], "reels", "super_admin")).toBe(true);
    expect(canPublishTo(["tiktok", "reels"], "tiktok", "user")).toBe(false);
    expect(canPublishTo(["tiktok", "reels"], "tiktok", null)).toBe(false);
    expect(canPublishTo(["tiktok", "reels"], "douyin", "admin")).toBe(false);
    expect(canPublishTo([], "tiktok", "admin")).toBe(false);
  });

  test("默认文案：钩子优先，没有用标题，超长截断", () => {
    expect(defaultCaption({ hook: " Dry hands? ", title: "跟拍" })).toBe("Dry hands?");
    expect(defaultCaption({ hook: "  ", title: "Morning mist" })).toBe("Morning mist");
    expect(defaultCaption({ hook: "a".repeat(CAPTION_MAX + 5), title: "" })).toHaveLength(
      CAPTION_MAX,
    );
  });

  test("提示：成功、失败带原因、未知提醒不要重复发布、仍在发布", () => {
    expect(publishNotice(result({ status: "completed" }), "TikTok")).toEqual({
      tone: "success",
      text: "已发布到 TikTok",
    });
    expect(publishNotice(result({ status: "failed", message: "no account" }), "TikTok").text).toBe(
      "发布到 TikTok 失败：no account",
    );
    const unknown = publishNotice(result({ status: "unknown" }), "TikTok");
    expect(unknown.tone).toBe("warning");
    expect(unknown.text).toContain("不要重复发布");
    expect(publishNotice(result(), "Instagram Reels").tone).toBe("info");
  });
});
