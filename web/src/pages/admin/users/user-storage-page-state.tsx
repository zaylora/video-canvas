import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router";

import { Button, buttonVariants } from "@/components/ui/button";

export const accountStoragePageSize = 20;

export function useStorageRequest<Result>(load: () => Promise<Result>) {
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ load: typeof load; data?: Result; error?: true }>();
  useEffect(() => {
    let active = true;
    void load().then(
      (data) => {
        if (active) setResult({ load, data });
      },
      () => {
        if (active) setResult({ load, error: true });
      },
    );
    return () => {
      active = false;
    };
  }, [load, revision]);
  return {
    data: result?.load === load ? result.data : undefined,
    error: result?.load === load && result.error === true,
    refresh: () => {
      setResult(undefined);
      setRevision((value) => value + 1);
    },
  };
}

export function StoragePageControls({
  page,
  hasMore,
  onPrev,
  onNext,
}: {
  page: number;
  hasMore: boolean;
  onPrev: () => void;
  onNext: () => void;
}) {
  return (
    <nav className="flex flex-wrap items-center justify-end gap-2" aria-label="素材分页">
      <p className="text-muted-foreground mr-1 text-sm tabular-nums" role="status">
        第 {page} 页
      </p>
      <Button
        size="sm"
        variant="outline"
        aria-disabled={page === 1}
        onClick={() => page > 1 && onPrev()}
      >
        上一页
      </Button>
      <Button
        size="sm"
        variant="outline"
        aria-disabled={!hasMore}
        onClick={() => hasMore && onNext()}
      >
        下一页
      </Button>
    </nav>
  );
}

export function AccountReconciliationLink({
  userId,
  assetId,
}: {
  userId: number;
  assetId?: string;
}) {
  const { search, state } = useLocation();
  const params = new URLSearchParams({
    section: "reconciliation",
    reconcileUser: String(userId),
  });
  if (assetId) params.set("reconcileAsset", assetId);
  return (
    <Link
      to={`/admin/settings/storage?${params}`}
      state={{ accountStorageSearch: search, accountStorageState: state }}
      className={buttonVariants({ size: "sm", variant: "outline" })}
    >
      {assetId ? "查看原删除任务" : "查看存储异常"}
    </Link>
  );
}
