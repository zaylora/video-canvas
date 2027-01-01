export type PluginAction = {
  nodeTypes?: ["image"] | ["video"];
  actionId: string;
  label: string;
  panel: string;
  icon?: string;
};

/** 安装包内的自报署名，仅用于展示，不能作为身份认证或授权凭据。 */
export type PluginAuthorInfo = {
  /** 作者显示名，按 Unicode 码点计 1 至 64 个字符。 */
  name: string;
  /** 由用户主动打开的 HTTPS 主页。 */
  url?: string;
};

export type PluginManifest = {
  /** 仅代表该版本的声明，历史包可以省略。 */
  author?: PluginAuthorInfo;
  schemaVersion: 1 | 2;
  pluginId: string;
  version: string;
  title: string;
  hostRange: string;
  sdkVersion: 1 | 2;
  contributions: PluginAction[];
  permissions: string[];
};

export type PluginControl = { icon?: string } & (
  | { type: "button"; event: string; label: string; primary?: boolean }
  | { type: "select"; event: string; label: string; options: string[]; default: string }
);

export type PluginBundle = {
  manifest: PluginManifest;
  digest: string;
  panel: {
    id: string;
    actionId: string;
    layout?: "toolbar" | "dialog" | "custom";
    selection?: boolean;
    controls: PluginControl[];
  };
  script: string;
};

export type PluginContribution = Pick<PluginBundle, "digest" | "manifest"> & { revision: number };

export type PluginInstallation = {
  pluginId: string;
  active: string;
  enabled: boolean;
  revision: number;
  versions: { version: string; digest: string; manifest: PluginManifest }[];
};

export type PluginPreflight = {
  package: PluginBundle;
  uploadId: string;
  expiresAt: string;
  expectedRevision: number;
  addedPermissions: string[];
  /** 仅宿主明确允许设置分发范围时才可勾选。 */
  supportsPersonal?: boolean;
};
