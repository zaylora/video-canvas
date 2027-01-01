import { permissionKey } from "@/product-plugins/market";
import { trialPlugin } from "@/product-plugins/runtime";
import { useAdminStore } from "@/store/admin";
import { canManageInfra } from "@/utils/admin/role";
import { useAliveRef } from "../../use-admin";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Upload } from "lucide-react";
import { toast } from "sonner";
import { preflightPlugin, installPlugin } from "@/api/product-plugins";
import type { PluginManifest, PluginPreflight } from "@/api/product-plugins/type";
import { PluginAuthor } from "@/product-plugins/author";
import { publishPluginChange } from "@/product-plugins/catalog";
import { Tag } from "@/components/admin-ui/tag";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/admin-ui/dialog";

/** 独立于供应商协议包，预检成功并展示权限后才允许安装。 */
export function CanvasPluginUpload({
  open,
  onClose,
  onInstalled,
}: {
  open: boolean;
  onClose: () => void;
  onInstalled: () => void;
}) {
  const { t } = useTranslation("admin");
  const alive = useAliveRef();

  const [personal, setPersonal] = useState(false);
  const [busy, setBusy] = useState(false);

  const [draft, setDraft] = useState<PluginPreflight>();
  const [invalid, setInvalid] = useState(false);
  const manifest = draft?.package.manifest;
  async function run(task: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setInvalid(false);
    try {
      await task();
    } catch {
      setDraft(undefined);
      setInvalid(true);
    } finally {
      setBusy(false);
    }
  }
  const install = (preview: PluginPreflight) =>
    run(async () => {
      try {
        await trialPlugin(preview.package);
      } catch {
        toast.error(t("productPlugins.trialFailed"));
        setDraft(undefined);
        return;
      }
      if (!alive.current || !canManageInfra(useAdminStore.getState().role)) return;
      await installPlugin(preview, personal);
      setDraft(undefined);
      publishPluginChange();
      toast.success(t("productPlugins.installed"));
      onInstalled();
      onClose();
    });
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (busy) return;
        if (!next) {
          setDraft(undefined);
          setInvalid(false);
          onClose();
        }
      }}
    >
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("productPlugins.review")}</DialogTitle>
          <DialogDescription>{t("pluginCenter.preview")}</DialogDescription>
        </DialogHeader>
        <label className="flex cursor-pointer items-center justify-center gap-2 rounded-md border border-dashed p-4 text-sm focus-within:ring-2">
          <Upload className="size-4" />
          {t(busy ? "productPlugins.working" : "productPlugins.upload")}
          <input
            className="sr-only"
            type="file"
            accept=".zip"
            disabled={busy}
            onChange={(e) => {
              const file = e.currentTarget.files?.[0];
              e.currentTarget.value = "";
              if (!file) return;
              setPersonal(false);
              setDraft(undefined);
              void run(async () => {
                if (!/\.zip$/i.test(file.name) || !file.size || file.size > 10 * 1024 * 1024)
                  throw new Error("Invalid ZIP");
                setDraft(await preflightPlugin(file));
              });
            }}
          />
        </label>
        {invalid && (
          <p role="alert" className="text-sm text-destructive">
            {t("pluginCenter.invalid")}
          </p>
        )}
        {manifest && draft ? (
          <ManifestDetails
            manifest={manifest}
            digest={draft.package.digest}
            added={draft.addedPermissions}
          />
        ) : null}
        {draft?.supportsPersonal === true && (
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={personal} onCheckedChange={setPersonal} disabled={busy} />
            {t("pluginCenter.personal")}
          </label>
        )}
        {draft && (
          <DialogFooter>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                setDraft(undefined);
                setInvalid(false);
                onClose();
              }}
            >
              {t("productPlugins.cancel")}
            </Button>
            <Button disabled={busy} onClick={() => void install(draft)}>
              {t("productPlugins.install")}
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** 预检与详情使用同一份清单，便于安装前后核对动作、权限和摘要。 */
export function ManifestDetails({
  manifest,
  digest,
  added = [],
}: {
  added?: string[];
  manifest: PluginManifest;
  digest: string;
}) {
  const { t } = useTranslation("admin");
  const grants = new Set(manifest.permissions);
  return (
    <div className="grid min-w-0 gap-3 break-words rounded-lg border p-4 text-sm">
      <div>
        <strong>
          {manifest.title} · v{manifest.version}
        </strong>
        <p className="text-muted-foreground break-all font-mono text-xs">{manifest.pluginId}</p>
        <PluginAuthor author={manifest.author} />
        <p className="text-muted-foreground text-xs">{t("productPlugins.unverified")}</p>
      </div>
      <p>
        {t("productPlugins.hostRange")} · {manifest.hostRange}
      </p>
      <div className="divide-y">
        {manifest.contributions.map((c) => (
          <div className="py-2" key={c.actionId}>
            <div className="flex flex-wrap items-center justify-between gap-1">
              <span className="font-medium">{c.label}</span>
              <span className="text-muted-foreground text-xs">
                {(c.nodeTypes ?? [manifest.sdkVersion === 2 ? "video" : "image"])
                  .map((k) => t(`pluginCenter.${k}`))
                  .join(" / ")}
              </span>
            </div>
          </div>
        ))}
      </div>
      <div className="grid gap-1.5" role="group" aria-label={t("pluginCenter.permissions")}>
        <Tag tone="info" className="tabular-nums">
          {t("pluginCenter.permissionCount", { count: grants.size })}
        </Tag>
        {Array.from(grants, (code) => {
          const label = permissionKey(code);
          return (
            <div key={code} className="flex flex-wrap items-baseline gap-x-2">
              {label && <span>{t(label)}</span>}
              <code className="break-all text-xs text-muted-foreground">{code}</code>
              {added.includes(code) && <Tag tone="info">{t("productPlugins.added")}</Tag>}
            </div>
          );
        })}
      </div>
      <code className="break-all text-xs text-muted-foreground">SHA-256 {digest}</code>
    </div>
  );
}
