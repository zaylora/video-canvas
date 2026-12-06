import { useEffect, useState } from "react";

import { listAccountStorageInventory, type StorageInventoryItem } from "@/api/storage-inventory";
import { StorageBytes } from "@/components/storage-quota-values";
import { Button } from "@/components/ui/button";

const KIND_LABELS: Record<string, string> = { image: "图片", video: "视频", audio: "音频" };
const SOURCE_LABELS: Record<string, string> = { upload: "上传", generated: "生成" };

export function StorageInventoryList({ items }: { items: StorageInventoryItem[] }) {
  return items.length ? (
    <ul className="divide-border divide-y text-xs">
      {items.map((item, index) => (
        <li key={item.id ?? index} className="flex flex-wrap justify-between gap-2 py-2">
          <div className="min-w-0 break-all">
            {item.file_name && <p className="font-medium">{item.file_name}</p>}
            <span className="text-muted-foreground">
              {KIND_LABELS[item.kind] ?? "其他"} · {SOURCE_LABELS[item.source] ?? "其他来源"} ·{" "}
              <time dateTime={item.created_at}>
                {new Date(item.created_at).toLocaleDateString("zh-CN")}
              </time>
            </span>
          </div>
          <span className="tabular-nums">
            <StorageBytes bytes={item.byte_size} />
          </span>
        </li>
      ))}
    </ul>
  ) : (
    <p className="text-muted-foreground text-xs">没有匹配的已登记素材</p>
  );
}

export function AccountStorageInventory({ userId }: { userId: number }) {
  const [open, setOpen] = useState(false);
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer text-sm">占用最多的 30 项素材</summary>
      {open && <AccountInventoryRows userId={userId} key={userId} />}
    </details>
  );
}

function AccountInventoryRows({ userId }: { userId: number }) {
  const [attempt, setAttempt] = useState(0);
  const [items, setItems] = useState<StorageInventoryItem[] | null>();
  useEffect(() => {
    let alive = true;
    listAccountStorageInventory(userId).then(
      (rows) => alive && setItems(rows),
      () => alive && setItems(null),
    );
    return () => {
      alive = false;
    };
  }, [userId, attempt]);
  if (items) return <StorageInventoryList items={items} />;
  if (items === undefined)
    return (
      <p role="status" className="text-xs">
        正在加载素材
      </p>
    );
  return (
    <Button
      variant="link"
      size="sm"
      onClick={() => {
        setItems(undefined);
        setAttempt((value) => value + 1);
      }}
    >
      重试加载素材
    </Button>
  );
}
