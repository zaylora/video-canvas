import type { PluginInstallation } from "@/api/product-plugins/type";
import { parseListParams } from "@/utils/admin/list-params";

export const canvasFilters = ["node", "status"] as const;

/** 安装接口返回全部版本。只在内存筛选活动指针指向的版本，避免翻页重复下载清单。 */
export function canvasPluginPage(
  rows: PluginInstallation[],
  params: URLSearchParams,
  pageSize: number,
) {
  const query = parseListParams(params, canvasFilters);
  const { node, status } = query.filters;
  const term = query.q.trim().toLowerCase();
  const matches = rows.flatMap((row) => {
    if (!row.active || (status && status !== (row.enabled ? "on" : "off"))) return [];
    const current = row.versions.find((v) => v.version === row.active);
    if (!current) return [];
    const { title, contributions } = current.manifest;
    const nodes = [
      ...new Set(
        contributions.flatMap(
          (action) => action.nodeTypes ?? [current.manifest.sdkVersion === 2 ? "video" : "image"],
        ),
      ),
    ];
    if (node && !nodes.some((kind) => kind === node)) return [];
    if (
      term &&
      ![
        row.pluginId,
        title,
        ...contributions.flatMap((action) => [action.actionId, action.label]),
      ].some((value) => value.toLowerCase().includes(term))
    )
      return [];
    return [{ row, current, nodes }];
  });
  const page = Math.min(query.page, Math.max(1, Math.ceil(matches.length / pageSize)));
  return {
    ...query,
    page,
    total: matches.length,
    items: matches.slice((page - 1) * pageSize, page * pageSize),
  };
}
