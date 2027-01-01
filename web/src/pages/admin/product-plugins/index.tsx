import { useCallback, useEffect, useState } from "react";
import { MarketConnection } from "@/components/admin-ui/market-connection";
import { prepareListing, type Listing } from "@/api/product-plugins/market";
import { PluginMarket } from "./market";
import { Puzzle } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { installPlugin, listPluginInstallations, operatePlugin } from "@/api/product-plugins";
import type { PluginInstallation, PluginPreflight } from "@/api/product-plugins/type";
import { DataPage, DataPanel, DataPanelBody } from "@/components/admin-ui/data-panel";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/admin-ui/dialog";
import { DialogSession } from "@/components/dialog-session";
import { useAdminStore } from "@/store/admin";
import { canManageInfra } from "@/utils/admin/role";
import { trialPlugin } from "@/product-plugins/runtime";
import { publishPluginChange } from "@/product-plugins/catalog";
import { ApiError } from "@/utils/requests/request";
import { permissionKey } from "@/product-plugins/market";
import { PluginAuthor, readPluginAuthor } from "@/product-plugins/author";

/** 商城暂不开放，恢复入口时改回 true。 */
const showPluginMarket = false;

export default function ProductPluginsPage() {
  const { t } = useTranslation("admin");
  const canManage = useAdminStore((state) => canManageInfra(state.role));
  const [rows, setRows] = useState<PluginInstallation[] | null>(null);
  const [listError, setListError] = useState(false);
  const [market, setMarket] = useState(showPluginMarket);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<PluginPreflight | null>(null);
  const [open, setOpen] = useState(false);
  const [remove, setRemove] = useState<PluginInstallation | null>(null);
  const [removeOpen, setRemoveOpen] = useState(false);

  const refresh = useCallback(async () => {
    try {
      setRows(await listPluginInstallations());
      setListError(false);
    } catch {
      setListError(true);
    }
  }, []);
  useEffect(() => {
    if (canManage) void refresh();
  }, [canManage, refresh]);

  const pick = async (file: Listing) => {
    setBusy(true);
    try {
      setDraft(await prepareListing(file));
      setOpen(true);
    } catch {
      setDraft(null);
    } finally {
      setBusy(false);
    }
  };

  const install = async () => {
    if (!draft) return;
    setBusy(true);
    try {
      await trialPlugin(draft.package);
      await installPlugin(draft);
      setMarket(false);
      setOpen(false);
      publishPluginChange();
      toast.success(t("productPlugins.installed"));
      await refresh();
    } catch (error) {
      if (!(error instanceof ApiError)) toast.error(t("productPlugins.trialFailed"));
      if (error instanceof ApiError && error.status === 409) {
        setOpen(false);
        await refresh();
      }
    } finally {
      setBusy(false);
    }
  };

  const operate = async (...args: Parameters<typeof operatePlugin>) => {
    setBusy(true);
    try {
      await operatePlugin(...args);
      setRemoveOpen(false);
      publishPluginChange();
    } finally {
      await refresh();
      setBusy(false);
    }
  };

  if (!canManage) return <DataPage>{t("productPlugins.superOnly")}</DataPage>;
  return (
    <DataPage>
      <DataPanel className="min-h-0 flex-1">
        <div className="flex flex-wrap items-center gap-2 p-3">
          {showPluginMarket ? (
            <div className="bg-muted flex rounded-xl p-1">
              <Button
                size="sm"
                variant={market ? "secondary" : "ghost"}
                aria-pressed={market}
                onClick={() => setMarket(true)}
                className="rounded-lg"
              >
                {t("market.title")}
              </Button>
              <Button
                size="sm"
                variant={!market ? "secondary" : "ghost"}
                aria-pressed={!market}
                onClick={() => setMarket(false)}
                className="rounded-lg"
              >
                {t("market.installed")}
              </Button>
            </div>
          ) : (
            <h1 className="px-2 text-sm font-medium">{t("market.installed")}</h1>
          )}
          <div className="ml-auto">
            <MarketConnection />
          </div>
        </div>
        <DataPanelBody className="border-t-0 p-4">
          {listError ? (
            <Button variant="outline" onClick={() => void refresh()}>
              {t("productPlugins.retry")}
            </Button>
          ) : rows === null ? (
            <p role="status">{t("productPlugins.loading")}</p>
          ) : market ? (
            <PluginMarket rows={rows} busy={busy} pick={(item) => void pick(item)} />
          ) : rows.length === 0 ? (
            <div className="text-muted-foreground grid justify-items-center gap-3 py-16">
              <Puzzle className="size-6" />
              <p>{t("productPlugins.empty")}</p>
            </div>
          ) : (
            <ul className="border-chrome-border divide-border divide-y overflow-hidden rounded-2xl border bg-card/60">
              {rows.map((row) => {
                const active = row.versions.find((item) => item.version === row.active);
                return (
                  <li
                    key={row.pluginId}
                    className="flex flex-wrap items-center justify-between gap-4 p-5 transition-colors hover:bg-muted/40"
                  >
                    <div className="min-w-0">
                      <div className="font-medium break-words">
                        {active?.manifest.title ?? row.pluginId}
                      </div>
                      <div className="text-muted-foreground text-sm break-all tabular-nums">
                        {row.pluginId} · {row.active} ·{" "}
                        {t(row.enabled ? "productPlugins.enabled" : "productPlugins.disabled")}
                      </div>
                      <PluginAuthor author={active?.manifest.author} className="mt-1" />
                    </div>
                    <div className="flex min-w-0 max-w-full flex-wrap gap-2">
                      {row.versions.length > 1 && (
                        <select
                          aria-label={t("productPlugins.rollback")}
                          disabled={busy}
                          value=""
                          className="bg-background border-border h-9 min-w-0 max-w-full rounded-lg border px-2 text-sm sm:max-w-64"
                          onChange={(event) => {
                            const version = event.target.value;
                            if (version)
                              void operate(row, "rollback", version).catch(() => undefined);
                          }}
                        >
                          <option value="">{t("productPlugins.rollback")}</option>
                          {row.versions
                            .filter((item) => item.version !== row.active)
                            .map((item) => {
                              const credit = readPluginAuthor(item.manifest.author);
                              const byline = credit
                                ? [t("productPlugins.selfReportedAuthor"), credit.name].join(" ")
                                : t("productPlugins.uncredited");
                              return (
                                <option key={item.version} value={item.version}>
                                  {item.version} · {byline}
                                </option>
                              );
                            })}
                        </select>
                      )}
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={busy}
                        onClick={() =>
                          void operate(row, row.enabled ? "disable" : "enable").catch(
                            () => undefined,
                          )
                        }
                      >
                        {t(row.enabled ? "productPlugins.disable" : "productPlugins.enable")}
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={busy}
                        onClick={() => {
                          setRemove(row);
                          setRemoveOpen(true);
                        }}
                      >
                        {t("productPlugins.uninstall")}
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </DataPanelBody>
      </DataPanel>

      <Dialog
        open={open}
        onOpenChange={(value) => {
          if (!busy) setOpen(value);
        }}
      >
        <DialogContent className="flex max-h-[min(88svh,560px)] flex-col">
          <DialogHeader>
            <DialogTitle>{t("productPlugins.review")}</DialogTitle>
          </DialogHeader>
          <DialogSession open={open}>
            {draft && <PluginInstallReview draft={draft} />}
          </DialogSession>
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => setOpen(false)}>
              {t("productPlugins.cancel")}
            </Button>
            <Button disabled={busy} onClick={() => void install()}>
              {t(busy ? "productPlugins.working" : "productPlugins.install")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={removeOpen}
        onOpenChange={(value) => {
          if (!busy) setRemoveOpen(value);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("productPlugins.confirmRemove", { id: remove?.pluginId })}</DialogTitle>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => setRemoveOpen(false)}>
              {t("productPlugins.cancel")}
            </Button>
            <Button
              variant="destructive"
              disabled={busy}
              onClick={() => remove && void operate(remove, "uninstall").catch(() => undefined)}
            >
              {t("productPlugins.uninstall")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </DataPage>
  );
}

export function PluginInstallReview({ draft }: { draft: PluginPreflight }) {
  const { t } = useTranslation("admin");
  const { manifest, digest } = draft.package;
  const action = manifest.contributions[0];
  return (
    <div className="min-h-0 flex-1 space-y-3 overflow-y-auto text-sm">
      <p className="font-medium">
        {manifest.title} · <span className="tabular-nums">{manifest.version}</span>
      </p>
      <PluginAuthor author={manifest.author} className="text-sm" />
      <p className="text-muted-foreground break-all">
        {manifest.pluginId} · {t("productPlugins.unverified")}
      </p>
      <p>
        {t("productPlugins.hostRange")} <code>{manifest.hostRange}</code>
      </p>
      <p>
        {t(manifest.sdkVersion === 2 ? "productPlugins.videoAction" : "productPlugins.imageAction")}{" "}
        {action?.label}
      </p>
      <p className="text-muted-foreground break-all">
        <code>SHA-256 {digest}</code>
      </p>
      <p className="font-medium">{t("productPlugins.permissions")}</p>
      <ul className="space-y-1">
        {manifest.permissions.map((permission) => (
          <li key={permission}>
            {permissionKey(permission) ? t(permissionKey(permission)!) : permission}{" "}
            {draft.addedPermissions?.includes(permission) ? t("productPlugins.added") : ""}
          </li>
        ))}
      </ul>
    </div>
  );
}
