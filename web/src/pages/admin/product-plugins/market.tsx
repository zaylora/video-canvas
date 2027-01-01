import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { CheckCircle2, ChevronLeft, Film, ImageIcon, Search, ShieldCheck } from "lucide-react";

import { marketCatalog, type Listing } from "@/api/product-plugins/market";
import type { PluginInstallation } from "@/api/product-plugins/type";
import { PluginAuthor } from "@/product-plugins/author";
import { Segmented, SegmentedItem } from "@/components/admin-ui/segmented";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import {
  listingIsVideo,
  matchesListing,
  marketAction,
  permissionKey,
} from "@/product-plugins/market";

type Props = { rows: PluginInstallation[]; busy: boolean; pick: (item: Listing) => void };

/**
 * 目录读取与实例授权互相独立，断网时仍可切换到已安装列表。
 * 页面按 App Store 的浏览习惯排布（横幅、精选卡、分区应用列表、详情页），外壳仍是后台的清透面板。
 */
export function PluginMarket({ rows, busy, pick }: Props) {
  const { t } = useTranslation("admin");
  const [items, setItems] = useState<Listing[]>();
  const [error, setError] = useState(false);
  const [attempt, retry] = useState(0);
  const [kind, setKind] = useState("");
  const [query, search] = useState("");
  const [detail, setDetail] = useState<Listing | null>(null);
  useEffect(() => {
    let active = true;
    setError(false);
    void marketCatalog()
      .then((v) => {
        if (active) setItems(v.items ?? []);
      })
      .catch(() => {
        if (active) setError(true);
      });
    return () => {
      active = false;
    };
  }, [attempt]);
  if (error)
    return (
      <div role="alert" className="flex items-center gap-3 text-sm">
        {t("market.offline")}{" "}
        <Button variant="outline" size="sm" onClick={() => retry(attempt + 1)}>
          {t("productPlugins.retry")}
        </Button>
      </div>
    );
  if (!items) return <p role="status">{t("market.loading")}</p>;

  const actionOf = (item: Listing) =>
    marketAction(item.cents, item.version, rows.find((x) => x.pluginId === item.id)?.active);
  const nodeLabel = (item: Listing) =>
    listingIsVideo(item.node) ? t("market.videoNode") : t("market.imageNode");

  const found = items.filter((row) => matchesListing(row, query, kind));
  const filtering = query.trim() !== "" || kind !== "";
  const featured = items.slice(0, 2);
  const images = items.filter((item) => !listingIsVideo(item.node));
  const videos = items.filter((item) => listingIsVideo(item.node));

  return (
    <section className="grid gap-5">
      <div className="flex flex-wrap items-center gap-2">
        <Segmented aria-label={t("market.category")}>
          {(["", "image", "video"] as const).map((k) => (
            <SegmentedItem key={k} active={kind === k} onClick={() => setKind(k)}>
              {k === "image"
                ? t("market.imageNode")
                : k === "video"
                  ? t("market.videoNode")
                  : t("market.all")}
            </SegmentedItem>
          ))}
        </Segmented>
        <div className="relative sm:ml-auto sm:w-64">
          <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2" />
          <Input
            className="bg-chrome-hover border-chrome-border h-8 rounded-full pl-8"
            type="search"
            value={query}
            placeholder={t("market.search")}
            aria-label={t("market.search")}
            onChange={(e) => search(e.target.value)}
          />
        </div>
      </div>

      {detail ? (
        <MarketDetail
          item={detail}
          action={actionOf(detail)}
          busy={busy}
          nodeLabel={nodeLabel(detail)}
          installation={rows.find((row) => row.pluginId === detail.id)}
          onBack={() => setDetail(null)}
          onPick={pick}
        />
      ) : filtering ? (
        <MarketGrid
          items={found}
          empty={t(items.length ? "market.noMatch" : "market.empty")}
          actionOf={actionOf}
          nodeLabel={nodeLabel}
          busy={busy}
          onOpen={setDetail}
          onPick={pick}
        />
      ) : (
        <>
          <MarketHero />
          {featured.length > 0 && (
            <div className="grid gap-5 lg:grid-cols-2">
              {featured.map((item) => (
                <FeaturedCard
                  key={item.id}
                  item={item}
                  nodeLabel={nodeLabel(item)}
                  onOpen={() => setDetail(item)}
                />
              ))}
            </div>
          )}
          <MarketSection
            title={t("market.favTitle")}
            items={items}
            actionOf={actionOf}
            nodeLabel={nodeLabel}
            busy={busy}
            onOpen={setDetail}
            onPick={pick}
          />
          {images.length > 0 && (
            <MarketSection
              title={t("market.imageTitle")}
              items={images}
              actionOf={actionOf}
              nodeLabel={nodeLabel}
              busy={busy}
              onOpen={setDetail}
              onPick={pick}
            />
          )}
          {videos.length > 0 && (
            <MarketSection
              title={t("market.videoTitle")}
              items={videos}
              actionOf={actionOf}
              nodeLabel={nodeLabel}
              busy={busy}
              onOpen={setDetail}
              onPick={pick}
            />
          )}
        </>
      )}
    </section>
  );
}

/** 顶部编辑推荐横幅。 */
function MarketHero() {
  const { t } = useTranslation("admin");
  return (
    <div className="bg-chart-1/20 via-chart-2/15 to-chart-5/20 relative flex h-52 items-end overflow-hidden rounded-3xl bg-gradient-to-br p-7 [corner-shape:squircle]">
      <div className="bg-chart-1/25 absolute -top-20 right-16 size-56 rounded-full blur-2xl" />
      <div className="bg-chart-2/25 absolute -right-10 -bottom-20 size-48 rounded-full blur-2xl" />
      <div className="bg-chart-5/20 absolute top-8 right-48 size-28 rounded-full blur-xl" />
      <div className="relative max-w-md">
        <div className="text-chart-1 mb-2 text-xs font-semibold">{t("market.heroEyebrow")}</div>
        <h2 className="text-2xl font-bold tracking-tight">{t("market.heroTitle")}</h2>
        <p className="text-muted-foreground mt-2 text-sm">{t("market.heroSubtitle")}</p>
      </div>
    </div>
  );
}

/** 精选大卡片：点击打开详情。 */
function FeaturedCard({
  item,
  nodeLabel,
  onOpen,
}: {
  item: Listing;
  nodeLabel: string;
  onOpen: () => void;
}) {
  const video = listingIsVideo(item.node);
  return (
    <button
      type="button"
      data-open={item.id}
      className="bg-card/60 ring-chrome-border hover:bg-muted/40 relative flex h-52 items-center justify-between gap-4 overflow-hidden rounded-2xl p-6 text-left ring-1 transition-colors [corner-shape:squircle]"
      onClick={onOpen}
    >
      <div className="min-w-0">
        <div className="text-muted-foreground text-xs">{nodeLabel}</div>
        <h3 className="mt-1 truncate text-xl font-bold tracking-tight">{item.title}</h3>
        <p className="text-muted-foreground mt-1 truncate text-sm">
          {item.author} · v{item.version}
        </p>
      </div>
      <span
        className={cn(
          "grid size-32 shrink-0 place-items-center rounded-full ring-1 ring-inset ring-white/15",
          video
            ? "bg-gradient-to-br from-chart-5/50 to-chart-2/50"
            : "bg-gradient-to-br from-chart-4/60 to-chart-1/50",
        )}
      >
        {video ? (
          <Film className="size-12 text-white/90" />
        ) : (
          <ImageIcon className="size-12 text-white/90" />
        )}
      </span>
    </button>
  );
}

/** 分区标题 + 应用行列表。 */
function MarketSection({
  title,
  items,
  actionOf,
  nodeLabel,
  busy,
  onOpen,
  onPick,
}: {
  title: string;
  items: Listing[];
  actionOf: (item: Listing) => "active" | "paid" | "prepare";
  nodeLabel: (item: Listing) => string;
  busy: boolean;
  onOpen: (item: Listing) => void;
  onPick: (item: Listing) => void;
}) {
  return (
    <div className="grid gap-2">
      <h2 className="text-lg font-bold tracking-tight">{title}</h2>
      <MarketGrid
        items={items}
        actionOf={actionOf}
        nodeLabel={nodeLabel}
        busy={busy}
        onOpen={onOpen}
        onPick={onPick}
      />
    </div>
  );
}

/** 三列应用行：应用图标、名称、节点与作者，右侧获取胶囊。 */
function MarketGrid({
  items,
  empty,
  actionOf,
  nodeLabel,
  busy,
  onOpen,
  onPick,
}: {
  items: Listing[];
  empty?: string;
  actionOf: (item: Listing) => "active" | "paid" | "prepare";
  nodeLabel: (item: Listing) => string;
  busy: boolean;
  onOpen: (item: Listing) => void;
  onPick: (item: Listing) => void;
}) {
  const { t } = useTranslation("admin");
  if (!items.length)
    return <p className="text-muted-foreground py-14 text-center text-sm">{empty}</p>;
  return (
    <div className="grid gap-x-6 sm:grid-cols-2 xl:grid-cols-3">
      {items.map((item) => {
        const video = listingIsVideo(item.node);
        return (
          <div
            key={item.id}
            className="hover:bg-muted/30 flex items-center gap-2 rounded-xl px-2 transition-colors"
          >
            <button
              type="button"
              data-open={item.id}
              className="focus-visible:ring-ring flex min-w-0 flex-1 items-center gap-3 rounded-lg py-3 text-left outline-none focus-visible:ring-2"
              onClick={() => onOpen(item)}
            >
              <span
                className={cn(
                  "grid size-12 shrink-0 place-items-center rounded-2xl [corner-shape:squircle]",
                  video ? "bg-chart-5/15 text-chart-5" : "bg-chart-1/15 text-chart-1",
                )}
              >
                {video ? <Film className="size-6" /> : <ImageIcon className="size-6" />}
              </span>
              <span className="min-w-0">
                <span className="block truncate text-sm font-semibold">{item.title}</span>
                <span className="text-muted-foreground block truncate text-xs">
                  {nodeLabel(item)} · {item.author}
                </span>
              </span>
            </button>
            <MarketGet
              item={item}
              action={actionOf(item)}
              busy={busy}
              onPick={onPick}
              label={t("market.get")}
            />
          </div>
        );
      })}
    </div>
  );
}

/** 获取胶囊：已安装/付费显示状态，可安装时触发预检。 */
function MarketGet({
  item,
  action,
  busy,
  onPick,
  label,
  size = "sm",
}: {
  item: Listing;
  action: "active" | "paid" | "prepare";
  busy: boolean;
  onPick: (item: Listing) => void;
  label: string;
  size?: "sm" | "lg";
}) {
  const { t } = useTranslation("admin");
  const pill = cn(
    "grid place-items-center rounded-full font-bold transition-colors",
    size === "lg" ? "h-9 min-w-24 px-5 text-sm" : "h-7 min-w-16 px-3.5 text-xs",
  );
  if (action === "active")
    return (
      <span data-market-state="active" className={cn(pill, "text-muted-foreground gap-1 px-2")}>
        <CheckCircle2 className="size-3.5" />
        {t("market.active")}
      </span>
    );
  if (action === "paid")
    return (
      <span data-market-state="paid" className={cn(pill, "text-muted-foreground px-2")}>
        {t("market.paid")}
      </span>
    );
  return (
    <span className="flex shrink-0 flex-col items-center gap-0.5">
      <button
        type="button"
        data-market-get={item.id}
        disabled={busy}
        className={cn(
          pill,
          "bg-chrome-hover text-status-running hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50",
        )}
        onClick={() => onPick(item)}
      >
        {busy ? t("productPlugins.working") : label}
      </button>
      <span className="text-muted-foreground text-[11px] leading-none tabular-nums">
        {item.cents ? "¥" + (item.cents / 100).toFixed(2) : t("market.free")}
      </span>
    </span>
  );
}

/** 插件详情页：版本、权限和插件信息，可直接获取。 */
function MarketDetail({
  item,
  action,
  busy,
  nodeLabel,
  installation,
  onBack,
  onPick,
}: {
  item: Listing;
  action: "active" | "paid" | "prepare";
  busy: boolean;
  nodeLabel: string;
  /** 仅在目录项和本地安装包指向同一制品时显示包内署名。 */
  installation?: PluginInstallation;
  onBack: () => void;
  onPick: (item: Listing) => void;
}) {
  const { t } = useTranslation("admin");
  const video = listingIsVideo(item.node);
  const installed = installation?.versions.find(
    (version) => version.version === item.version && version.digest === item.digest,
  );
  const stats = [
    { label: t("market.version"), value: `v${item.version}` },
    { label: t("market.category"), value: nodeLabel },
    {
      label: t("market.price"),
      value: item.cents ? "¥" + (item.cents / 100).toFixed(2) : t("market.free"),
    },
    { label: t("market.author"), value: item.author },
  ];
  return (
    <div className="grid gap-6">
      <button
        type="button"
        className="text-status-running hover:bg-muted/40 -ml-2 inline-flex w-fit items-center gap-1 rounded-lg px-2 py-1 text-sm"
        onClick={onBack}
      >
        <ChevronLeft className="size-4" />
        {t("market.back")}
      </button>
      <div className="flex flex-wrap items-start gap-6">
        <span
          className={cn(
            "grid size-28 shrink-0 place-items-center rounded-3xl [corner-shape:squircle]",
            video ? "bg-chart-5/15 text-chart-5" : "bg-chart-1/15 text-chart-1",
          )}
        >
          {video ? <Film className="size-14" /> : <ImageIcon className="size-14" />}
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-status-running text-xs font-semibold">{nodeLabel}</div>
          <h2 className="mt-0.5 text-2xl font-bold tracking-tight">{item.title}</h2>
          <p className="text-muted-foreground mt-1.5 text-sm">
            v{item.version}
            {action === "active" ? ` · ${t("market.active")}` : ""}
          </p>
          {installed && <PluginAuthor author={installed.manifest.author} className="mt-1" />}
        </div>
        <MarketGet
          item={item}
          action={action}
          busy={busy}
          onPick={onPick}
          label={t("market.get")}
          size="lg"
        />
      </div>
      <div className="divide-border border-border grid grid-cols-2 divide-x border-y md:grid-cols-4">
        {stats.map((stat) => (
          <div key={stat.label} className="px-3 py-3 text-center">
            <div className="text-muted-foreground text-[11px]">{stat.label}</div>
            <div className="mt-0.5 text-sm font-semibold tabular-nums">{stat.value}</div>
          </div>
        ))}
      </div>
      <section className="grid gap-2">
        <h3 className="text-sm font-semibold">{t("market.permissions")}</h3>
        <div className="flex flex-wrap gap-2">
          {item.permissions.map((permission) => {
            const key = permissionKey(permission);
            return (
              <span
                key={permission}
                className="bg-chrome-hover ring-chrome-border inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-xs ring-1"
              >
                <ShieldCheck className="text-status-success size-3.5" />
                {key ? t(key) : permission}
              </span>
            );
          })}
        </div>
      </section>
      <section className="grid gap-2">
        <h3 className="text-sm font-semibold">{t("market.info")}</h3>
        <dl className="bg-chrome-hover ring-chrome-border grid gap-1.5 rounded-2xl p-4 text-xs ring-1 [corner-shape:squircle]">
          <div className="flex gap-3">
            <dt className="text-muted-foreground w-20 shrink-0">{t("market.pluginId")}</dt>
            <dd className="min-w-0 font-mono break-all">{item.id}</dd>
          </div>
          <div className="flex gap-3">
            <dt className="text-muted-foreground w-20 shrink-0">{t("market.version")}</dt>
            <dd className="tabular-nums">{item.version}</dd>
          </div>
          <div className="flex gap-3">
            <dt className="text-muted-foreground w-20 shrink-0">{t("market.digest")}</dt>
            <dd className="min-w-0 font-mono break-all">{item.digest}</dd>
          </div>
        </dl>
      </section>
    </div>
  );
}
