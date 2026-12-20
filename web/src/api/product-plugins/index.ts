import service from "@/utils/requests/service";
import type { PluginBundle, PluginContribution, PluginInstallation, PluginPreflight } from "./type";

const admin = "/admin/product-plugins";

export const listPluginInstallations = () => service.get<PluginInstallation[]>(admin, undefined);

export const preflightPlugin = (file: File) => {
  const form = new FormData();
  form.append("file", file);
  return service.upload<PluginPreflight>(admin + "/preflight", form);
};

export const installPlugin = (draft: PluginPreflight) =>
  service.post(admin + "/install", {
    uploadId: draft.uploadId,
    digest: draft.package.digest,
    acceptedPermissions: draft.package.manifest.permissions,
    expectedRevision: draft.expectedRevision,
  });

export const operatePlugin = (
  row: PluginInstallation,
  operation: "enable" | "disable" | "rollback" | "uninstall",
  version?: string,
) =>
  service.post(`${admin}/${encodeURIComponent(row.pluginId)}/${operation}`, {
    expectedRevision: row.revision,
    version,
  });

export const listPluginContributions = () =>
  service.get<PluginContribution[]>("/product-plugin-contributions", undefined, { silent: true });

export const getPluginBundle = (id: string, version: string) =>
  service.get<PluginBundle>(
    `/product-plugins/${encodeURIComponent(id)}/versions/${encodeURIComponent(version)}/bundle`,
    undefined,
    { silent: true },
  );
