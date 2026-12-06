import type { StorageQuota } from "@/api/storage-usage";

const gib = 1024n ** 3n;
const maxBytes = 9223372036854775807n;

export function quotaGiB(bytes: string | null) {
  if (bytes === null) return "";
  const value = BigInt(bytes);
  const whole = value / gib;
  const fraction = (((value % gib) * 10n ** 30n) / gib)
    .toString()
    .padStart(30, "0")
    .replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

export function quotaBytes(input: string) {
  const value = input.trim();
  if (!value) return null;
  if (!/^\d{1,12}(?:\.\d{1,30})?$/.test(value)) throw new Error("请输入有效的 GiB 数值");
  const [whole, fraction = ""] = value.split(".");
  const scale = 10n ** BigInt(fraction.length);
  const bytes = BigInt(whole) * gib + (BigInt(fraction || "0") * gib + scale / 2n) / scale;
  if (bytes > maxBytes) throw new Error("额度超过支持的上限");
  return bytes.toString();
}

export function quotaStatus(
  quota: Pick<StorageQuota, "limit_bytes" | "used_bytes" | "reserved_bytes" | "enforced">,
) {
  if (quota.limit_bytes === null) return "未设上限";
  if (!quota.enforced) return "观察中";
  const limit = BigInt(quota.limit_bytes);
  const occupied = BigInt(quota.used_bytes) + BigInt(quota.reserved_bytes);
  if (occupied > limit) return "已超额";
  if (occupied === limit) return "已用尽";
  return "可用";
}
