import { ApiError } from "@/utils/requests/request";
import service from "@/utils/requests/service";
import { listPluginContributions } from "./index";
import type { PluginContribution } from "./type";

/** 从目录读取的应用，无执行包。 */
export type AppListing = PluginContribution & {
  /** 只有明确标为个人分发的应用才可变更个人选择。 */
  personal: boolean;
  /** 当前账号是否已确认此摘要。 */
  added: boolean;
};
/** 仅用于查阅获批历史。 */
export type AppRelease = {
  /** 应用版本号。 */
  version: string;
  /** 原包摘要。 */
  digest: string;
  /** 该版本是否仍在架。 */
  active: boolean;
};

/**
 * 旧宿主只有贡献接口。仅在接口不存在时兼容，避免权限错误被当作旧版。
 * @returns 目录项和当前宿主是否支持版本查询及个人安装
 */
export async function readApps() {
  try {
    const items = await service.get<AppListing[]>("/apps", undefined, { silent: true });
    return { items: items ?? [], catalog: true };
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 404) throw error;
    const entries = await listPluginContributions();
    return {
      items: (entries ?? []).map((item) => ({ ...item, added: false, personal: false })),
      catalog: false,
    };
  }
}

/**
 * 选择用户在弹窗里核对过的版本。冲突交给页面刷新，绝不自动重试授权。
 * @param item 已核对的目录项
 * @param added 目标安装状态
 * @returns 服务端记录的安装状态
 */
export function selectApp(item: AppListing, added: boolean) {
  return service.post<{ added: boolean }>("/apps/" + encodeURIComponent(item.manifest.pluginId), {
    added,
    digest: item.digest,
    revision: item.revision,
  });
}

/**
 * 只在用户打开版本弹窗后读取获批版本。
 * @param item 要查阅的应用
 * @returns 版本和摘要
 */
export function appVersions(item: AppListing) {
  return service.get<AppRelease[]>(
    "/apps/" + encodeURIComponent(item.manifest.pluginId) + "/versions",
  );
}
