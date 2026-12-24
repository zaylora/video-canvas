import type { Listing } from "@/api/product-plugins/market";

/** 付费包在权益服务就绪前始终不可安装。 */
export function marketAction(cents: number, version: string, active?: string) {
  if (version === active) return "active";
  return cents === 0 ? "prepare" : "paid";
}
export function matchesListing(
  row: Pick<Listing, "title" | "id" | "author" | "node">,
  query: string,
  kind: string,
) {
  return (
    (!kind || row.node.split(", ").includes(kind)) &&
    [row.title, row.id, row.author].join(" ").toLowerCase().includes(query.trim().toLowerCase())
  );
}

/** 插件申请的权限到文案键的映射；未登记的权限直接显示原始名称。 */
const PERMISSION_KEYS: Record<string, string> = {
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
};

/**
 * 读取权限对应的文案键
 * @param permission 插件清单里的权限名称
 * @returns 文案键；未登记的权限返回 undefined
 */
export function permissionKey(permission: string): string | undefined {
  return PERMISSION_KEYS[permission];
}

/**
 * 判断目录条目是否面向视频节点
 * @param node 目录条目的节点类型，可能有多个，用逗号分隔
 * @returns 是否包含视频节点
 */
export function listingIsVideo(node: string): boolean {
  return node.split(", ").includes("video");
}
