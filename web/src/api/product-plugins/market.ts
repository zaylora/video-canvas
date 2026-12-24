import service from "@/utils/requests/service";
import type { PluginPreflight } from "./type";

export interface Listing {
  id: string;
  version: string;
  digest: string;
  title: string;
  author: string;
  node: string;
  permissions: string[];
  cents: number;
}
export type Connection = { bound: boolean; instance: string; account: string };
const root = "/admin/product-plugins/market";
const quiet = { silent: true };
export const marketCatalog = () =>
  service.get<{ items: Listing[] }>(root + "/catalog", undefined, quiet);
export const checkMarket = () => service.get<Connection>(root + "/binding", undefined, quiet);
export const beginBinding = () =>
  service.post<Connection & { url: string }>(root + "/connect", {}, quiet);
export const shouldPrompt = () =>
  service.get<{ show: boolean }>(root + "/prompt", undefined, quiet);
export const dismissPrompt = () => service.post(root + "/seen", {}, quiet);
export const prepareListing = ({ id, version, digest }: Listing) =>
  service.post<PluginPreflight>(root + "/prepare", { id, version, digest });
