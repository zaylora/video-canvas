export type PluginAction = { actionId: string; label: string; panel: string; icon?: string };

export type PluginManifest = {
  schemaVersion: 1;
  pluginId: string;
  version: string;
  title: string;
  hostRange: string;
  sdkVersion: 1;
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
    layout?: "toolbar" | "dialog";
    lighting?: LightingPanel;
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
};
import type { LightingPanel } from "@/product-plugins/lighting";
