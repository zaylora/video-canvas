import type { BucketOperations, StorageDependencies } from "@/api/admin/storage/operations.d";
import type { ProbeResult } from "@/api/admin/storage/type.d";
import { Tag } from "@/components/admin-ui/tag";
import { storageUsageLabel } from "@/utils/storage/usage";

export function summarizeUsage(buckets: BucketOperations[]) {
  let used = 0n;
  let assets = 0;
  let unknown = 0;
  for (const { usage } of buckets) {
    used += BigInt(usage.used_bytes);
    assets += usage.asset_count;
    unknown += usage.unknown_size_count;
  }
  return { used, assets, unknown };
}

const dependencyNames: Record<keyof StorageDependencies, string> = {
  assets: "素材",
  uploads: "未完成直传与暂存",
  pending_writes: "待补偿写入",
  generation: "在途生成",
  compositions: "在途合成",
  avatars: "用户头像",
  presets: "短剧预设",
  skills: "技能包与导入",
  processors: "图片处理配置",
  delivery_stages: "交付暂存",
  media_drafts: "画布加工暂存",
};

export function BucketDependencies({ counts }: { counts: StorageDependencies }) {
  const entries = (Object.keys(dependencyNames) as (keyof StorageDependencies)[]).filter(
    (key) => counts[key] > 0,
  );
  return entries.length ? (
    <dl className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-3">
      {entries.map((key) => (
        <div className="rounded-lg border px-2.5 py-2" key={key}>
          <dt className="text-muted-foreground">{dependencyNames[key]}</dt>
          <dd className="tabular-nums">{counts[key]}</dd>
        </div>
      ))}
    </dl>
  ) : (
    <p className="text-sm text-muted-foreground">当前未发现桶依赖。</p>
  );
}

export function BucketProbeSteps({ probe }: { probe?: ProbeResult | null }) {
  if (!probe?.steps?.length)
    return <p className="text-sm text-muted-foreground">尚无分项检测记录。</p>;
  return (
    <ul className="grid gap-1.5">
      {probe.steps.map((step) => (
        <li
          key={step.index}
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-sm"
        >
          <span>{step.name}</span>
          <Tag tone={step.skipped ? "neutral" : step.ok ? "success" : "danger"}>
            {step.skipped ? "未执行" : step.ok ? "通过" : step.issue?.title || "失败"}
          </Tag>
        </li>
      ))}
    </ul>
  );
}

export function formatBucketDelta(bytes: string) {
  const negative = bytes.startsWith("-");
  const amount = negative ? bytes.slice(1) : bytes;
  return `${negative ? "−" : amount === "0" ? "" : "+"}${storageUsageLabel({ used_bytes: amount, asset_count: 0, unknown_size_count: 0 }).value}`;
}

export function bucketTime(value: string | null) {
  return value ? new Date(value).toLocaleString() : "—";
}
