import { Combobox } from "@base-ui/react/combobox";
import { CheckIcon, XIcon } from "lucide-react";
import { useEffect, useId, useState } from "react";

import { listStorageOptions } from "@/api/admin/storage";
import { getUser, listUsers } from "@/api/admin/users";
import { Input } from "@/components/ui/input";
import { useDebouncedValue } from "@/hooks/use-debounced-value";

interface LookupOption {
  /** 精确的服务端标识，只用于选择和请求。 */
  value: string;
  /** 显示名称。 */
  label: string;
  /** 用于区分相似名称的邮箱或实际桶名。 */
  description?: string;
}

function Picker({
  label,
  placeholder,
  value,
  options,
  status,
  disabled,
  onSearch,
  onChange,
}: {
  label: string;
  placeholder: string;
  value: LookupOption | null;
  options: LookupOption[];
  status: string;
  disabled: boolean;
  onSearch: (query: string) => void;
  onChange: (value: LookupOption | null) => void;
}) {
  const [input, setInput] = useState<string>();
  const inputId = useId();
  return (
    <div className="grid min-w-0 gap-1.5 text-sm">
      <Combobox.Root
        disabled={disabled}
        value={value}
        inputValue={input ?? value?.label ?? ""}
        items={options}
        filter={null}
        openOnInputClick
        isItemEqualToValue={(option, selection) => option.value === selection.value}
        onInputValueChange={(text, event) => {
          if (event.reason !== "input-change" && event.reason !== "input-clear") return;
          setInput(text);
          onSearch(text.trim());
        }}
        onOpenChange={(open) => {
          if (open) return;
          setInput(undefined);
          onSearch("");
        }}
        onValueChange={(option, event) => {
          if (event.reason === "input-change") return;
          onChange(option);
          setInput(undefined);
          onSearch("");
        }}
      >
        <label htmlFor={inputId}>{label}</label>
        <Combobox.InputGroup className="relative min-w-0">
          <Combobox.Input
            render={<Input />}
            id={inputId}
            aria-label={label}
            placeholder={placeholder}
            className={value ? "pr-9" : undefined}
          />
          <Combobox.Clear
            aria-label={`清除${label}`}
            className="text-muted-foreground hover:text-foreground focus-visible:ring-ring absolute top-1/2 right-1 flex size-7 -translate-y-1/2 items-center justify-center rounded-md focus-visible:ring-2"
          >
            <XIcon className="size-4" />
          </Combobox.Clear>
        </Combobox.InputGroup>
        <Combobox.Portal>
          <Combobox.Positioner sideOffset={4} className="z-50 w-(--anchor-width)">
            <Combobox.Popup className="bg-popover text-popover-foreground max-h-(--available-height) overflow-auto rounded-lg border p-1 shadow-md">
              <Combobox.Status className="empty:hidden">
                {status && <p className="text-muted-foreground px-2.5 py-2 text-sm">{status}</p>}
              </Combobox.Status>
              <Combobox.List>
                {(option: LookupOption) => (
                  <Combobox.Item
                    key={option.value}
                    value={option}
                    className="data-highlighted:bg-accent data-highlighted:text-accent-foreground flex cursor-default items-center justify-between gap-2 rounded-md px-2.5 py-2 text-sm"
                  >
                    <span className="min-w-0 wrap-anywhere">
                      <span className="block font-medium">{option.label}</span>
                      {option.description && (
                        <span className="text-muted-foreground block text-xs">
                          {option.description}
                        </span>
                      )}
                    </span>
                    <Combobox.ItemIndicator>
                      <CheckIcon className="size-4" />
                    </Combobox.ItemIndicator>
                  </Combobox.Item>
                )}
              </Combobox.List>
            </Combobox.Popup>
          </Combobox.Positioner>
        </Combobox.Portal>
      </Combobox.Root>
    </div>
  );
}

export function useLifecycleAccount(id?: string, selected?: LookupOption | null) {
  const [resolved, setResolved] = useState<LookupOption>();
  const known = selected?.value === id ? selected : undefined;
  useEffect(() => {
    if (!id || id === "0" || known) return;
    let current = true;
    void getUser(id, { silent: true })
      .then(({ username, email }) => {
        if (current && username) setResolved({ value: id, label: username, description: email });
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [id, known]);
  return known ?? (resolved?.value === id ? resolved : undefined);
}

export function StorageAccountPicker({
  label,
  id,
  account,
  disabled,
  onChange,
}: {
  label: string;
  id?: string;
  account?: LookupOption | null;
  disabled: boolean;
  onChange: (value: LookupOption | null) => void;
}) {
  const [search, setSearch] = useState("");
  const debounced = useDebouncedValue(search);
  const [result, setResult] = useState<{ query: string; items?: LookupOption[] }>();
  useEffect(() => {
    if (!debounced || debounced !== search || disabled) return;
    let current = true;
    void listUsers(
      {
        q: debounced,
        page_size: 20,
      },
      { silent: true },
    )
      .then(({ list }) => {
        if (!current) return;
        const items = list
          .filter(({ id }) => Number.isSafeInteger(id) && id > 0)
          .map(({ id, username, email }) => ({
            value: String(id),
            label: username,
            description: email,
          }));
        setResult({ query: debounced, items });
      })
      .catch(() => {
        if (current) setResult({ query: debounced });
      });
    return () => {
      current = false;
    };
  }, [debounced, search, disabled]);

  const matches = result?.query === search ? result : undefined;
  const options = matches?.items ?? [];
  const status = !search
    ? "输入用户名或邮箱查找账号"
    : !matches
      ? "正在查找账号…"
      : !matches.items
        ? "查询失败，请关闭后重试"
        : options.length === 0
          ? "未找到匹配的账号"
          : "";

  return (
    <Picker
      label={label}
      placeholder="搜索用户名或邮箱"
      disabled={disabled}
      value={
        account ?? (id && id !== "0" ? { value: id, label: "已选账号（名称暂不可用）" } : null)
      }
      options={options}
      status={status}
      onSearch={(query) => {
        if (query !== search) setResult(undefined);
        setSearch(query);
      }}
      onChange={onChange}
    />
  );
}

export function LifecycleBucketPicker({
  storages,
  value,
  disabled,
  onChange,
}: {
  storages: readonly { id: number; name: string; bucket?: string }[];
  value?: string;
  disabled: boolean;
  onChange: (id?: string) => void;
}) {
  const [search, setSearch] = useState("");
  const [catalog, setCatalog] = useState<LookupOption[]>([]);
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">("loading");
  useEffect(() => {
    let current = true;
    void listStorageOptions()
      .then((items) => {
        if (!current) return;
        setCatalog(
          items
            .filter(({ id, name }) => Number.isSafeInteger(id) && name)
            .map(({ id, name, bucket }) => ({
              value: String(id),
              label: name,
              description: bucket,
            })),
        );
        setLoadState("ready");
      })
      .catch(() => {
        if (current) setLoadState("error");
      });
    return () => {
      current = false;
    };
  }, []);
  const all = new Map<string, LookupOption>(catalog.map((option) => [option.value, option]));
  for (const storage of storages) {
    const id = String(storage.id);
    const option = all.get(id);
    all.set(id, {
      value: id,
      label: storage.name,
      description: storage.bucket ?? option?.description,
    });
  }
  const query = search.toLowerCase();
  const options = [...all.values()].filter(
    ({ label, description }) =>
      label.toLowerCase().includes(query) || description?.toLowerCase().includes(query),
  );
  let status = "";
  if (loadState === "error") status = "桶名暂不可用，可按存储名称查找";
  else if (!options.length)
    status = loadState === "loading" ? "正在读取存储桶…" : "未找到匹配的存储桶";

  return (
    <Picker
      label="存储桶"
      placeholder="搜索存储名称或桶名"
      disabled={disabled}
      value={value ? (all.get(value) ?? { value, label: "已选存储（名称暂不可用）" }) : null}
      options={options}
      status={status}
      onSearch={setSearch}
      onChange={(option) => onChange(option?.value)}
    />
  );
}
