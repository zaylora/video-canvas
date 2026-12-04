import type { StorageUsage } from "@/api/storage-usage";
import { storageUsageLabel } from "@/utils/storage/usage";

export function StorageUsageValue({ usage }: { usage?: StorageUsage }) {
  const { value, exact, unknown } = storageUsageLabel(usage);
  return (
    <span className="inline-grid gap-0.5 whitespace-nowrap">
      <span title={exact} className="tabular-nums">
        {value}
      </span>
      {unknown && <span className="text-muted-foreground text-xs">{unknown}</span>}
    </span>
  );
}
