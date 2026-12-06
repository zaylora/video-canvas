import { useEffect, useState } from "react";

import {
  listPersonalStorageInventory,
  type StorageInventoryFilter,
  type StorageInventoryItem,
} from "@/api/storage-inventory";
import { StorageInventoryList } from "@/components/storage-inventory-list";
import { Button } from "@/components/ui/button";

const PAGE_SIZE = 30;
const SELECT_CLASS =
  "border-input bg-background focus-visible:ring-ring/50 h-9 rounded-lg border px-2 text-sm focus-visible:ring-2";

export function PersonalStorageInventory({ revision }: { revision: number }) {
  const [kind, setKind] = useState("");
  const [source, setSource] = useState("");
  const [minimum, setMinimum] = useState("");
  return (
    <div className="mt-2 space-y-2">
      <div className="flex flex-wrap gap-2">
        <select
          className={SELECT_CLASS}
          aria-label="素材类型"
          value={kind}
          onChange={(event) => setKind(event.target.value)}
        >
          <option value="">全部类型</option>
          <option value="video">视频</option>
          <option value="image">图片</option>
          <option value="audio">音频</option>
        </select>
        <select
          className={SELECT_CLASS}
          aria-label="素材来源"
          value={source}
          onChange={(event) => setSource(event.target.value)}
        >
          <option value="">全部来源</option>
          <option value="upload">上传</option>
          <option value="generated">生成</option>
        </select>
        <select
          className={SELECT_CLASS}
          aria-label="最小文件大小"
          value={minimum}
          onChange={(event) => setMinimum(event.target.value)}
        >
          <option value="">全部大小</option>
          <option value="10485760">至少 10 MiB</option>
          <option value="104857600">至少 100 MiB</option>
        </select>
      </div>
      <PersonalInventoryRows
        key={`${kind}/${source}/${minimum}/${revision}`}
        kind={kind}
        source={source}
        minimum={minimum}
      />
    </div>
  );
}

function PersonalInventoryRows({
  kind,
  source,
  minimum,
}: {
  kind: string;
  source: string;
  minimum: string;
}) {
  const [items, setItems] = useState<StorageInventoryItem[]>([]);
  const [cursor, setCursor] = useState<StorageInventoryItem>();
  const [hasMore, setHasMore] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  useEffect(() => {
    let alive = true;
    const filter: StorageInventoryFilter = {
      kind: kind || undefined,
      source: source || undefined,
      min_bytes: minimum || undefined,
      before_id: cursor?.id,
      before_bytes: cursor?.byte_size,
    };
    listPersonalStorageInventory(filter).then(
      (rows) => {
        if (!alive) return;
        setItems((current) => (cursor ? [...current, ...rows] : rows));
        setHasMore(rows.length === PAGE_SIZE);
        setState("ready");
      },
      () => alive && setState("error"),
    );
    return () => {
      alive = false;
    };
  }, [kind, source, minimum, cursor, attempt]);
  return (
    <div aria-busy={state === "loading"} className="space-y-1">
      {(items.length > 0 || state === "ready") && <StorageInventoryList items={items} />}
      {state === "loading" && (
        <p role="status" className="text-xs">
          正在加载素材
        </p>
      )}
      {state === "error" && (
        <Button
          variant="link"
          size="sm"
          onClick={() => {
            setState("loading");
            setAttempt((value) => value + 1);
          }}
        >
          重试加载素材
        </Button>
      )}
      {state === "ready" && hasMore && (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            setState("loading");
            setCursor(items.at(-1));
          }}
        >
          加载更多
        </Button>
      )}
    </div>
  );
}
