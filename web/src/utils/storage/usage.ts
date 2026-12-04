import type { StorageUsage } from "@/api/storage-usage";

const units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB", "EiB"];
const integer = new Intl.NumberFormat("zh-CN");
const decimal = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });

export function storageUsageLabel(usage?: StorageUsage) {
  if (!usage || !/^\d+$/.test(usage.used_bytes)) return { value: "—" };
  const bytes = BigInt(usage.used_bytes);
  let value = Number(bytes);
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return {
    value: `${decimal.format(value)} ${units[unit]}`,
    exact: `${integer.format(bytes)} B`,
    unknown: usage.unknown_size_count
      ? `${integer.format(usage.unknown_size_count)} 件大小未知`
      : undefined,
  };
}
