import { useRef } from "react";
import { useTranslation } from "react-i18next";
import {
  ChevronRight,
  Eye,
  Film,
  KeyRound,
  Layers,
  LoaderCircle,
  ShieldAlert,
  type LucideIcon,
} from "lucide-react";
import type { AppListing } from "@/api/product-plugins/apps";
import { ChromeButton } from "@/components/canvas/chrome/chrome";
import {
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { PluginAuthor } from "@/product-plugins/author";
import { permissionKey } from "@/product-plugins/market";
import { panelMotion, panelTiming } from "./market-ui";

const groups = [
  { key: "read", icon: Eye },
  { key: "process", icon: Film },
  { key: "write", icon: Layers },
  { key: "other", icon: KeyRound },
] as const;

/** 仅按用途调整展示顺序。未识别的权限仍逐项展示，确认时沿用完整的预检清单。 */
function permissionGroup(permission: string) {
  switch (permission) {
    case "canvas.selection.read":
    case "canvas.image.read":
    case "canvas.video.read":
    case "canvas.video.metadata":
      return "read";
    case "canvas.video.thumbnails":
    case "canvas.video.frame":
    case "canvas.video.trim":
      return "process";
    case "canvas.asset.create":
    case "canvas.node.create":
    case "canvas.node.replace":
    case "canvas.node.update":
    case "canvas.history.commit":
      return "write";
    default:
      return "other";
  }
}

/** 个人安装、移除、只读查看共用一份授权清单。 */
export function AppDialog({
  item,
  operation,
  busy,
  icon: Icon,
  cancel,
  confirm,
}: {
  item: AppListing;
  operation: "install" | "remove" | "view";
  busy: boolean;
  icon: LucideIcon;
  cancel: () => void;
  confirm: () => Promise<void>;
}) {
  const { t } = useTranslation("home");
  const { t: label } = useTranslation("admin");
  const title = useRef<HTMLHeadingElement>(null);
  const { manifest, digest } = item;
  return (
    <DialogContent
      variant="chrome"
      initialFocus={title}
      style={panelMotion(true)}
      className={panelTiming + " flex max-h-[90svh] flex-col gap-0 overflow-hidden p-0 sm:max-w-lg"}
    >
      <DialogHeader className="shrink-0 px-5 pt-5 pb-3 sm:px-6 sm:pt-6">
        <div className="flex items-center gap-3 pr-6">
          <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-chrome-hover ring-1 ring-chrome-border">
            <Icon className="size-6" aria-hidden />
          </span>
          <div className="min-w-0 space-y-1">
            <DialogTitle
              ref={title}
              tabIndex={-1}
              className="outline-none flex flex-wrap items-center gap-x-2 gap-y-1 text-lg leading-6 font-semibold"
            >
              <span className="[overflow-wrap:anywhere]">{manifest.title}</span>
              <span className="text-xs font-normal text-muted-foreground tabular-nums">
                v{manifest.version}
              </span>
            </DialogTitle>
            <PluginAuthor author={manifest.author} className="flex" />
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <ShieldAlert className="size-3.5 shrink-0 text-status-warning" aria-hidden />
              {label("productPlugins.unverified")}
            </div>
          </div>
        </div>
      </DialogHeader>
      <div className="min-h-0 overflow-y-auto overscroll-contain px-5 pb-5 sm:px-6 sm:pb-6">
        <DialogDescription className="leading-6">
          {t(
            operation === "remove"
              ? "apps.removeScope"
              : item.personal
                ? "apps.installScope"
                : "apps.instanceScope",
          )}
        </DialogDescription>
        <section className="mt-5 space-y-3">
          <h3 className="flex items-center gap-2 text-sm font-semibold">
            {label("productPlugins.permissions")}
            <span className="text-xs font-normal text-muted-foreground tabular-nums">
              {manifest.permissions.length}
            </span>
          </h3>
          <div className="divide-y divide-chrome-border rounded-xl bg-chrome-hover px-4">
            {groups.map(({ key, icon: GroupIcon }) => {
              const rows = manifest.permissions.filter(
                (permission) => permissionGroup(permission) === key,
              );
              if (!rows.length) return null;
              return (
                <div key={key} className="grid gap-2 py-3 sm:grid-cols-[8rem_minmax(0,1fr)]">
                  <h4 className="flex items-start gap-2 text-[13px] leading-5 font-medium text-muted-foreground">
                    <GroupIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
                    {t(`apps.bundled.${key}`)}
                  </h4>
                  <ul className="space-y-1.5 pl-6 text-sm leading-5 sm:pl-0">
                    {rows.map((permission) => {
                      const name = permissionKey(permission);
                      return (
                        <li key={permission} className="flex items-center gap-2">
                          <span className="[overflow-wrap:anywhere]">
                            {name ? label(name) : permission}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              );
            })}
          </div>
        </section>
        <details className="group mt-4 text-xs text-muted-foreground">
          <summary className="flex w-fit cursor-pointer list-none items-center gap-1 rounded-md py-1 hover:text-foreground focus-visible:ring-2 focus-visible:ring-node-ring/60 focus-visible:outline-none [&::-webkit-details-marker]:hidden">
            <ChevronRight className="size-4 group-open:rotate-90" aria-hidden />
            {t("apps.bundled.details")}
          </summary>
          <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2 rounded-lg border border-chrome-border p-3 leading-5">
            <dt>{t("apps.bundled.pluginId")}</dt>
            <dd className="font-mono break-all select-all">{manifest.pluginId}</dd>
            <dt>SHA-256</dt>
            <dd className="font-mono break-all select-all">{digest}</dd>
          </dl>
        </details>
      </div>
      <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-chrome-border px-5 py-4 sm:px-6">
        <ChromeButton className="h-9 w-auto px-4 text-sm" disabled={busy} onClick={cancel}>
          {operation === "view" ? t("apps.close") : label("productPlugins.cancel")}
        </ChromeButton>
        {operation !== "view" && (
          <ChromeButton
            variant="primary"
            className="h-9 w-auto px-4 text-sm font-medium [&_svg]:size-4"
            aria-busy={busy}
            disabled={busy}
            onClick={confirm}
          >
            {busy && (
              <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden />
            )}
            {t(operation === "install" ? "apps.confirmInstall" : "apps.confirmRemove")}
          </ChromeButton>
        )}
      </footer>
    </DialogContent>
  );
}
