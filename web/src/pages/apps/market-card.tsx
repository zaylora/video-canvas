import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Check,
  Film,
  History,
  Image as ImageIcon,
  KeyRound,
  Plus,
  Share2,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import {
  appVersions,
  selectApp,
  type AppListing,
  type AppRelease,
} from "@/api/product-plugins/apps";
import { ChromeButton } from "@/components/canvas/chrome/chrome";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { PluginAuthor } from "@/product-plugins/author";
import { copyToClipboard } from "@/utils/admin/clipboard";
import { AppDialog } from "./install-dialog";
import {
  marketCard,
  marketHeader,
  marketTitle,
  marketStatus,
  panelMotion,
  panelTiming,
} from "./market-ui";

/** 分享仅传应用标识，接收方按自己的登录状态和权限使用。 */
export function appLink(id: string, origin: string) {
  const url = new URL("/apps", origin);
  url.searchParams.set("app", id);
  return url.href;
}

/** 按需读取获批版本，只展示版本与摘要。 */
function VersionHistory({ item }: { item: AppListing }) {
  const { t } = useTranslation("home");
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<AppRelease[] | null>(null);
  const [error, setError] = useState(false);
  async function load() {
    setError(false);
    setRows(null);
    try {
      setRows((await appVersions(item)) ?? []);
    } catch {
      setError(true);
    }
  }
  return (
    <>
      <ChromeButton
        aria-label={t("apps.versions") + " v" + item.manifest.version}
        className="h-7 gap-1 px-1 text-xs tabular-nums [&_svg]:size-3.5"
        onClick={() => {
          setOpen(true);
          void load();
        }}
      >
        <History />v{item.manifest.version}
      </ChromeButton>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          variant="chrome"
          style={panelMotion(true)}
          className={panelTiming + " flex max-h-[min(88svh,640px)] flex-col sm:max-w-lg"}
        >
          <DialogHeader className="pr-6 break-all">
            <DialogTitle>{t("apps.versions")}</DialogTitle>
            <DialogDescription>
              {item.manifest.title} · {item.manifest.pluginId}
            </DialogDescription>
          </DialogHeader>
          {error ? (
            <ChromeButton onClick={() => void load()}>{t("apps.retry")}</ChromeButton>
          ) : !rows ? (
            <p role="status">{t("apps.loading")}</p>
          ) : (
            <ol className="min-h-0 flex-1 divide-y overflow-y-auto tabular-nums">
              {rows.map((row) => (
                <li className="grid gap-1 py-3" key={row.digest}>
                  <strong className="break-all">
                    v{row.version} {row.active && t("apps.listed")}
                  </strong>
                  <code className="text-xs break-all text-muted-foreground">
                    SHA-256 {row.digest}
                  </code>
                </li>
              ))}
            </ol>
          )}
          <ChromeButton className="self-end" onClick={() => setOpen(false)}>
            {t("apps.close")}
          </ChromeButton>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** 实例工具只读。个人应用必须确认当前摘要，冲突时重新取目录。 */
export function MarketCard({
  item,
  catalog,
  refresh,
  publishChange,
}: {
  item: AppListing;
  catalog: boolean;
  refresh: () => Promise<void>;
  publishChange: () => void;
}) {
  const { t } = useTranslation("home");
  const { manifest: m } = item;
  const personal = catalog && item.personal === true;
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<"view" | "install" | "remove" | null>(null);
  const Icon = m.sdkVersion === 2 ? Film : ImageIcon;
  async function share() {
    const ok = await copyToClipboard(appLink(m.pluginId, window.location.origin));
    if (ok) toast.success(t("apps.copied"));
    else toast.error(t("apps.copyFailed"));
  }
  async function confirm() {
    if (busy || !personal || !mode || mode === "view") return;
    setBusy(true);
    try {
      await selectApp(item, mode === "install");
      publishChange();
    } catch {
      /** 请求层提示原因，再读取服务端状态，禁止自动提交新版本。 */
    } finally {
      setMode(null);
      await refresh();
      setBusy(false);
    }
  }
  return (
    <article className={marketCard} aria-label={m.title}>
      <header className={marketHeader}>
        <span className="inline-flex size-11 shrink-0 items-center justify-center rounded-xl bg-chrome-hover ring-1 ring-chrome-border">
          <Icon className="size-6" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className={marketTitle} title={m.title}>
            {m.title}
          </h2>
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            {t(m.sdkVersion === 2 ? "apps.video" : "apps.image")}
            {catalog ? (
              <VersionHistory item={item} />
            ) : (
              <span className="tabular-nums">v{m.version}</span>
            )}
            <PluginAuthor author={m.author} compact className="[&_bdi]:truncate" />
          </div>
        </div>
        {(!personal || item.added) && (
          <span className={marketStatus}>
            <Check />
            {t(personal ? "apps.installed" : "apps.enabled")}
          </span>
        )}
      </header>
      <p className="flex-1 text-sm break-words text-muted-foreground">
        {m.contributions.map((c) => c.label).join(" · ")}
      </p>
      <footer className="flex flex-wrap items-center gap-2">
        <ChromeButton
          aria-label={t("apps.share")}
          title={t("apps.share")}
          onClick={() => void share()}
        >
          <Share2 />
        </ChromeButton>
        <ChromeButton
          className="gap-1.5 px-3 text-[13px]"
          onClick={() => setMode("view")}
          disabled={busy}
        >
          <KeyRound />
          {t("apps.view")}
        </ChromeButton>
        {personal && (
          <ChromeButton
            variant={item.added ? "ghost" : "primary"}
            className="ml-auto h-9 w-auto gap-1.5 px-4 text-sm [&_svg]:size-4"
            disabled={busy}
            onClick={() => setMode(item.added ? "remove" : "install")}
          >
            {item.added ? <Trash2 /> : <Plus />}
            {t(item.added ? "apps.remove" : "apps.install")}
          </ChromeButton>
        )}
      </footer>
      <Dialog
        open={!!mode}
        onOpenChange={(open) => {
          if (!open && !busy) setMode(null);
        }}
      >
        <AppDialog
          item={item}
          operation={mode ?? "view"}
          icon={Icon}
          busy={busy}
          cancel={() => setMode(null)}
          confirm={confirm}
        />
      </Dialog>
    </article>
  );
}
