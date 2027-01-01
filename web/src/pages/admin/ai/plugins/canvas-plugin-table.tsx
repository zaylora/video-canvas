import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router";
import { X } from "lucide-react";
import { toast } from "sonner";
import { listPluginInstallations, operatePlugin } from "@/api/product-plugins";
import type { PluginInstallation } from "@/api/product-plugins/type";
import { PluginAuthor } from "@/product-plugins/author";
import { publishPluginChange } from "@/product-plugins/catalog";
import { DataPanel, DataPanelBody, DataPanelPagination } from "@/components/admin-ui/data-panel";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/admin-ui/dialog";
import { EmptyState, EmptyStateTitle } from "@/components/admin-ui/empty-state";
import { FilterSelect } from "@/components/admin-ui/filter-select";
import { ListSearch } from "@/components/admin-ui/list-search";
import { RowAction } from "@/components/admin-ui/row-action";
import { Tag } from "@/components/admin-ui/tag";
import { TableToolbar, TableToolbarCount } from "@/components/admin-ui/table-toolbar";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { clearListParams, withListParam } from "@/utils/admin/list-params";
import { ADMIN_PAGE_SIZE } from "../../use-admin-list";
import { CanvasPluginUpload, ManifestDetails } from "./canvas-plugin-upload";
import { canvasFilters, canvasPluginPage } from "./canvas-list";
import type { PluginPanelProps } from "./center-tabs";

/** 安装清单和写操作都要求超级管理员权限，直达地址也不发起越权请求。 */
export function CanvasPlugins(props: PluginPanelProps) {
  const { t } = useTranslation("admin");
  if (!props.canWrite)
    return (
      <EmptyState>
        <EmptyStateTitle>{t("pluginCenter.restricted")}</EmptyStateTitle>
      </EmptyState>
    );
  return <CanvasPluginTable {...props} />;
}

function CanvasPluginTable({ uploadOpen, setUploadOpen }: PluginPanelProps) {
  const { t } = useTranslation("admin");

  const [params, setParams] = useSearchParams();
  const [pageSize, setPageSize] = useState(ADMIN_PAGE_SIZE);
  const [rows, setRows] = useState<PluginInstallation[]>([]);
  const [version, setVersion] = useState(0);
  const [status, setStatus] = useState<"loading" | "error" | "missing" | "ready">("loading");
  const [busy, setBusy] = useState(false);
  const [detail, setDetail] = useState<PluginInstallation["versions"][number]>();
  const reload = () => {
    setStatus("loading");
    setVersion((n) => n + 1);
  };
  useEffect(() => {
    let cancelled = false;
    listPluginInstallations()
      .then((items) => {
        if (cancelled) return;
        if (
          (items ?? []).some(
            (row) => row.active && !row.versions?.some((v) => v.version === row.active),
          )
        ) {
          setStatus("missing");
          return;
        }
        setRows(items ?? []);
        setStatus("ready");
      })
      .catch(() => {
        if (!cancelled) setStatus("error");
      });
    return () => {
      cancelled = true;
    };
  }, [version]);

  async function toggle(row: PluginInstallation) {
    if (busy) return;
    setBusy(true);
    try {
      await operatePlugin(row, row.enabled ? "disable" : "enable");
      publishPluginChange();
      toast.success(t(row.enabled ? "productPlugins.disabled" : "productPlugins.enabled"));
    } catch {
      // 请求层已提示错误，修订冲突时同样重取最新状态。
    } finally {
      setBusy(false);
      reload();
    }
  }
  const list = canvasPluginPage(rows, params, pageSize);
  const update = (key: string, value: string) =>
    setParams((prev) => withListParam(prev, key, value), { replace: true });
  const heads = [
    t("ai.plugin"),
    t("pluginCenter.nodes"),
    t("pluginCenter.active"),
    t("pluginCenter.actions"),
    t("pluginCenter.listed"),
    t("ai.actions"),
  ];
  const filtering = !!(list.q || list.filters.node || list.filters.status);
  return (
    <>
      <DataPanel>
        <TableToolbar>
          <ListSearch
            value={list.q}
            onCommit={(value) => update("q", value)}
            placeholder={t("pluginCenter.search")}
            className="[&_input]:h-8"
          />
          <FilterSelect
            aria-label={t("pluginCenter.nodes")}
            value={list.filters.node ?? ""}
            onValueChange={(value) => update("node", value)}
            options={[
              ["", t("pluginCenter.allNodes")],

              ["image", t("pluginCenter.image")],
              ["video", t("pluginCenter.video")],
            ]}
          />
          <FilterSelect
            aria-label={t("ai.filterByStatus")}
            value={list.filters.status ?? ""}
            onValueChange={(value) => update("status", value)}
            options={[
              ["", t("screens.allStatus")],
              ["on", t("productPlugins.enabled")],
              ["off", t("productPlugins.disabled")],
            ]}
          />
          {filtering && (
            <RowAction
              onClick={() =>
                setParams((prev) => clearListParams(prev, canvasFilters), { replace: true })
              }
            >
              <X />
              {t("ai.resetFilters")}
            </RowAction>
          )}
          {status === "ready" && <TableToolbarCount shown={list.items.length} total={list.total} />}
        </TableToolbar>
        <DataPanelBody>
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                {heads.map((head, i) => (
                  <TableHead
                    key={head}
                    className={`text-muted-foreground px-3 text-xs last:text-right ${i === 1 || i === 3 ? "max-md:hidden" : ""}`}
                  >
                    {head}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {status === "loading" && (
                <TableRow>
                  <TableCell colSpan={heads.length} className="p-3">
                    <Skeleton className="h-10 w-full" />
                  </TableCell>
                </TableRow>
              )}
              {(status === "error" || status === "missing") && (
                <TableRow>
                  <TableCell colSpan={heads.length} className="text-destructive h-32 text-center">
                    {t(status === "missing" ? "pluginCenter.missing" : "screens.loadFailed")}{" "}
                    <button type="button" className="underline" onClick={reload}>
                      {t("screens.retry")}
                    </button>
                  </TableCell>
                </TableRow>
              )}
              {status === "ready" && !list.total && (
                <TableRow>
                  <TableCell
                    colSpan={heads.length}
                    className="text-muted-foreground h-32 text-center"
                  >
                    {filtering ? t("screens.noPluginMatches") : t("productPlugins.empty")}
                  </TableCell>
                </TableRow>
              )}
              {status === "ready" &&
                list.items.map(({ row, current, nodes }) => {
                  const { title, contributions } = current.manifest;
                  const actions = contributions.map((c) => c.label).join(" · ");
                  return (
                    <TableRow
                      key={row.pluginId}
                      className="cursor-pointer"
                      onClick={() => setDetail(current)}
                    >
                      <TableCell className="px-3 py-3">
                        <button
                          type="button"
                          className="inline-flex max-w-64 items-center gap-1.5 rounded text-left font-medium"
                        >
                          <span className="truncate">{title}</span>
                        </button>
                        <div className="text-muted-foreground max-w-64 truncate font-mono text-xs">
                          {row.pluginId}
                        </div>
                        <PluginAuthor
                          author={current.manifest.author}
                          compact
                          className="max-w-64 whitespace-normal"
                        />
                      </TableCell>
                      <TableCell className="px-3 py-3 max-md:hidden">
                        <div className="flex flex-wrap gap-1">
                          {nodes.map((kind) => (
                            <Tag key={kind}>{t(`pluginCenter.${kind}`)}</Tag>
                          ))}
                        </div>
                      </TableCell>
                      <TableCell className="px-3 py-3 font-mono text-xs">v{row.active}</TableCell>
                      <TableCell className="px-3 py-3 max-md:hidden">
                        <div className="flex max-w-80 items-center gap-2 text-xs">
                          <Tag tone="info" className="min-w-[6em] tabular-nums">
                            {t("pluginCenter.actionCount", { count: contributions.length })}
                          </Tag>
                          <span className="min-w-0 truncate" title={actions}>
                            {actions}
                          </span>
                        </div>
                      </TableCell>
                      <TableCell className="px-3 py-3" onClick={(event) => event.stopPropagation()}>
                        <Switch
                          checked={row.enabled}
                          disabled={busy}
                          aria-label={t("pluginCenter.listed") + " · " + title}
                          onCheckedChange={() => void toggle(row)}
                        />
                      </TableCell>
                      <TableCell className="px-3 py-3 text-right">
                        <Button variant="outline" size="sm">
                          {t("pluginCenter.details")}
                        </Button>
                      </TableCell>
                    </TableRow>
                  );
                })}
            </TableBody>
          </Table>
        </DataPanelBody>
        {status === "ready" && (
          <DataPanelPagination
            page={list.page}
            pageSize={pageSize}
            total={list.total}
            onPageChange={(page) => update("page", String(page))}
            onPageSizeChange={(size) => {
              setPageSize(size);
              update("page", "1");
            }}
          />
        )}
      </DataPanel>
      <Dialog
        open={!!detail}
        onOpenChange={(open) => {
          if (!open) setDetail(undefined);
        }}
      >
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t("pluginCenter.canvas")}</DialogTitle>
            <DialogDescription>{t("pluginCenter.preview")}</DialogDescription>
          </DialogHeader>
          {detail && <ManifestDetails manifest={detail.manifest} digest={detail.digest} />}
        </DialogContent>
      </Dialog>
      <CanvasPluginUpload
        open={uploadOpen}
        onClose={() => setUploadOpen(false)}
        onInstalled={() => {
          setParams({}, { replace: true });
          reload();
        }}
      />
    </>
  );
}
