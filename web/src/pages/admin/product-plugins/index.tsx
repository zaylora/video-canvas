import { useCallback, useEffect, useRef, useState } from "react";
import { Puzzle, Upload } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { toast } from "sonner";

import {
  installPlugin,
  listPluginInstallations,
  operatePlugin,
  preflightPlugin,
} from "@/api/product-plugins";
import type { PluginInstallation, PluginPreflight } from "@/api/product-plugins/type";
import { DataPage } from "@/components/admin-ui/data-panel";
import {
  PageHeader,
  PageHeaderActions,
  PageHeaderHeading,
  PageHeaderTitle,
} from "@/components/admin-ui/page-header";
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

export default function ProductPluginsPage() {
  const { t } = useTranslation("admin");
  const canManage = useAdminStore((state) => canManageInfra(state.role));
  const fileInput = useRef<HTMLInputElement>(null);
  const [rows, setRows] = useState<PluginInstallation[] | null>(null);
  const [listError, setListError] = useState(false);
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

  const pick = async (file: File) => {
    setBusy(true);
    try {
      setDraft(await preflightPlugin(file));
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
      <PageHeader>
        <PageHeaderHeading>
          <PageHeaderTitle>{t("nav.productPlugins")}</PageHeaderTitle>
        </PageHeaderHeading>
        <PageHeaderActions>
          <Button variant="outline" render={<Link to="/canvases" />}>
            {t("productPlugins.openCanvas")}
          </Button>
          <Button disabled={busy} onClick={() => fileInput.current?.click()}>
            <Upload />
            {t(busy ? "productPlugins.working" : "productPlugins.upload")}
          </Button>
        </PageHeaderActions>
      </PageHeader>
      <input
        ref={fileInput}
        type="file"
        accept=".zip,application/zip"
        hidden
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) void pick(file);
        }}
      />

      {listError ? (
        <Button variant="outline" onClick={() => void refresh()}>
          {t("productPlugins.retry")}
        </Button>
      ) : rows === null ? (
        <p role="status">{t("productPlugins.loading")}</p>
      ) : rows.length === 0 ? (
        <div className="text-muted-foreground grid justify-items-center gap-3 py-16">
          <Puzzle className="size-6" />
          <p>{t("productPlugins.empty")}</p>
        </div>
      ) : (
        <ul className="border-border divide-border divide-y rounded-xl border">
          {rows.map((row) => {
            const active = row.versions.find((item) => item.version === row.active);
            return (
              <li
                key={row.pluginId}
                className="flex flex-wrap items-center justify-between gap-3 p-4"
              >
                <div className="min-w-0">
                  <div className="font-medium break-words">
                    {active?.manifest.title ?? row.pluginId}
                  </div>
                  <div className="text-muted-foreground text-sm break-all tabular-nums">
                    {row.pluginId} · {row.active} ·{" "}
                    {t(row.enabled ? "productPlugins.enabled" : "productPlugins.disabled")}
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  {row.versions.length > 1 && (
                    <select
                      aria-label={t("productPlugins.rollback")}
                      disabled={busy}
                      value=""
                      className="bg-background border-border h-9 rounded-lg border px-2 text-sm"
                      onChange={(event) => {
                        const version = event.target.value;
                        if (version) void operate(row, "rollback", version).catch(() => undefined);
                      }}
                    >
                      <option value="">{t("productPlugins.rollback")}</option>
                      {row.versions
                        .filter((item) => item.version !== row.active)
                        .map((item) => (
                          <option key={item.version} value={item.version}>
                            {item.version}
                          </option>
                        ))}
                    </select>
                  )}
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() =>
                      void operate(row, row.enabled ? "disable" : "enable").catch(() => undefined)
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
          <DialogSession open={open}>{draft && <Review draft={draft} />}</DialogSession>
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

const permissionLabels = {
  "canvas.selection.read": "productPlugins.permission.selection_read",
  "canvas.video.read": "productPlugins.permission.video_read",
  "canvas.video.metadata": "productPlugins.permission.video_metadata",
  "canvas.video.frame": "productPlugins.permission.video_frame",
  "canvas.video.thumbnails": "productPlugins.permission.video_thumbnails",
  "canvas.video.trim": "productPlugins.permission.video_trim",

  "canvas.image.read": "productPlugins.permission.image_read",
  "canvas.asset.create": "productPlugins.permission.asset_create",
  "canvas.node.create": "productPlugins.permission.node_create",
  "canvas.node.replace": "productPlugins.permission.node_replace",
  "canvas.node.update": "productPlugins.permission.node_update",
  "canvas.history.commit": "productPlugins.permission.history_commit",
} as const;

function Review({ draft }: { draft: PluginPreflight }) {
  const { t } = useTranslation("admin");
  const { manifest, digest } = draft.package;
  const action = manifest.contributions[0];
  return (
    <div className="min-h-0 flex-1 space-y-3 overflow-y-auto text-sm">
      <p className="font-medium">
        {manifest.title} · <span className="tabular-nums">{manifest.version}</span>
      </p>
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
            {permissionLabels[permission as keyof typeof permissionLabels]
              ? t(permissionLabels[permission as keyof typeof permissionLabels])
              : permission}{" "}
            {draft.addedPermissions?.includes(permission) ? t("productPlugins.added") : ""}
          </li>
        ))}
      </ul>
    </div>
  );
}
