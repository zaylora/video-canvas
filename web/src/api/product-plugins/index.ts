import service from "@/utils/requests/service";
import type { PluginBundle, PluginContribution, PluginInstallation, PluginPreflight } from "./type";

const admin = "/admin/product-plugins";

export const listPluginInstallations = () => service.get<PluginInstallation[]>(admin, undefined);

export const preflightPlugin = (file: File) => {
  const form = new FormData();
  form.append("file", file);
  return service.upload<PluginPreflight>(admin + "/preflight", form);
};

/**
 * 提交已经核对的权限和修订，升级或旧宿主沿用原分发策略。
 * @param draft 预检结果
 * @param personal 是否限定为各账号自行安装
 * @returns 宿主安装结果
 */
export const installPlugin = (draft: PluginPreflight, personal = false) =>
  service.post(admin + "/install", {
    ...(draft.supportsPersonal === true && personal ? { personal: true } : {}),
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
