import { HardDrive, RefreshCw } from "lucide-react";

import { hasStorageQuota } from "@/api/storage-usage";
import { usePersonalStorageUsage } from "@/components/personal-storage-usage";
import { StorageCapacityOverview } from "@/components/storage-capacity-overview";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { getStorageComposition } from "@/utils/storage/capacity";

export function StorageUsageCard({ onCleanup }: { onCleanup: () => void }) {
  const { usage, loading, failed, refresh } = usePersonalStorageUsage();
  const checkedAt = usage && hasStorageQuota(usage) ? usage.checked_at : undefined;
  const status = usage && !failed && !loading ? getStorageComposition(usage).status : undefined;

  return (
    <section
      aria-label="存储用量"
      className="bg-card border-border grid gap-5 rounded-xl border p-4 sm:p-6"
    >
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex items-center gap-2">
          <HardDrive aria-hidden="true" className="text-muted-foreground size-4" />
          <h2 className="text-base font-semibold">存储用量</h2>
        </div>
        <Button variant="ghost" size="sm" disabled={loading} onClick={refresh}>
          <RefreshCw aria-hidden="true" />
          {loading ? "更新中" : failed ? "重试" : "刷新"}
        </Button>
      </header>
      <div aria-busy={loading} aria-live="polite">
        {usage ? (
          <StorageCapacityOverview usage={usage} />
        ) : loading ? (
          <div className="grid gap-4">
            <div className="grid grid-cols-2 gap-4">
              <Skeleton className="h-16 w-full max-w-40 motion-reduce:animate-none" />
              <Skeleton className="h-16 w-full max-w-40 justify-self-end motion-reduce:animate-none" />
            </div>
            <Skeleton className="h-4 w-full rounded-full motion-reduce:animate-none" />
            <Skeleton className="h-8 w-full motion-reduce:animate-none" />
          </div>
        ) : null}
        {failed && (
          <p className="text-destructive text-sm" role="status">
            {usage ? "刷新失败，当前显示上次获取的用量。" : "暂时无法获取存储用量。"}
          </p>
        )}
      </div>
      {(status === "full" || status === "near-limit") && (
        <div>
          <Button size="sm" onClick={onCleanup}>
            去清理空间
          </Button>
        </div>
      )}
      {checkedAt && (
        <p className="text-muted-foreground text-xs tabular-nums">
          更新于 <time dateTime={checkedAt}>{new Date(checkedAt).toLocaleString("zh-CN")}</time>
        </p>
      )}
    </section>
  );
}
