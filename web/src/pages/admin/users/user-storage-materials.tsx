import { useCallback, useRef, useState, type FormEvent } from "react";
import { toast } from "sonner";

import {
  listAccountStorageMaterials,
  type AccountStorageMaterial,
  type StorageInventoryFilter,
} from "@/api/storage-inventory";
import { removeStorageHold, setStorageHold } from "@/api/storage-reconciliation";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/admin-ui/dialog";
import { StorageBytes } from "@/components/storage-quota-values";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { quotaBytes } from "@/utils/storage/quota";

import { checkReasons, lifecycleTime } from "../storage/lifecycle-values";
import {
  AccountReconciliationLink,
  StoragePageControls,
  useStorageRequest,
} from "./user-storage-page-state";

export const materialKinds: Record<string, string> = {
  image: "图片",
  video: "视频",
  audio: "音频",
  text: "文本",
  other: "其他素材",
};
const sources: Record<string, string> = { upload: "上传原件", generated: "生成素材" };
const materialStates: Record<AccountStorageMaterial["state"], string> = {
  eligible: "可清理",
  protected: "受保护",
  trashed: "在回收站",
  deleting: "删除中",
  failed: "需处理",
};
type Filter = StorageInventoryFilter & { state?: string };
type Cursor = { before_bytes: string; before_id: string };

function MaterialSelect({
  label,
  name,
  options,
}: {
  label: string;
  name: string;
  options: Record<string, string>;
}) {
  return (
    <label className="grid gap-1 text-sm">
      {label}
      <select name={name} className="border-input bg-background h-8 rounded-md border px-2">
        <option value="">全部</option>
        {Object.entries(options).map(([value, title]) => (
          <option value={value} key={value}>
            {title}
          </option>
        ))}
      </select>
    </label>
  );
}

export function UserStorageMaterials({ userId, writable }: { userId: number; writable: boolean }) {
  const [filter, setFilter] = useState<Filter>({});
  const [cursors, setCursors] = useState<Cursor[]>([]);
  const [selected, setSelected] = useState<AccountStorageMaterial>();
  const [detailOpen, setDetailOpen] = useState(false);
  const [filterError, setFilterError] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const cursor = cursors.at(-1);
  const load = useCallback(
    () => listAccountStorageMaterials(userId, { ...filter, ...cursor }),
    [userId, filter, cursor],
  );
  const result = useStorageRequest(load);

  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      const value = (name: string) => String(form.get(name) ?? "") || undefined;
      setFilter({
        kind: value("kind"),
        source: value("source"),
        state: value("state"),
        min_bytes: quotaBytes(value("size") ?? "") ?? undefined,
      });
      setCursors([]);
      setFilterError("");
    } catch {
      setFilterError("请输入有效的文件大小（GiB）。");
    }
  }

  return (
    <section
      className="bg-card mt-3 grid gap-4 rounded-xl border p-4 sm:p-5"
      aria-labelledby="user-materials-heading"
    >
      <div className="grid gap-1">
        <h2
          id="user-materials-heading"
          ref={heading}
          tabIndex={-1}
          className="font-semibold outline-none"
        >
          素材占用
        </h2>
        <p className="text-muted-foreground text-sm">
          按大小排序。清单仅展示容量和清理状态，隐藏文件名和内容。
        </p>
      </div>
      <form className="flex flex-wrap items-end gap-2" onSubmit={apply}>
        <MaterialSelect label="类型" name="kind" options={materialKinds} />
        <MaterialSelect label="来源" name="source" options={sources} />
        <MaterialSelect label="清理状态" name="state" options={materialStates} />
        <label className="grid gap-1 text-sm">
          最小大小（GiB）
          <Input name="size" inputMode="decimal" className="w-32" />
        </label>
        <Button type="submit" variant="outline" size="sm">
          筛选
        </Button>
        <Button
          type="reset"
          variant="ghost"
          size="sm"
          onClick={() => {
            setFilter({});
            setCursors([]);
            setFilterError("");
          }}
        >
          重置
        </Button>
      </form>
      {filterError && (
        <p role="alert" className="text-destructive text-sm">
          {filterError}
        </p>
      )}
      {result.error ? (
        <Button className="w-fit" variant="outline" onClick={result.refresh}>
          清单读取失败，重试
        </Button>
      ) : !result.data ? (
        <p role="status" className="text-muted-foreground text-sm">
          正在读取素材…
        </p>
      ) : result.data.items.length === 0 ? (
        <p className="text-muted-foreground text-sm">没有符合条件的素材。</p>
      ) : (
        <ul className="divide-y">
          {result.data.items.map((item) => (
            <li className="flex flex-wrap items-center gap-2 py-3 text-sm" key={item.asset_id}>
              <div className="min-w-36 flex-1 wrap-anywhere">
                <p className="font-medium">
                  {materialKinds[item.kind] ?? "素材"} · <MaterialSize bytes={item.byte_size} />
                </p>
                <p className="text-muted-foreground">
                  {sources[item.source] ?? "其他来源"} · {item.storage_name || "存储位置待核实"}
                </p>
              </div>
              <span className="text-muted-foreground">{materialStates[item.state]}</span>
              <Button
                variant="outline"
                size="sm"
                onClick={(event) => {
                  trigger.current = event.currentTarget;
                  setSelected(item);
                  setDetailOpen(true);
                }}
              >
                查看详情
              </Button>
            </li>
          ))}
        </ul>
      )}
      {(cursors.length > 0 || result.data?.has_more) && (
        <StoragePageControls
          page={cursors.length + 1}
          hasMore={Boolean(result.data?.has_more)}
          onPrev={() => setCursors((value) => value.slice(0, -1))}
          onNext={() => {
            const last = result.data?.items.at(-1);
            if (last)
              setCursors((value) => [
                ...value,
                { before_bytes: last.byte_size, before_id: last.asset_id },
              ]);
          }}
        />
      )}
      <Dialog open={detailOpen} onOpenChange={setDetailOpen}>
        <DialogContent
          className="max-h-[85dvh] overflow-y-auto sm:max-w-lg"
          finalFocus={() => (trigger.current?.isConnected ? trigger.current : heading.current)}
        >
          {selected && (
            <MaterialDetail
              key={`${selected.asset_id}:${detailOpen}`}
              item={selected}
              userId={userId}
              writable={writable}
              onChanged={() => {
                setDetailOpen(false);
                trigger.current = null;
                result.refresh();
              }}
            />
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}

function MaterialSize({ bytes }: { bytes: string }) {
  return <StorageBytes bytes={bytes === "0" ? null : bytes} fallback="大小待核实" />;
}

function MaterialDetail({
  item,
  userId,
  writable,
  onChanged,
}: {
  item: AccountStorageMaterial;
  userId: number;
  writable: boolean;
  onChanged: () => void;
}) {
  const [review, setReview] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const held = item.reason === "held";
  const canChange = writable && (item.state === "eligible" || (item.state === "protected" && held));
  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy || !canChange || (!held && !reason.trim())) return;
    setBusy(true);
    try {
      if (held) await removeStorageHold(item.asset_id);
      else await setStorageHold(item.asset_id, reason.trim());
      toast.success(held ? "已解除保护" : "已设置保护");
      onChanged();
    } catch {
      toast.error("未能保存保护状态，请刷新后重试");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {review
            ? held
              ? "确认解除保护"
              : "确认设置保护"
            : `${materialKinds[item.kind] ?? "素材"}详情`}
        </DialogTitle>
        <DialogDescription>
          {item.storage_name || "存储位置待核实"} · <MaterialSize bytes={item.byte_size} />
        </DialogDescription>
      </DialogHeader>
      <p>
        {materialStates[item.state]} ·{" "}
        {item.reason === "project_recovery"
          ? "项目恢复期内保留"
          : (checkReasons[item.reason] ?? "当前状态待核实")}
      </p>
      <p className="text-muted-foreground">登记于 {lifecycleTime(item.created_at)}</p>
      <details>
        <summary className="cursor-pointer">排查详情</summary>
        <p>素材编号 {item.asset_id}</p>
      </details>
      {review ? (
        <form className="grid gap-3" onSubmit={(event) => void save(event)}>
          <p>
            {held
              ? "解除后，系统将按当前引用和清理规则重新判断。"
              : "素材将继续占用空间。用户可以看到保护原因。"}
          </p>
          {!held && (
            <label className="grid gap-1">
              保护原因
              <Input
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                maxLength={200}
                required
              />
            </label>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => setReview(false)}
            >
              返回详情
            </Button>
            <Button type="submit" disabled={busy || (!held && !reason.trim())}>
              {held ? "确认解除" : "确认保护"}
            </Button>
          </DialogFooter>
        </form>
      ) : (
        <DialogFooter>
          {(item.state === "deleting" || item.state === "failed") && (
            <AccountReconciliationLink userId={userId} assetId={item.asset_id} />
          )}
          {canChange && (
            <Button onClick={() => setReview(true)}>{held ? "解除保护" : "设置保护"}</Button>
          )}
        </DialogFooter>
      )}
    </>
  );
}
