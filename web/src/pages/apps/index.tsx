import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router";
import { Search, X } from "lucide-react";
import { readApps, type AppListing } from "@/api/product-plugins/apps";
import { Segmented } from "@/components/home/segmented";
import { ChromeButton, ChromePill } from "@/components/canvas/chrome/chrome";
import { EmptyMark } from "@/components/home/empty-mark";
import { Skeleton } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import { MarketCard } from "./market-card";
import { publishPluginChange } from "@/product-plugins/catalog";

const grid = "grid grid-cols-1 gap-4 @min-[52rem]:grid-cols-2";
const nodes = ["allNodes", "image", "video"] as const;
type NodeFilter = (typeof nodes)[number];

/** 同时支持实例贡献清单和按账号分发的应用目录。 */
export default function Apps() {
  const { t } = useTranslation("home");
  const [items, setItems] = useState<AppListing[]>([]);
  const [catalog, setCatalog] = useState(false);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [scope, setScope] = useState<"all" | "mine">("all");
  const [node, setNode] = useState<NodeFilter>("allNodes");
  const search = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [params, setParams] = useSearchParams();
  const shared = params.get("app");
  function clearShared() {
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete("app");
        return next;
      },
      { replace: true },
    );
  }
  const requests = useRef({ latest: 0 });
  const refresh = useCallback(async () => {
    const request = ++requests.current.latest;
    try {
      const result = await readApps();
      if (request === requests.current.latest) {
        setItems(result.items);
        setCatalog(result.catalog);
        if (!result.catalog) setScope("all");
        setStatus("ready");
      }
    } catch {
      if (request === requests.current.latest) {
        setItems([]);
        setStatus("error");
      }
    }
  }, []);
  const changes = useRef<BroadcastChannel | null>(null);
  function publishChange() {
    /** 发送端不会接收自己的广播。本页直接刷新，其他窗口照常接收通知。 */
    if (changes.current) changes.current.postMessage("changed");
    /** 请求完成前用户可能已离开页面，此时仍要通知已打开的画布。 */
    else publishPluginChange();
  }
  useEffect(() => {
    const sequence = requests.current;
    const channel =
      typeof BroadcastChannel === "function"
        ? new BroadcastChannel("canvas-product-plugins")
        : null;
    changes.current = channel;
    if (channel) channel.onmessage = refresh;
    /** 严格模式会先卸载再重挂。只在当前订阅仍生效时发起首个请求。 */
    const initial = sequence.latest;
    queueMicrotask(() => {
      if (sequence.latest === initial) void refresh();
    });
    window.addEventListener("focus", refresh);
    return () => {
      sequence.latest++;
      changes.current = null;
      channel?.close();
      window.removeEventListener("focus", refresh);
    };
  }, [refresh]);
  const term = query.trim().toLowerCase();
  const visible = items.filter(
    ({ manifest: m, added, personal }) =>
      (!shared || m.pluginId === shared) &&
      (scope === "all" || (personal && added)) &&
      (node === "allNodes" || node === (m.sdkVersion === 2 ? "video" : "image")) &&
      [m.title, m.pluginId, ...m.contributions.flatMap((c) => [c.label, c.actionId])].some(
        (value) => value.toLowerCase().includes(term),
      ),
  );
  const total = visible.length;
  const filtered = Boolean(term || node !== "allNodes");
  function resetFilters() {
    if (shared) clearShared();
    setNode("allNodes");
    setQuery("");
    setScope("all");
  }
  return (
    <div className="@container mx-auto w-full min-w-0 max-w-320 px-4 pb-24 md:px-10">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-4 pt-3 md:pt-5">
        <h1 className="text-[28px] font-semibold tracking-[-0.025em] md:text-[34px]">
          {t("nav.explore")}
        </h1>
        {catalog && (
          <Segmented<"all" | "mine">
            variant="chrome"
            size="md"
            label={t("apps.scope")}
            value={scope}
            options={[
              { value: "all", label: t("apps.all") },
              { value: "mine", label: t("apps.mine") },
            ]}
            onChange={(value) => {
              if (shared) clearShared();
              setScope(value);
            }}
          />
        )}
        <div className="relative w-full @min-[43rem]:ml-auto @min-[43rem]:w-72">
          <Search
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-4 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            ref={search}
            className="h-10 rounded-full border-chrome-border bg-chrome-hover px-10 dark:bg-chrome-hover"
            value={query}
            aria-label={t("apps.search")}
            placeholder={t("apps.search")}
            onChange={(e) => {
              if (shared) clearShared();
              setQuery(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape" && !e.nativeEvent.isComposing) setQuery("");
            }}
          />
          {query && (
            <ChromeButton
              className="absolute top-1 right-1"
              aria-label={t("apps.clearSearch")}
              onClick={() => {
                setQuery("");
                search.current?.focus();
              }}
            >
              <X />
            </ChromeButton>
          )}
        </div>
      </div>
      <div className="mt-8 mb-5 flex flex-wrap items-center gap-3">
        <Segmented<NodeFilter>
          label={t("apps.nodes")}
          variant="chrome"
          value={node}
          className="max-w-full overflow-x-auto [&_button]:px-3 max-sm:[&_button]:px-2"
          onChange={(next) => {
            if (shared) clearShared();
            setNode(next);
          }}
          options={nodes.map((value) => ({ value, label: t(`apps.${value}`) }))}
        />
        {status === "ready" && (
          <span role="status" className="ml-auto text-[13px] text-muted-foreground tabular-nums">
            {t("apps.count", { count: total })}
          </span>
        )}
      </div>
      {shared && status === "ready" && total > 0 && (
        <ChromePill className="mb-4 w-fit shadow-sm">
          <ChromeButton onClick={resetFilters}>
            <X />
            {t("apps.showAll")}
          </ChromeButton>
        </ChromePill>
      )}
      {status === "ready" && total > 0 && (
        <div className={grid}>
          {visible.map((item) => (
            <MarketCard
              key={[
                item.manifest.pluginId,
                item.digest,
                item.revision,
                item.added,
                item.personal,
                catalog,
              ].join("/")}
              item={item}
              catalog={catalog}
              refresh={refresh}
              publishChange={publishChange}
            />
          ))}
        </div>
      )}
      {status === "loading" ? (
        <div className={grid} role="status" aria-label={t("apps.loading")}>
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-48 rounded-2xl motion-reduce:animate-none" />
          ))}
        </div>
      ) : status === "ready" && total > 0 ? null : (
        <EmptyMark
          title={
            status === "error"
              ? t("apps.error")
              : shared
                ? t("apps.unavailable")
                : scope === "mine" && !filtered
                  ? t("apps.noMine")
                  : t("apps.empty")
          }
          hint={
            <ChromePill className="mt-3 shadow-sm">
              <ChromeButton
                onClick={() => {
                  if (status === "error") void refresh();
                  else if (shared || filtered) resetFilters();
                  else if (scope === "mine") setScope("all");
                  else void refresh();
                }}
              >
                {status === "error"
                  ? t("apps.retry")
                  : shared
                    ? t("apps.showAll")
                    : filtered
                      ? t("apps.clear")
                      : scope === "mine"
                        ? t("apps.all")
                        : t("apps.retry")}
              </ChromeButton>
            </ChromePill>
          }
        />
      )}
    </div>
  );
}
