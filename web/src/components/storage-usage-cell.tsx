import {
  hasStorageQuota,
  type StorageCategoryKind,
  type StorageQuotaSummary,
  type StorageUsage,
} from "@/api/storage-usage";
import { StorageBytes } from "@/components/storage-quota-values";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { getStorageComposition } from "@/utils/storage/capacity";
import { storageUsageLabel } from "@/utils/storage/usage";

const categoryOrder: StorageCategoryKind[] = ["image", "video", "audio", "text"];

const categoryStyles = {
  image: { label: "图片", color: "bg-(--group-blue)" },
  video: { label: "视频", color: "bg-(--group-purple)" },
  audio: { label: "音频", color: "bg-(--group-cyan)" },
  text: { label: "文本", color: "bg-(--group-green)" },
  other: { label: "其他", color: "bg-(--group-orange)" },
  unclassified: { label: "未分类", color: "bg-muted-foreground" },
  reserved: { label: "处理中", color: "bg-muted-foreground" },
  free: { label: "剩余空间", color: "bg-muted" },
};

const countFormat = new Intl.NumberFormat("zh-CN");

type Composition = ReturnType<typeof getStorageComposition>;

function UsageOverview({
  usage,
  limit,
  composition,
  loading,
  trackClassName,
}: {
  usage?: StorageUsage;
  limit: string | null;
  composition?: Composition;
  loading?: boolean;
  trackClassName?: string;
}) {
  const unknown = storageUsageLabel(usage).unknown;
  const overage = composition?.overage ?? 0n;
  const nearLimit = (composition?.committedPercent ?? 0) >= 90;
  const status = overage > 0n ? "超额" : nearLimit ? "接近上限" : null;
  const marker = composition?.quotaMarker;
  return (
    <>
      <span className="flex flex-wrap items-baseline justify-between gap-x-2 text-[11px] tabular-nums">
        {usage ? (
          <span className={cn("font-medium", status && "text-status-warning")}>
            <StorageBytes bytes={usage.used_bytes} />
            {limit !== null && !unknown && (
              <>
                {" "}
                / <StorageBytes bytes={limit} />
              </>
            )}
          </span>
        ) : (
          <span className="text-muted-foreground">{loading ? "读取用量中…" : "用量暂不可用"}</span>
        )}
        {usage && (
          <span className={status ? "text-status-warning" : "text-muted-foreground"}>
            {overage > 0n ? (
              <>
                超额 <StorageBytes bytes={overage.toString()} />
              </>
            ) : (
              (status ?? (unknown ? "已登记" : limit === null ? "已用" : null))
            )}
          </span>
        )}
      </span>
      <span
        className={cn(
          "bg-muted relative flex h-[5px] overflow-hidden rounded-full",
          trackClassName,
        )}
        aria-label="各类素材空间占比"
      >
        {composition?.rows.map((row) =>
          row.width > 0 && row.kind !== "free" ? (
            <span
              key={row.kind}
              aria-hidden="true"
              data-storage-segment={row.kind}
              className={cn("shrink-0", categoryStyles[row.kind].color)}
              style={{ width: `${row.width}%` }}
            />
          ) : null,
        )}
        {(marker != null || nearLimit) && (
          <span
            aria-hidden="true"
            data-quota-warning=""
            className="bg-status-warning absolute inset-y-0 right-0 min-w-0.5 border-l border-background/80"
            style={marker == null ? { width: 3 } : { left: `${marker}%` }}
          />
        )}
      </span>
    </>
  );
}

export function StorageUsageMini({ usage, loading }: { usage?: StorageUsage; loading: boolean }) {
  const limit = usage && hasStorageQuota(usage) ? usage.limit_bytes : null;
  return (
    <span className="grid gap-1">
      <UsageOverview
        usage={usage}
        limit={limit}
        composition={usage ? getStorageComposition(usage) : undefined}
        loading={loading}
        trackClassName="bg-muted-foreground/25"
      />
    </span>
  );
}

function UsageDetails({
  usage,
  composition,
  quota,
}: {
  usage: StorageUsage;
  composition: Composition;
  quota?: StorageQuotaSummary;
}) {
  return (
    <span className="grid gap-1 tabular-nums">
      <span>
        素材总量 {countFormat.format(usage.asset_count)} 件 · {storageUsageLabel(usage).exact}
      </span>
      {composition.rows
        .filter((row) => row.count !== undefined)
        .map((row) => (
          <span key={row.kind}>
            {categoryStyles[row.kind].label} {countFormat.format(row.count ?? 0)} 件 ·{" "}
            {countFormat.format(row.bytes)} B
            {!!row.unknown && ` · ${countFormat.format(row.unknown)} 件大小未知`}
          </span>
        ))}
      {quota?.limit_bytes != null && (
        <span>有效额度 {countFormat.format(BigInt(quota.limit_bytes))} B</span>
      )}
      {quota?.checked_at && (
        <span>
          额度核对于{" "}
          <time dateTime={quota.checked_at}>
            {new Date(quota.checked_at).toLocaleString("zh-CN")}
          </time>
        </span>
      )}
    </span>
  );
}

export function StorageUsageCell({
  usage,
  quota,
  username,
  onOpen,
}: {
  usage?: StorageUsage;
  quota?: StorageQuotaSummary;
  username?: string;
  onOpen?: () => void;
}) {
  const composition = usage ? getStorageComposition(usage, quota?.limit_bytes) : undefined;
  const limit = quota?.limit_bytes ?? null;
  const unknown = storageUsageLabel(usage).unknown;
  const overage = composition?.overage ?? 0n;
  const nearLimit = (composition?.committedPercent ?? 0) >= 90;
  const status = overage > 0n ? "超额" : nearLimit ? "接近上限" : null;
  const usageLabel = usage
    ? `${unknown ? "已登记" : "已用"} ${storageUsageLabel(usage).value}`
    : "用量暂不可用";
  const buttonLabel = [
    onOpen ? `打开 ${username ?? "用户"} 的存储配额` : `${username ?? "用户"} 的存储用量`,
    usageLabel,
    unknown,
    status,
  ]
    .filter(Boolean)
    .join("，");

  return (
    <Tooltip>
      <TooltipTrigger
        render={onOpen ? <button type="button" /> : <span tabIndex={0} />}
        aria-label={buttonLabel}
        className={cn(
          "focus-visible:ring-ring/50 grid w-full min-w-max gap-1.5 rounded-md px-1 py-1 text-left tabular-nums outline-none focus-visible:ring-2",
          onOpen && "cursor-pointer",
        )}
        onClick={(event) => {
          event.stopPropagation();
          onOpen?.();
        }}
      >
        <UsageOverview usage={usage} limit={limit} composition={composition} />
        <span className="grid grid-cols-[repeat(2,minmax(max-content,1fr))] gap-x-3 gap-y-0.5 text-[11px] leading-4">
          {categoryOrder.map((kind) => {
            const category = usage?.breakdown?.categories.find((item) => item.kind === kind);
            const style = categoryStyles[kind];
            const bytes =
              category?.unknown_size_count && category.used_bytes === "0"
                ? null
                : (category?.used_bytes ??
                  (usage?.breakdown || usage?.asset_count === 0 ? "0" : null));
            return (
              <span key={kind} className="text-muted-foreground flex items-center gap-1">
                <span
                  aria-hidden="true"
                  className={cn("size-1.5 shrink-0 rounded-full", style.color)}
                />
                <span className="shrink-0">{style.label}</span>
                <span className="text-foreground ml-auto shrink-0 whitespace-nowrap">
                  <StorageBytes bytes={bytes} fallback="—" />
                </span>
              </span>
            );
          })}
        </span>
      </TooltipTrigger>
      {usage && composition && (
        <TooltipContent sideOffset={6}>
          <UsageDetails usage={usage} composition={composition} quota={quota} />
        </TooltipContent>
      )}
    </Tooltip>
  );
}
