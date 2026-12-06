import { useState, type FormEvent } from "react";

import { setStorageBudget } from "@/api/admin/storage";
import type { StorageBudget, StorageView } from "@/api/admin/storage/type.d";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/admin-ui/dialog";
import { DialogSession } from "@/components/dialog-session";
import { StorageCapacityOverview } from "@/components/storage-capacity-overview";
import { StorageBytes } from "@/components/storage-quota-values";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { isStorageVersionConflict } from "@/utils/admin/errors";

const unitBytes = { GiB: 2n ** 30n, TiB: 2n ** 40n };
type BudgetUnit = keyof typeof unitBytes;
const maxBytes = (1n << 63n) - 1n;

function budgetValue(bytes: string | null, unit: BudgetUnit) {
  if (bytes === null) return "";
  const size = BigInt(bytes);
  const divisor = unitBytes[unit];
  const remainder = size % divisor;
  if (!remainder) return String(size / divisor);
  const fraction = ((remainder * 10n ** 40n) / divisor).toString().padStart(40, "0");
  return `${size / divisor}.${fraction.replace(/0+$/, "")}`;
}

function parseBudget(value: string, unit: BudgetUnit) {
  const match = /^(\d{0,10})(?:\.(\d{1,40}))?$/.exec(value.trim());
  if (!match || (!match[1] && !match[2])) return null;
  const fraction = match[2] ?? "";
  const scale = 10n ** BigInt(fraction.length);
  const scaled = BigInt(`${match[1]}${fraction}`) * unitBytes[unit];
  const bytes = (scaled + scale / 2n) / scale;
  return bytes > 0n && bytes <= maxBytes ? String(bytes) : null;
}

function BudgetForm({
  storage,
  budget,
  saving,
  setSaving,
  onSaved,
  onConflict,
  close,
}: {
  storage: StorageView;
  budget: string | null;
  saving: boolean;
  setSaving: (saving: boolean) => void;
  onSaved: (id: number, budget: StorageBudget) => void;
  onConflict: () => void;
  close: () => void;
}) {
  const [version] = useState(storage.version);
  const [unit, setUnit] = useState<BudgetUnit>(() =>
    budget && BigInt(budget) % unitBytes.TiB === 0n ? "TiB" : "GiB",
  );
  const [value, setValue] = useState(() => budgetValue(budget, unit));
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);

  async function save(bytes: string) {
    if (saving || conflict) return;
    setSaving(true);
    setError("");
    try {
      const result = await setStorageBudget(storage.id, { version, budget_bytes: bytes });
      onSaved(storage.id, result);
      close();
    } catch (error) {
      if (isStorageVersionConflict(error)) {
        setConflict(true);
        onConflict();
        setError("存储配置已更新。请关闭后重新打开，核对最新预算。");
      } else {
        setError("保存未成功，可以重试。");
      }
    } finally {
      setSaving(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const bytes = parseBudget(value, unit);
    if (bytes !== null) void save(bytes);
    else setError("请输入有效的正数容量。");
  }

  return (
    <form className="grid gap-4" onSubmit={submit}>
      <div className="grid gap-2">
        <Label htmlFor="bucket-budget-value">容量预算</Label>
        <div className="flex gap-2">
          <Input
            id="bucket-budget-value"
            className="min-w-0 flex-1"
            inputMode="decimal"
            maxLength={51}
            value={value}
            disabled={saving || conflict}
            onChange={(event) => setValue(event.target.value)}
          />
          <select
            aria-label="容量单位"
            className="border-input bg-background focus-visible:ring-ring h-8 rounded-lg border px-2 text-sm focus-visible:ring-2"
            value={unit}
            disabled={saving || conflict}
            onChange={(event) => setUnit(event.target.value as BudgetUnit)}
          >
            <option value="GiB">GiB</option>
            <option value="TiB">TiB</option>
          </select>
        </div>
        {error && (
          <p role="alert" className="text-destructive text-sm">
            {error}
          </p>
        )}
      </div>
      <DialogFooter>
        {budget !== null && (
          <Button
            type="button"
            variant="ghost"
            disabled={saving || conflict}
            onClick={() => void save("0")}
          >
            清除预算
          </Button>
        )}
        <Button type="button" variant="outline" disabled={saving} onClick={close}>
          取消
        </Button>
        <Button type="submit" disabled={saving || conflict}>
          {saving ? "保存中…" : "保存预算"}
        </Button>
      </DialogFooter>
    </form>
  );
}

export function BucketCapacity({
  storage,
  writable,
  refresh,
  onSaved,
}: {
  storage: StorageView;
  writable: boolean;
  refresh: () => void;
  onSaved: (id: number, budget: StorageBudget) => void;
}) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const budget = storage.budget_bytes && storage.budget_bytes !== "0" ? storage.budget_bytes : null;
  const action = budget === null ? "设置容量预算" : "编辑容量预算";

  return (
    <section aria-label="存储用量" className="grid gap-4 rounded-lg border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-medium">存储用量</h3>
        <Dialog
          open={open && writable}
          onOpenChange={(next) => {
            if (!saving) setOpen(next);
          }}
        >
          {writable && (
            <DialogTrigger render={<Button variant="outline" size="sm" />}>{action}</DialogTrigger>
          )}
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{action}</DialogTitle>
              <DialogDescription>
                预算以本平台登记的素材用量为统计口径，仅用于展示。
              </DialogDescription>
            </DialogHeader>
            <DialogSession open={open && writable}>
              <BudgetForm
                storage={storage}
                budget={budget}
                saving={saving}
                setSaving={setSaving}
                onSaved={onSaved}
                onConflict={refresh}
                close={() => setOpen(false)}
              />
            </DialogSession>
          </DialogContent>
        </Dialog>
      </div>
      {storage.storage_usage ? (
        <StorageCapacityOverview usage={storage.storage_usage} budgetBytes={budget} />
      ) : (
        <div className="flex flex-wrap justify-between gap-2 text-sm">
          <p className="text-muted-foreground">用量暂不可用</p>
          <p>
            容量预算 <StorageBytes bytes={budget} fallback="未设置" />
          </p>
        </div>
      )}
    </section>
  );
}
