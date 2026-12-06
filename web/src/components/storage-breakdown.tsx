import { useId } from "react";

import type { StorageCategoryKind, StorageUsage, StorageUsageCategory } from "@/api/storage-usage";
import { StorageBytes } from "@/components/storage-quota-values";

const categoryPresentation = {
  image: { label: "图片", color: "bg-chart-1" },
  video: { label: "视频", color: "bg-chart-2" },
  audio: { label: "音频", color: "bg-chart-3" },
  text: { label: "文本附件", color: "bg-chart-4" },
  other: { label: "其他素材", color: "bg-chart-5" },
} satisfies Record<StorageCategoryKind, { label: string; color: string }>;

const primaryKinds = ["image", "video", "audio", "text"] as const;
const countFormat = new Intl.NumberFormat("zh-CN");
const percentFormat = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });

function breakdownRows(categories: StorageUsageCategory[]) {
  const byKind = new Map(categories.map((category) => [category.kind, category]));
  const kinds: StorageCategoryKind[] = [...primaryKinds];
  if (byKind.has("other")) kinds.push("other");
  const rows = kinds.map((kind) => {
    const category = byKind.get(kind);
    return {
      ...categoryPresentation[kind],
      kind,
      bytes: BigInt(category?.used_bytes ?? "0"),
      count: category?.asset_count ?? 0,
      unknown: category?.unknown_size_count ?? 0,
    };
  });
  return rows.sort((left, right) =>
    left.bytes > right.bytes ? -1 : left.bytes < right.bytes ? 1 : 0,
  );
}

export function StorageBreakdown({ usage }: { usage?: StorageUsage }) {
  const headingId = useId();
  const breakdown = usage?.breakdown;
  const unknownCount = usage?.unknown_size_count ?? 0;
  const rows = breakdown ? breakdownRows(breakdown.categories) : [];
  const total = rows.reduce((sum, row) => sum + row.bytes, 0n);
  const share = (bytes: bigint) => (total > 0n ? (Number(bytes) / Number(total)) * 100 : 0);

  return (
    <section
      aria-labelledby={headingId}
      className="bg-card border-border grid min-w-0 gap-3 rounded-xl border p-3 sm:p-4"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 id={headingId} className="text-sm font-semibold">
          空间构成
        </h3>
        {breakdown && <span className="text-muted-foreground text-xs">按容量排序</span>}
      </div>
      {rows.length ? (
        <>
          <div aria-hidden="true" className="bg-muted flex h-2 overflow-hidden rounded-full">
            {rows.map((row) => (
              <span
                key={row.kind}
                className={row.color}
                style={{ width: `${share(row.bytes)}%` }}
              />
            ))}
          </div>
          <table aria-labelledby={headingId} className="w-full text-sm tabular-nums">
            <thead className="text-muted-foreground text-xs">
              <tr className="[&>th]:pb-2 [&>th]:font-normal">
                <th scope="col" className="text-left">
                  类型
                </th>
                <th scope="col" className="text-right">
                  件数
                </th>
                <th scope="col" className="text-right">
                  容量
                </th>
                <th scope="col" className="text-right">
                  占比
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const percent = share(row.bytes);
                return (
                  <tr key={row.kind} className="border-border border-t [&>*]:py-2.5">
                    <th scope="row" className="text-left font-medium">
                      <span
                        aria-hidden="true"
                        className={`mr-1.5 inline-block size-2 rounded-full ${row.count ? row.color : "bg-muted"}`}
                      />
                      {row.label}
                    </th>
                    <td className="pl-1 text-right">{countFormat.format(row.count)}</td>
                    <td className="pl-1 text-right">
                      <StorageBytes
                        bytes={row.bytes === 0n && row.unknown > 0 ? null : String(row.bytes)}
                        fallback="未知"
                      />
                    </td>
                    <td className="text-muted-foreground pl-1 text-right">
                      {row.bytes === 0n && row.unknown > 0
                        ? "—"
                        : percent > 0 && percent < 0.01
                          ? "<0.01%"
                          : `${percentFormat.format(percent)}%`}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {unknownCount > 0 && (
            <p className="text-muted-foreground text-xs">
              {countFormat.format(unknownCount)} 件素材大小未知，占比按已知容量计算。
            </p>
          )}
        </>
      ) : (
        <p className="text-muted-foreground text-sm">暂未获取素材分类。</p>
      )}
    </section>
  );
}

export function StorageFootprintAudit({ usage }: { usage?: StorageUsage }) {
  const references = usage?.breakdown?.external_reference_count;
  return (
    <section
      aria-label="存储核对"
      className="border-border grid gap-2 rounded-xl border p-3 sm:p-4"
    >
      <h3 className="text-sm font-semibold">存储核对</h3>
      <dl className="text-muted-foreground grid grid-cols-[1fr_auto] gap-2 text-xs tabular-nums">
        <dt>系统文件</dt>
        <dd>未采集</dd>
        <dt>临时文件</dt>
        <dd>未采集</dd>
        <dt>其他物理文件</dt>
        <dd>未采集</dd>
        <dt>外链引用</dt>
        <dd>{references === undefined ? "未采集" : `${countFormat.format(references)} 条`}</dd>
      </dl>
      <p className="text-muted-foreground text-xs">外链引用不占用此处的存储空间。</p>
    </section>
  );
}
