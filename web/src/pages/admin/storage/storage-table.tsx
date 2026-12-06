import { Archive, Eye, HardDriveDownload, Undo2, type LucideIcon } from "lucide-react";
import type { ReactNode, Ref } from "react";
import { Link } from "react-router";

import type { ProcessorOption, ProcessorPreset } from "@/api/admin/image-processor/type.d";
import type { BucketOperations } from "@/api/admin/storage/operations.d";
import type { StoragePreset, StorageView } from "@/api/admin/storage/type.d";
import { EmptyState, EmptyStateActions, EmptyStateTitle } from "@/components/admin-ui/empty-state";
import { ReasonTooltip } from "@/components/admin-ui/reason-tooltip";
import { Tag } from "@/components/admin-ui/tag";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { bindingOfStorage, enableTarget } from "@/utils/admin/image-processor";
import { cn } from "@/lib/utils";

import { alertLabels, purposes } from "./bucket-operations-panel";
import type { BucketSwitchTarget } from "./bucket-switch-dialog";
import {
  BucketConnection,
  BucketRegisteredUsage,
  BucketStorageIdentity,
} from "./storage-row-values";

const columns =
  "grid grid-cols-2 gap-x-3 @min-[46rem]/storage:grid-cols-[minmax(0,1.4fr)_minmax(5rem,0.6fr)_minmax(6rem,0.8fr)_minmax(8rem,1fr)_7.25rem]";

interface StorageRowActions {
  open: (storage: StorageView, trigger: HTMLButtonElement) => void;
  switchBucket?: (target: BucketSwitchTarget, trigger: HTMLButtonElement) => void;
  retire?: (storage: StorageView, trigger: HTMLButtonElement) => void;
  rollback?: BucketSwitchTarget;
}

export function StorageTable({
  storages,
  presets,
  buckets,
  loading,
  filtering,
  retired,
  current,
  currentRef,
  report,
  listFailed,
  metricsFailed,
  onClearFilters,
  actions,
}: {
  storages: StorageView[];
  presets: StoragePreset[];
  buckets?: BucketOperations[];
  loading: boolean;
  filtering: boolean;
  retired: boolean;
  current?: StorageView;
  currentRef: Ref<HTMLLIElement>;
  report?: ReactNode;
  listFailed: boolean;
  metricsFailed: boolean;
  onClearFilters: () => void;
  actions: StorageRowActions;
}) {
  const byId = new Map(buckets?.map((bucket) => [bucket.storage_id, bucket]));
  const rows = loading ? [] : storages;
  const visible = current ? [current, ...rows] : rows;
  return (
    <>
      {visible.length > 0 && (
        <>
          <div
            aria-hidden="true"
            className={cn(
              columns,
              "hidden border-b px-4 py-2 text-xs text-muted-foreground @min-[46rem]/storage:grid",
            )}
          >
            <span>存储</span>
            <span>用途</span>
            <span>已登记用量</span>
            <span>连接状态</span>
            <span className="text-right">操作</span>
          </div>
          <ul data-slot="storage-table" className="min-w-0 divide-y">
            {visible.map((storage) => (
              <StorageRow
                key={storage.id}
                storage={storage}
                presets={presets}
                bucket={byId.get(storage.id)}
                current={storage.id === current?.id}
                currentRef={currentRef}
                report={storage.id === current?.id ? report : undefined}
                metricsFailed={metricsFailed}
                actions={actions}
              />
            ))}
          </ul>
        </>
      )}
      {!current && report && <div className="px-4 pb-3">{report}</div>}
      {loading && <Skeleton className="m-4 h-14" aria-label="正在读取云存储列表" />}
      {!loading && !listFailed && rows.length === 0 && (
        <EmptyState>
          <EmptyStateTitle>
            {filtering
              ? "没有符合条件的存储"
              : retired
                ? "暂无退役记录"
                : current
                  ? "目前只有当前写入存储"
                  : "暂无其他存储"}
          </EmptyStateTitle>
          {filtering && (
            <EmptyStateActions>
              <Button variant="outline" size="sm" onClick={onClearFilters}>
                清除筛选
              </Button>
            </EmptyStateActions>
          )}
        </EmptyState>
      )}
    </>
  );
}

function StorageRow({
  storage,
  presets,
  bucket,
  current,
  currentRef,
  report,
  metricsFailed,
  actions,
}: {
  storage: StorageView;
  presets: StoragePreset[];
  bucket?: BucketOperations;
  current: boolean;
  currentRef: Ref<HTMLLIElement>;
  report?: ReactNode;
  metricsFailed: boolean;
  actions: StorageRowActions;
}) {
  const matching = bucket?.version === storage.version ? bucket : undefined;
  const purpose = current
    ? "default"
    : storage.retired_at
      ? "retired"
      : (storage.storage_usage?.asset_count ?? storage.asset_count ?? matching?.usage.asset_count)
        ? "historical"
        : "standby";
  const capacity = matching?.alerts?.includes("capacity");
  const activeCandidate = !current && !storage.is_default && !storage.retired_at;
  const rollback = actions.rollback?.id === storage.id ? actions.rollback : undefined;
  return (
    <li
      data-storage-id={storage.id}
      ref={current ? currentRef : undefined}
      tabIndex={current ? -1 : undefined}
      aria-label={current ? "当前写入位置" : undefined}
      className={cn("min-w-0 px-4 py-2", current && "bg-muted/30")}
    >
      <div className={cn(columns, "min-h-[3.25rem] items-center gap-y-2")}>
        <BucketStorageIdentity storage={storage} presets={presets} />
        <div className="justify-self-end @min-[46rem]/storage:justify-self-start">
          <Tag tone={current ? "success" : "neutral"}>{purposes[purpose]}</Tag>
        </div>
        <div className="min-w-0">
          <BucketRegisteredUsage storage={storage} bucket={matching} />
          {capacity && <Tag tone="warning">{alertLabels.capacity}</Tag>}
        </div>
        <BucketConnection storage={storage} bucket={matching} failed={metricsFailed} />
        <div
          data-slot="storage-row-actions"
          className="col-span-2 flex flex-wrap justify-end gap-1 @min-[46rem]/storage:col-span-1"
        >
          <StorageRowAction
            label="详情"
            storageName={storage.name}
            icon={Eye}
            onOpen={(trigger) => actions.open(storage, trigger)}
          />
          {activeCandidate && actions.switchBucket && (
            <StorageRowAction
              label={rollback ? "回切至此桶" : "设为默认写入"}
              storageName={storage.name}
              icon={rollback ? Undo2 : HardDriveDownload}
              onOpen={(trigger) =>
                actions.switchBucket?.(rollback ?? { id: storage.id, name: storage.name }, trigger)
              }
            />
          )}
          {activeCandidate && actions.retire && !storage.builtin && (
            <StorageRowAction
              label="退役检查"
              storageName={storage.name}
              icon={Archive}
              onOpen={(trigger) => actions.retire?.(storage, trigger)}
            />
          )}
        </div>
      </div>
      {report}
    </li>
  );
}

function StorageRowAction({
  label,
  storageName,
  icon: Icon,
  onOpen,
}: {
  label: string;
  storageName: string;
  icon: LucideIcon;
  onOpen: (trigger: HTMLButtonElement) => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon"
            variant="ghost"
            aria-label={`${label} ${storageName}`}
            aria-haspopup="dialog"
            onClick={(event) => onOpen(event.currentTarget)}
            className="text-muted-foreground duration-120 ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:transition-none"
          />
        }
      >
        <Icon aria-hidden="true" />
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

const PROCESSING_UI = {
  published: { label: "已发布", tone: "success" },
  draft: { label: "草稿", tone: "neutral" },
  disabled: { label: "已停用", tone: "warning" },
} as const;

/**
 * 「图片处理」列：该存储上的处理服务状态（已发布 > 草稿 > 已停用），点标签去图片服务页；
 * 没有处理服务时给「启用」，跳到图片服务页并预选这个存储；本地磁盘等接不了的存储按钮禁用并写明原因。
 * 没有写权限时不给「启用」，只显示“未启用”。
 */
export function ProcessingCell({
  storage,
  processors,
  presets,
  canWrite,
}: {
  storage: StorageView;
  processors: ProcessorOption[];
  presets: ProcessorPreset[];
  canWrite: boolean;
}) {
  const { published, draft, disabled } = bindingOfStorage(storage.id, processors);
  const current = published ?? draft ?? disabled;
  if (current) {
    const ui = PROCESSING_UI[current.status];
    return (
      <Link
        to="/admin/settings/image-processor"
        className="focus-visible:ring-ring/50 inline-flex rounded-md outline-none focus-visible:ring-2"
        aria-label={`${storage.name} 的图片处理：${ui.label}，前往图片服务`}
      >
        <Tag tone={ui.tone}>{ui.label}</Tag>
      </Link>
    );
  }
  if (!canWrite) return <span className="text-muted-foreground text-xs">未启用</span>;
  const { reason } = enableTarget(storage, presets, processors);
  return (
    <ReasonTooltip reason={reason}>
      <Button
        variant="outline"
        size="xs"
        disabled={!!reason}
        nativeButton={!!reason}
        render={
          reason ? undefined : <Link to={`/admin/settings/image-processor?new=${storage.id}`} />
        }
      >
        启用
      </Button>
    </ReasonTooltip>
  );
}
