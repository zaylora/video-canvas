import { useEffect, useState } from "react";
import { toast } from "sonner";

import { confirmLifecycleBatch, prepareLifecycleBatch } from "@/api/storage-lifecycle";
import {
  inspectCleanupDeletion,
  listCleanupDeletionTasks,
  type CleanupDeletionInspection,
  type CleanupDeletionTask,
} from "@/api/storage-reconciliation";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/admin-ui/dialog";
import { StorageBytes } from "@/components/storage-quota-values";
import { DialogSession } from "@/components/dialog-session";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

const errorNames: Record<string, string> = {
  storage_unavailable: "原存储暂不可用",
  delete_failed: "远端删除失败",
  deletion_unconfirmed: "尚未确认对象消失",
  delete_start_unconfirmed: "未能记录删除尝试",
  bucket_deletion_unverified: "无法确认存储允许永久删除",
  verification_unavailable: "原存储不支持核验",
  object_identity_unverified: "无法核对远端对象身份",
  object_missing_unverified: "远端对象缺失，缺少删除证据",
};
const versionNames: Record<string, string> = {
  local: "本地存储",
  enabled: "已启用",
  suspended: "已暂停",
  unversioned: "未启用",
};
const eventNames: Record<string, string> = {
  self_trash: "移入回收站",
  self_purge: "提交永久删除",
  restore: "恢复素材",
  delete_started: "对象已核对，开始删除",
  delete_retry: "尝试失败",
  retry_requested: "提交重试",
  deleted: "已释放空间",
};

const taskStatus = (task: CleanupDeletionTask) =>
  task.state === "deleted"
    ? "已释放"
    : task.last_error
      ? (errorNames[task.last_error] ?? task.last_error)
      : "处理中";

export function CleanupDeletionTasks({
  storages,
  writable,
  userID,
  initialAssetID = "",
}: {
  storages: { id: number; name: string }[];
  writable: boolean;
  userID?: string;
  initialAssetID?: string;
}) {
  const [assetInput, setAssetInput] = useState(initialAssetID);
  const [assetID, setAssetID] = useState(initialAssetID);
  const [storageID, setStorageID] = useState("");
  const [pages, setPages] = useState<string[]>([]);
  const [rows, setRows] = useState<CleanupDeletionTask[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [revision, setRevision] = useState(0);
  const [selected, setSelected] = useState<string>();
  const [inspectionOpen, setInspectionOpen] = useState(false);
  const before = pages.at(-1);
  const refresh = () => setRevision((value) => value + 1);
  const storageName = (id: string) =>
    storages.find((storage) => String(storage.id) === String(id))?.name || `存储 #${id}`;
  useEffect(() => {
    let active = true;
    setStatus("loading");
    void listCleanupDeletionTasks({
      user_id: userID,
      storage_id: storageID || undefined,
      asset_id: assetID || undefined,
      before,
    }).then(
      (result) => {
        if (active) {
          setRows(result ?? []);
          setStatus("ready");
        }
      },
      () => {
        if (active) setStatus("error");
      },
    );
    return () => {
      active = false;
    };
  }, [assetID, before, revision, storageID, userID]);

  return (
    <section className="bg-card grid gap-3 rounded-xl border p-4" aria-label="空间释放任务">
      <h2 className="font-semibold">空间释放任务</h2>
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          setPages([]);
          setAssetID(assetInput.trim());
          refresh();
        }}
      >
        <Input
          className="w-52"
          aria-label="素材编号"
          placeholder="输入素材编号定位任务"
          value={assetInput}
          onChange={(event) => setAssetInput(event.target.value)}
          inputMode="numeric"
          pattern="[1-9][0-9]{0,19}"
        />
        <select
          className="bg-background h-9 rounded-md border px-2 text-sm"
          aria-label="任务所属存储"
          value={storageID}
          onChange={(event) => {
            setPages([]);
            setStorageID(event.target.value);
          }}
        >
          <option value="">全部存储</option>
          {storages.map((storage) => (
            <option key={storage.id} value={storage.id}>
              {storage.name}
            </option>
          ))}
        </select>
        <Button variant="outline" size="sm" type="submit">
          查询任务
        </Button>
        {userID && <span className="text-muted-foreground text-sm">用户 #{userID}</span>}
      </form>
      {status === "loading" && (
        <p className="text-muted-foreground text-sm" role="status">
          正在读取任务…
        </p>
      )}
      {status === "error" && (
        <Button onClick={refresh} variant="outline" size="sm" className="w-fit">
          任务读取失败，重试
        </Button>
      )}
      {status === "ready" && rows.length === 0 && (
        <p className="text-muted-foreground text-sm">
          {assetID ? "未找到该删除任务" : "没有待处理的释放异常"}
        </p>
      )}
      {status === "ready" && rows.length > 0 && (
        <ul className="divide-y">
          {rows.map((task) => (
            <li className="flex flex-wrap items-center gap-3 py-3 text-sm" key={task.asset_id}>
              <div className="min-w-36 flex-1 wrap-anywhere">
                <p className="font-medium">{task.file_name || `素材 #${task.asset_id}`}</p>
                <p className="text-muted-foreground">
                  #{task.asset_id} · 用户 #{task.user_id} · {storageName(task.storage_id)} ·{" "}
                  <StorageBytes bytes={task.byte_size} />
                </p>
              </div>
              <span>{taskStatus(task)}</span>
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setSelected(task.asset_id);
                  setInspectionOpen(true);
                }}
              >
                核对任务
              </Button>
            </li>
          ))}
        </ul>
      )}
      {status === "ready" && (pages.length > 0 || rows.length === 30) && (
        <div className="flex gap-2">
          <Button
            size="sm"
            disabled={!pages.length}
            variant="outline"
            onClick={() => setPages((current) => current.slice(0, -1))}
          >
            上一页
          </Button>
          <Button
            size="sm"
            disabled={rows.length !== 30}
            variant="outline"
            onClick={() => {
              const last = rows.at(-1);
              if (last) setPages((current) => [...current, last.asset_id]);
            }}
          >
            下一页
          </Button>
        </div>
      )}
      <Dialog open={inspectionOpen} onOpenChange={setInspectionOpen}>
        <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>核对空间释放任务</DialogTitle>
            <DialogDescription>原任务 #{selected}</DialogDescription>
          </DialogHeader>
          <DialogSession open={inspectionOpen}>
            {selected && (
              <DeletionInspection
                key={selected}
                id={selected}
                writable={writable}
                storageName={storageName}
                onRetry={refresh}
              />
            )}
          </DialogSession>
        </DialogContent>
      </Dialog>
    </section>
  );
}

function DeletionInspection({
  id,
  writable,
  storageName,
  onRetry,
}: {
  id: string;
  writable: boolean;
  storageName: (id: string) => string;
  onRetry: () => void;
}) {
  const [result, setResult] = useState<CleanupDeletionInspection | null>();
  const [revision, setRevision] = useState(0);
  const [batchID, setBatchID] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [queued, setQueued] = useState(false);
  const refresh = () => setRevision((value) => value + 1);
  useEffect(() => {
    let active = true;
    void inspectCleanupDeletion(id).then(
      (next) => {
        if (active) setResult(next);
      },
      () => {
        if (active) setResult(null);
      },
    );
    return () => {
      active = false;
    };
  }, [id, revision]);

  const retry = async () => {
    setBusy(true);
    try {
      if (!batchID) {
        const batch = await prepareLifecycleBatch("retry", [id]);
        const next = batch.items?.[0];
        if (
          !next ||
          next.asset_id !== id ||
          next.attempts !== result?.task.attempts ||
          next.last_error !== result.task.last_error
        ) {
          toast.error("任务状态已变化，请重新核对");
          refresh();
          onRetry();
          return;
        }
        setBatchID(batch.id);
        return;
      }
      const { applied } = await confirmLifecycleBatch(batchID);
      if (applied === 1) {
        setQueued(true);
        toast.success("已提交原任务重试");
      } else toast.error("任务状态已变化，请重新核对");
      onRetry();
    } catch {
      toast.error("无法提交重试，请重新核对任务");
    } finally {
      if (batchID) {
        setBatchID(undefined);
        refresh();
      }
      setBusy(false);
    }
  };

  if (!result)
    return result === null ? (
      <Button onClick={refresh}>核验失败，重试</Button>
    ) : (
      <p role="status">正在核验云端版本和读取处理记录…</p>
    );
  const { task, events, versions, delete_markers: markers, version_status: versionStatus } = result;
  return (
    <>
      <div className="grid gap-2 text-sm">
        <p>
          用户 #{task.user_id} · {storageName(task.storage_id)} ·{" "}
          {task.self_service ? "用户自助" : "生命周期策略"}
        </p>
        <p>
          {taskStatus(task)} · 已尝试 {task.attempts} 次
        </p>
        <p>桶版本控制 · {versionNames[versionStatus] ?? "无法核验"}</p>
        {versionStatus !== "local" && (
          <p>
            {versions === undefined
              ? "对象版本无法核验"
              : `${versions} 个对象版本 · ${markers ?? 0} 个删除标记`}
          </p>
        )}
      </div>
      <div className="grid gap-2 text-sm">
        <h3 className="font-medium">处理记录</h3>
        <ul className="divide-y">
          {events.map((event, index) => (
            <li className="py-1.5" key={`${event.created_at}/${index}`}>
              {eventNames[event.action] ?? event.action} ·{" "}
              {event.actor_id === "0" ? "系统" : `用户 #${event.actor_id}`} ·{" "}
              <time dateTime={event.created_at}>
                {new Date(event.created_at).toLocaleString("zh-CN")}
              </time>
              {event.action === "delete_retry" &&
                event.detail &&
                ` · ${errorNames[event.detail] ?? event.detail}`}
            </li>
          ))}
        </ul>
      </div>
      <DialogFooter>
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => {
            setBatchID(undefined);
            setQueued(false);
            refresh();
          }}
        >
          重新核验
        </Button>
        {writable && task.state === "deleting" && Boolean(task.last_error) && !queued && (
          <Button disabled={busy} onClick={() => void retry()}>
            {batchID ? "确认重试原任务" : "复核重试"}
          </Button>
        )}
      </DialogFooter>
    </>
  );
}
