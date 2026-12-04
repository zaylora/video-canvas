import { useEffect, useState } from "react";

import { getMeStorageUsage } from "@/api/me";
import type { StorageUsage } from "@/api/storage-usage";
import { StorageUsageValue } from "@/components/storage-usage-value";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";

export function StorageUsageCard() {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ attempt: number; usage: StorageUsage | null }>();
  const loading = result?.attempt !== attempt;

  useEffect(() => {
    let stale = false;
    getMeStorageUsage().then(
      (usage) => {
        if (!stale) setResult({ attempt, usage });
      },
      () => {
        if (!stale) setResult({ attempt, usage: null });
      },
    );
    return () => {
      stale = true;
    };
  }, [attempt]);

  return (
    <section
      aria-label="存储用量"
      aria-busy={loading}
      className="bg-card ring-foreground/10 grid gap-1 rounded-xl p-4 ring-1"
    >
      <h2 className="text-sm font-medium">存储用量</h2>
      {loading ? (
        <Skeleton className="h-7 w-24" aria-label="正在加载存储用量" />
      ) : result?.usage ? (
        <>
          <div className="text-2xl font-semibold tracking-tight">
            <StorageUsageValue usage={result.usage} />
          </div>
          <p className="text-muted-foreground text-xs">
            已登记的本人素材 · {result.usage.asset_count.toLocaleString("zh-CN")} 件
          </p>
        </>
      ) : (
        <div className="flex flex-wrap items-center gap-2 text-sm" role="status">
          <span className="text-muted-foreground">存储用量加载失败</span>
          <Button variant="outline" size="sm" onClick={() => setAttempt((value) => value + 1)}>
            重试
          </Button>
        </div>
      )}
    </section>
  );
}
