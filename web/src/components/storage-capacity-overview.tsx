import { hasStorageQuota, type StorageUsage } from "@/api/storage-usage";
import { StorageBytes } from "@/components/storage-quota-values";
import { cn } from "@/lib/utils";
import { getStorageComposition } from "@/utils/storage/capacity";

const STATUS_COPY = {
  normal: null,
  "near-limit": "空间即将用满，可清理用不到的素材。",
  full: "可用空间已用完，上传和生成新素材可能受限。",
  reference: "当前不限制新增素材，剩余空间仅供参考。",
};

const ADMIN_STATUS_COPY = {
  ...STATUS_COPY,
  "near-limit": "该账号的存储空间即将用满。",
  full: "可用空间已用完，该账号上传和生成新素材可能受限。",
};

type Composition = ReturnType<typeof getStorageComposition>;

const styles = {
  image: { label: "图片", color: "bg-(--group-blue)" },
  video: { label: "视频", color: "bg-(--group-purple)" },
  audio: { label: "音频", color: "bg-(--group-cyan)" },
  text: { label: "文本附件", color: "bg-(--group-green)" },
  other: { label: "其他素材", color: "bg-(--group-orange)" },
  unclassified: { label: "未取得分类", color: "bg-muted-foreground" },
  reserved: {
    label: "任务暂占",
    color:
      "bg-[repeating-linear-gradient(135deg,var(--muted-foreground)_0_2px,var(--muted)_2px_5px)]",
  },
  free: { label: "可用空间", color: "bg-muted" },
} satisfies Record<Composition["rows"][number]["kind"], { label: string; color: string }>;

const countFormat = new Intl.NumberFormat("zh-CN");

function CapacityMeter({
  composition,
  budgetMode,
}: {
  composition: Composition;
  budgetMode: boolean;
}) {
  const { committedLabel, committedPercent, quotaMarker, rows } = composition;
  const hasQuotaPercent = committedPercent !== null;
  const label = budgetMode ? "已登记用量占容量预算的比例" : "已用空间与任务暂占合计占总空间的比例";

  return (
    <div
      role={hasQuotaPercent ? "meter" : undefined}
      aria-label={hasQuotaPercent ? label : undefined}
      aria-valuemin={hasQuotaPercent ? 0 : undefined}
      aria-valuemax={hasQuotaPercent ? 100 : undefined}
      aria-valuenow={hasQuotaPercent ? Math.min(100, committedPercent) : undefined}
      aria-valuetext={hasQuotaPercent ? (committedLabel ?? undefined) : undefined}
      aria-hidden={!hasQuotaPercent || undefined}
      className="bg-muted ring-border relative flex h-4 overflow-hidden rounded-full ring-1 ring-inset"
    >
      {rows.map((row) =>
        row.width > 0 ? (
          <span
            key={row.kind}
            aria-hidden="true"
            data-storage-segment={row.kind}
            className={cn("shrink-0", styles[row.kind].color)}
            style={{ width: `${row.width}%` }}
          />
        ) : null,
      )}
      {quotaMarker !== null && (
        <span
          aria-hidden="true"
          className="bg-foreground absolute inset-y-0 w-0.5"
          style={{ left: `${quotaMarker}%` }}
        />
      )}
    </div>
  );
}

function CapacityLegend({
  composition,
  budgetMode,
}: {
  composition: Composition;
  budgetMode: boolean;
}) {
  if (composition.rows.length === 0) return null;

  return (
    <table aria-label="各类素材的容量和占比" className="w-full text-sm tabular-nums">
      <thead className="text-muted-foreground text-xs">
        <tr className="border-border border-b">
          <th scope="col" className="py-2 text-left font-medium">
            类型
          </th>
          <th scope="col" className="py-2 pl-2 text-right font-medium">
            容量
          </th>
          <th scope="col" className="py-2 pl-2 text-right font-medium">
            {composition.basis}
          </th>
        </tr>
      </thead>
      <tbody>
        {composition.rows.map(({ kind, bytes, count, unknown, share }) => {
          const unknownOnly = bytes === 0n && count !== undefined && count > 0 && count === unknown;
          return (
            <tr key={kind} className="border-border border-b">
              <th scope="row" className="py-2.5 text-left font-normal">
                <span className="flex items-baseline gap-2">
                  <span
                    aria-hidden="true"
                    className={cn(
                      "ring-border size-2.5 shrink-0 rounded-sm ring-1 ring-inset",
                      styles[kind].color,
                    )}
                  />
                  <span>
                    {budgetMode && kind === "free" ? "预算剩余" : styles[kind].label}
                    {count !== undefined && (
                      <span className="text-muted-foreground block text-xs sm:ml-2 sm:inline">
                        {countFormat.format(count)} 件
                      </span>
                    )}
                  </span>
                </span>
              </th>
              <td className="py-2.5 pl-2 text-right">
                {unknownOnly ? "大小未知" : <StorageBytes bytes={bytes.toString()} />}
              </td>
              <td className="text-muted-foreground py-2.5 pl-2 text-right">
                {unknownOnly ? "—" : share}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export function StorageCapacityOverview({
  usage,
  budgetBytes,
  audience = "personal",
}: {
  usage: StorageUsage;
  budgetBytes?: string | null;
  audience?: "personal" | "admin";
}) {
  const budgetMode = budgetBytes !== undefined;
  const quota = !budgetMode && hasStorageQuota(usage) ? usage : null;
  const composition = getStorageComposition(usage, budgetBytes);
  const unknown = usage.unknown_size_count;
  const hasReservation = composition.rows.some((row) => row.kind === "reserved");
  const hasSegments = composition.rows.some((row) => row.width > 0);
  const hasUnclassified = composition.rows.some((row) => row.kind === "unclassified");
  const status = (audience === "admin" ? ADMIN_STATUS_COPY : STATUS_COPY)[composition.status];
  const limit = budgetMode ? budgetBytes : quota?.limit_bytes;
  const totalLabel = budgetMode ? "容量预算" : "总空间";
  const usageLabel = budgetMode ? "已登记用量" : unknown ? "已统计空间" : "已用空间";
  const availableFirst = audience === "personal" && quota !== null;

  return (
    <div className="grid gap-5">
      <dl className="grid grid-cols-2 gap-x-3 gap-y-4 sm:gap-6">
        <div
          className={cn(
            "grid content-start gap-1",
            availableFirst && "col-start-2 row-start-1 text-right",
          )}
        >
          <dt className="text-muted-foreground text-sm">{usageLabel}</dt>
          <dd className="text-2xl leading-none font-semibold tracking-tight tabular-nums sm:text-4xl">
            <StorageBytes bytes={usage.used_bytes} />
          </dd>
          <dd className="text-muted-foreground text-xs tabular-nums">
            {usage.asset_count === 0
              ? "还没有素材"
              : `${usage.asset_count.toLocaleString("zh-CN")} 件素材`}
          </dd>
        </div>
        {quota || (budgetMode && limit !== null) ? (
          <div
            className={cn(
              "grid content-start gap-1",
              availableFirst ? "col-start-1 row-start-1" : "text-right",
            )}
          >
            <dt className="text-muted-foreground text-sm">
              {budgetMode ? "预算剩余" : "可用空间"}
            </dt>
            <dd className="text-2xl leading-none font-semibold tracking-tight tabular-nums sm:text-4xl">
              <StorageBytes
                bytes={composition.available}
                fallback={limit === null ? "无上限" : "暂无法计算"}
              />
            </dd>
            {limit != null && (
              <dd className="text-muted-foreground text-xs tabular-nums">
                {budgetMode ? "容量预算（手动）" : totalLabel} <StorageBytes bytes={limit} />
              </dd>
            )}
          </div>
        ) : budgetMode ? (
          <div className="grid content-start gap-1 text-right">
            <dt className="text-muted-foreground text-sm">容量预算</dt>
            <dd className="text-base font-semibold sm:text-xl">未设置</dd>
          </div>
        ) : null}
      </dl>
      <div className="grid gap-2">
        {hasSegments && (
          <>
            <p className="text-muted-foreground text-xs tabular-nums">
              {composition.committedPercent === null
                ? unknown
                  ? "按已统计的素材容量绘制"
                  : "按已用的素材容量绘制"
                : `${hasReservation ? "已用及暂占" : "已用"} · ${composition.basis} ${composition.committedLabel}`}
            </p>
            <CapacityMeter composition={composition} budgetMode={budgetMode} />
          </>
        )}
        <CapacityLegend composition={composition} budgetMode={budgetMode} />
      </div>
      {(unknown > 0 ||
        hasUnclassified ||
        composition.overage > 0n ||
        status ||
        quota?.grant_expires_at) && (
        <div className="bg-muted/60 text-foreground/80 grid gap-1 rounded-lg px-3 py-2.5 text-xs">
          {unknown > 0 && (
            <p>{unknown.toLocaleString("zh-CN")} 件素材的大小未知，暂未计入已统计空间。</p>
          )}
          {hasUnclassified && <p>部分素材分类暂不可用，用量已计入总量。</p>}
          {composition.overage > 0n && (
            <p>
              超出{totalLabel} <StorageBytes bytes={composition.overage.toString()} />
              。条中竖线标记{budgetMode ? "预算" : "额度"}。
            </p>
          )}
          {status && <p>{status}</p>}
          {quota?.grant_expires_at && (
            <p>
              临时扩容将于{" "}
              <time dateTime={quota.grant_expires_at}>
                {new Date(quota.grant_expires_at).toLocaleString("zh-CN")}
              </time>{" "}
              到期。
            </p>
          )}
        </div>
      )}
    </div>
  );
}
