import { ExternalLink } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { PluginAuthorInfo } from "@/api/product-plugins/type";
import { cn } from "@/lib/utils";

/** 与插件包协议一致，直接校验原始地址，避免浏览器为异常输入补全主机或协议。 */
function isHomepage(url: unknown): url is string {
  if (
    typeof url !== "string" ||
    url.length > 2048 ||
    /[^\x21-\x7e]|[\\<>"]|%(?![\da-fA-F]{2})/u.test(url)
  )
    return false;
  const match = /^https:\/\/([^/:?#]+)(?::(\d{1,5}))?(?:[/?#].*)?$/u.exec(url);
  if (!match) return false;
  const [, host, port] = match;
  if (port && (Number(port) < 1 || Number(port) > 65535)) return false;
  if (
    host.length > 253 ||
    !host
      .split(".")
      .every((label) => /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/u.test(label))
  )
    return false;
  /** 由浏览器再确认数字结尾的域名和国际化域名编码可解析。 */
  try {
    return Boolean(new URL(url).hostname);
  } catch {
    return false;
  }
}

/** 旧包、畸形响应与额外的认证字段均不得生成主页链接或错误归属。 */
export function readPluginAuthor(value: unknown): PluginAuthorInfo | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value) || !Object.hasOwn(value, "name"))
    return;
  if (Object.keys(value).some((key) => key !== "name" && key !== "url")) return;
  const { name, url } = value as Record<string, unknown>;
  if (
    typeof name !== "string" ||
    !name ||
    name.length > 128 ||
    name !== name.trim() ||
    /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(name) ||
    [...name].length > 64
  )
    return;
  if (!Object.hasOwn(value, "url")) return { name };
  if (isHomepage(url)) return { name, url };
}

/** 署名只来自当前安装包清单，和商城的发布方信息分开。 */
type PluginAuthorProps = {
  /** 该版本的自报作者。 */
  author?: PluginAuthorInfo;
  /** 外层布局和文字样式。 */
  className?: string;
  /** 可用于可点击的卡片内，避免嵌套链接。 */
  compact?: boolean;
};

export function PluginAuthor({ author, className, compact }: PluginAuthorProps) {
  const { t } = useTranslation("admin");
  const credit = readPluginAuthor(author);
  return (
    <span
      data-slot="plugin-author"
      className={cn(
        "text-muted-foreground inline-flex min-w-0 max-w-full items-baseline gap-1 text-xs",
        className,
      )}
    >
      <span className="max-w-full shrink-0">
        {t(credit ? "productPlugins.selfReportedAuthor" : "productPlugins.author")}
      </span>
      {credit?.url && !compact ? (
        <a
          href={credit.url}
          target="_blank"
          rel="noopener noreferrer"
          referrerPolicy="no-referrer"
          className="hover:text-foreground focus-visible:ring-ring min-w-0 rounded-sm underline underline-offset-2 focus-visible:ring-2 active:opacity-70"
        >
          <bdi className="wrap-anywhere">{credit.name}</bdi>
          <ExternalLink aria-hidden="true" className="ml-1 inline size-3 align-text-bottom" />
          <span className="sr-only"> {t("productPlugins.authorHomepage")}</span>
        </a>
      ) : (
        <bdi className="min-w-0 wrap-anywhere">
          {credit?.name ?? t("productPlugins.uncredited")}
        </bdi>
      )}
    </span>
  );
}
