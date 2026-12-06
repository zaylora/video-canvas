import { useAdminConfigChanged } from "@/hooks/use-admin-config-changed";
import { ArrowLeft, CircleHelpIcon } from "lucide-react";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Link, useBeforeUnload, useBlocker, useLocation, useSearchParams } from "react-router";
import { toast } from "sonner";

import { checkStorage, getStorage } from "@/api/admin/storage";
import type { StorageBudget, StorageView } from "@/api/admin/storage/type.d";
import type { UserStorageFilter } from "@/api/admin/users/type.d";
import { ConfirmDialog } from "@/components/admin-ui/confirm-dialog";
import { PageHeader, PageHeaderHeading, PageHeaderTitle } from "@/components/admin-ui/page-header";
import { DataPage } from "@/components/admin-ui/data-panel";
import { Button } from "@/components/ui/button";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { Tag } from "@/components/admin-ui/tag";
import { useAdminStore } from "@/store/admin";
import { canManageInfra } from "@/utils/admin/role";
import { probeSummary } from "@/utils/admin/storage-probe";

import { ReadOnlyNotice } from "../shared";
import { BucketDetail } from "./bucket-detail";
import { useBucketOverview } from "./bucket-operations-panel";
import { BucketRetireDialog } from "./bucket-retire-dialog";
import { BucketSwitchDialog, type BucketSwitchTarget } from "./bucket-switch-dialog";
import { LifecycleDialog, type LifecyclePosition } from "./lifecycle-dialog";
import { QuotaPolicyDialog } from "./quota-policy-dialog";
import { SecretDialog } from "./secret-dialog";
import { StorageDialog, type StorageDialogTarget } from "./storage-dialog";
import { StorageGuide } from "./storage-guide";
import { StorageOverview } from "./storage-overview";
import { StorageServices } from "./storage-services";
import { StorageReconciliation } from "./reconciliation";
import { CleanupDeletionTasks } from "./deletion-tasks";
import { useStorageProcessing } from "./use-storage-processing";
import { useStorages } from "./use-storages";

const workspaceTitles = new Map([
  ["buckets", "存储服务"],
  ["quota", "配额策略"],
  ["lifecycle", "清理规则"],
  ["reconciliation", "空间释放与核对"],
]);
const queueStates = ["failed", "trashed", "deleting", "deleted", "restored", "kept", "notified"];
const MIN_WORKSPACE_WIDTH = 480;
const MIN_GUIDE_WIDTH = 300;
const SIDE_BY_SIDE_WIDTH = 840;

export default function StoragePage() {
  const role = useAdminStore((state) => state.role);
  const canWrite = canManageInfra(role);
  const [params, setParams] = useSearchParams();
  const { state: locationState } = useLocation() as {
    state: {
      storagePosition?: LifecyclePosition;
      overviewReturnAccount?: UserStorageFilter;
      accountStorageSearch?: string;
      accountStorageState?: unknown;
    } | null;
  };
  const [quotaDirty, setQuotaDirty] = useState(false);
  const requestedSection = params.get("section") ?? "";
  const section = workspaceTitles.has(requestedSection) ? requestedSection : "overview";
  const bucketView = params.get("bucketView");
  const list = useStorages(section === "buckets");
  const processing = useStorageProcessing();
  const { items: storages, presets, state: status, reload, defaultStorage: current } = list;
  const workspaceHeading = useRef<HTMLHeadingElement>(null);
  const previousSection = useRef(section);
  useLayoutEffect(() => {
    const bucketDeepLink =
      section === "buckets" && (bucketView === "instances" || bucketView === "usage");
    if (!bucketDeepLink && section !== "overview" && section !== previousSection.current) {
      workspaceHeading.current?.focus({ preventScroll: true });
    }
    previousSection.current = section;
  }, [section, bucketView]);
  const [guideOpen, setGuideOpen] = useState(false);
  const [stacked, setStacked] = useState(false);
  const guideId = useId();
  const guideTrigger = useRef<HTMLButtonElement>(null);
  const splitGroup = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const group = splitGroup.current;
    if (!group) return;
    const measure = () => setStacked(group.offsetWidth < SIDE_BY_SIDE_WIDTH);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(group);
    return () => observer.disconnect();
  }, []);
  const closeGuide = () => {
    setGuideOpen(false);
    guideTrigger.current?.focus({ preventScroll: true });
  };
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      section === "quota" &&
      quotaDirty &&
      (currentLocation.pathname !== nextLocation.pathname ||
        new URLSearchParams(nextLocation.search).get("section") !== "quota"),
  );
  useBeforeUnload(
    useCallback(
      (event) => {
        if (quotaDirty) event.preventDefault();
      },
      [quotaDirty],
    ),
  );
  const changeView = (key: string, value: string) =>
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      if (value) next.set(key, value);
      else next.delete(key);
      return next;
    });
  const [visitedLifecycle, setVisitedLifecycle] = useState(section === "lifecycle");
  useEffect(() => {
    if (section === "lifecycle") setVisitedLifecycle(true);
    if (section !== "quota") setQuotaDirty(false);
  }, [section]);
  const quotaView = params.get("quotaView");
  const quotaTab =
    quotaView === "history" || (quotaView === "audit" && canWrite) ? quotaView : "edit";
  const lifecycleView = params.get("lifecycleView");
  const lifecycleTab =
    lifecycleView === "preview" || lifecycleView === "rules" ? lifecycleView : "items";
  const selectedQueueState = params.get("queueState") ?? "";
  const queueState = queueStates.includes(selectedQueueState) ? selectedQueueState : "";
  const usersLink = (filters: Record<string, string> = {}) =>
    `/admin/users?${new URLSearchParams({ storageBack: params.toString(), ...filters })}`;

  function openView(section: string, views: Record<string, string>) {
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      next.set("section", section);
      for (const [key, value] of Object.entries(views)) {
        if (value) next.set(key, value);
        else next.delete(key);
      }
      return next;
    });
  }

  const [reportRequest, setReportRequest] = useState(0);
  const openSwitchProgress = () => {
    setReportRequest((request) => request + 1);
    const fromRetired = list.filters.purpose === "retired";
    openView("buckets", {
      bucketView: "instances",
      ...(fromRetired && { purpose: "", q: "", page: "", provider: "" }),
    });
  };
  const openFailureQueue = () =>
    openView("reconciliation", { reconcileAsset: "", reconcileUser: "" });
  const [target, setTarget] = useState<StorageDialogTarget | null>(null);
  const [secretTarget, setSecretTarget] = useState<StorageView | null>(null);
  const [detail, setDetail] = useState<{ id: number; storage?: StorageView } | null>(null);
  const detailTrigger = useRef<HTMLButtonElement | null>(null);
  const leavingForReport = useRef(false);
  const [detailTab, setDetailTab] = useState("summary");
  const [detailError, setDetailError] = useState(false);
  const [switchTarget, setSwitchTarget] = useState<BucketSwitchTarget | null>(null);
  const [retireTarget, setRetireTarget] = useState<StorageView | null>(null);
  const operationTrigger = useRef<HTMLButtonElement | null>(null);
  const operationExit = useRef<"report" | "list" | null>(null);
  const operationFinalFocus = () => {
    if (operationExit.current === "report") return false;
    if (operationExit.current !== "list" && operationTrigger.current?.isConnected) {
      return operationTrigger.current;
    }
    return workspaceHeading.current ?? true;
  };
  const [operationsRevision, setOperationsRevision] = useState(0);
  const metrics = useBucketOverview(operationsRevision);
  const refresh = useCallback(() => {
    setOperationsRevision((value) => value + 1);
    void reload();
  }, [reload]);
  useAdminConfigChanged("storage", refresh);
  const detailId = detail?.id;
  const detailBucket = metrics.overview?.buckets.find((bucket) => bucket.storage_id === detailId);
  const matchingDetailBucket =
    !detail?.storage || detailBucket?.version === detail.storage.version ? detailBucket : undefined;
  const detailIsCurrent =
    detailId !== undefined && detailId === current?.id && detail?.storage?.is_default;
  useEffect(() => {
    if (detailId === undefined) return;
    let active = true;
    void getStorage(detailId).then(
      (storage) => {
        if (active) {
          setDetailError(false);
          setDetail((previous) => {
            if (previous?.id !== detailId) return previous;
            if (previous.storage && previous.storage.version > storage.version) return previous;
            return { id: detailId, storage };
          });
        }
      },
      () => {
        if (active) setDetailError(true);
      },
    );
    return () => {
      active = false;
    };
  }, [detailId, operationsRevision]);

  function openDetail(id: number, tab: string, storage?: StorageView, trigger?: HTMLButtonElement) {
    detailTrigger.current = trigger ?? null;
    leavingForReport.current = false;
    setDetailError(false);
    setDetailTab(tab);
    setDetail({ id, storage });
  }

  function updateStorageView(view: StorageView) {
    list.patchItems((rows) => rows.map((row) => (row.id === view.id ? view : row)));
    setDetail((previous) => (previous?.id === view.id ? { id: view.id, storage: view } : previous));
    setTarget((previous) =>
      previous?.kind === "edit" && previous.id === view.id
        ? {
            ...previous,
            view: { ...view, locked: previous.view.locked || view.locked || view.is_default },
          }
        : previous,
    );
    refresh();
  }

  function onBudgetSaved(id: number, budget: StorageBudget) {
    setDetail((previous) => {
      const storage = previous?.storage;
      return previous?.id === id && storage && storage.version <= budget.version
        ? { id, storage: { ...storage, ...budget } }
        : previous;
    });
    refresh();
  }
  /** 正在测试或做删除预检的存储，对应行的按钮转圈并禁用 */
  const [busyId, setBusyId] = useState<number | null>(null);

  const check = useCallback(
    async (storage: StorageView) => {
      setBusyId(storage.id);
      try {
        const result = await checkStorage(storage.id);
        const summary = probeSummary(result);
        if (result.ok) toast.success(`「${storage.name}」测试通过`);
        else toast.error(`「${storage.name}」测试未通过：${summary.text}`);
        refresh();
      } catch {
        // 请求失败的全局 toast 已弹，行上的按钮在 finally 里恢复
      } finally {
        setBusyId(null);
      }
    },
    [refresh],
  );

  const workspace = (
    <DataPage className="@container/storage w-full min-w-0">
      <PageHeader>
        <PageHeaderHeading className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <PageHeaderTitle>存储管理</PageHeaderTitle>
            <Button
              ref={guideTrigger}
              variant={guideOpen ? "secondary" : "outline"}
              size="sm"
              aria-expanded={guideOpen}
              aria-controls={guideOpen ? guideId : undefined}
              onClick={() => setGuideOpen((open) => !open)}
            >
              <CircleHelpIcon /> 使用说明
            </Button>
          </div>
          {current && section !== "overview" && section !== "buckets" && (
            <Tag tone="info" className="max-w-full whitespace-normal wrap-anywhere">
              当前写入 · {current.name}
            </Tag>
          )}
        </PageHeaderHeading>
        {section === "reconciliation" && locationState?.accountStorageSearch && (
          <Button
            nativeButton={false}
            variant="outline"
            size="sm"
            render={
              <Link
                to={{ pathname: "/admin/users", search: locationState.accountStorageSearch }}
                state={locationState.accountStorageState}
              />
            }
          >
            返回账号存储
          </Button>
        )}
      </PageHeader>
      <BucketSwitchDialog
        target={switchTarget}
        finalFocus={operationFinalFocus}
        onClose={() => setSwitchTarget(null)}
        onChanged={refresh}
        onCommitted={() => {
          operationExit.current = "report";
          openSwitchProgress();
        }}
      />
      <BucketRetireDialog
        target={retireTarget}
        finalFocus={operationFinalFocus}
        onClose={(committed) => {
          if (committed) operationExit.current = "list";
          setRetireTarget(null);
        }}
        onChanged={refresh}
      />

      {!canWrite && <ReadOnlyNotice className="mb-4" what="新建、编辑、测试、切换默认和退役存储" />}

      {section !== "overview" && (
        <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2">
          <Button size="sm" variant="outline" onClick={() => setParams({})}>
            <ArrowLeft /> 返回存储概览
          </Button>
          <h2 ref={workspaceHeading} tabIndex={-1} className="text-base font-semibold">
            {workspaceTitles.get(section)}
          </h2>
        </div>
      )}
      <div hidden={section !== "overview"}>
        <StorageOverview
          active={section === "overview"}
          revision={operationsRevision}
          current={current}
          presets={presets}
          currentLoading={status === "loading" || list.refreshing}
          currentFailed={status === "error"}
          metrics={metrics}
          refresh={refresh}
          openBucket={(id, tab, trigger, storage) => openDetail(id, tab, storage, trigger)}
          openBuckets={() =>
            openView("buckets", {
              bucketView: "",
              q: "",
              provider: "",
              purpose: "",
              page: "",
            })
          }
          openSwitchProgress={openSwitchProgress}
          openFailureQueue={openFailureQueue}
          openRules={() => openView("lifecycle", { lifecycleView: "rules" })}
          openQuota={() => openView("quota", { quotaView: "edit" })}
          usersLink={usersLink}
          returnAccount={locationState?.overviewReturnAccount}
        />
      </div>
      {section === "buckets" && (
        <StorageServices
          list={list}
          metrics={metrics}
          intent={bucketView}
          reportRequest={reportRequest}
          canWrite={canWrite}
          refresh={refresh}
          create={() => setTarget({ kind: "new" })}
          actions={{
            open: (storage, trigger) => openDetail(storage.id, "summary", storage, trigger),
            switchBucket: canWrite
              ? (next, trigger) => {
                  operationTrigger.current = trigger;
                  operationExit.current = null;
                  setSwitchTarget(next);
                }
              : undefined,
            retire: canWrite
              ? (storage, trigger) => {
                  operationTrigger.current = trigger;
                  operationExit.current = null;
                  setRetireTarget(storage);
                }
              : undefined,
          }}
        />
      )}
      {section === "quota" && (
        <QuotaPolicyDialog
          open
          writable={canWrite}
          view={quotaTab}
          onDirtyChange={setQuotaDirty}
          onViewChange={(value) => changeView("quotaView", value)}
          usersLink={usersLink({ sort: "storage_used" })}
        />
      )}
      {(section === "lifecycle" || visitedLifecycle) && (
        <div hidden={section !== "lifecycle"}>
          <LifecycleDialog
            open
            writable={canWrite}
            storages={
              metrics.overview?.buckets.map(({ storage_id, name }) => ({
                id: storage_id,
                name,
              })) ?? storages
            }
            view={lifecycleTab}
            onViewChange={(value) => changeView("lifecycleView", value)}
            queueFilter={queueState}
            onQueueFilterChange={(value) => changeView("queueState", value)}
            onOpenFailures={openFailureQueue}
            userLink={(id) => usersLink({ storageUser: id })}
            restoredPosition={locationState?.storagePosition}
            openBucket={(id) => openDetail(id, "health")}
          />
        </div>
      )}
      {section === "reconciliation" && (
        <div className="grid gap-4">
          <CleanupDeletionTasks
            key={`${params.get("reconcileUser") ?? ""}/${params.get("reconcileAsset") ?? ""}`}
            storages={storages}
            writable={canWrite}
            userID={params.get("reconcileUser") ?? undefined}
            initialAssetID={params.get("reconcileAsset") ?? undefined}
          />
          <StorageReconciliation
            storages={storages.filter((storage) => storage.provider !== "local")}
            writable={canWrite}
            userID={params.get("reconcileUser") ?? undefined}
            onTask={(asset, user) =>
              openView("reconciliation", { reconcileAsset: asset, reconcileUser: user || "" })
            }
          />
        </div>
      )}

      <BucketDetail
        open={!!detail && !target && !secretTarget}
        storage={detail?.storage ?? null}
        bucket={matchingDetailBucket}
        presets={presets}
        processing={processing}
        writable={canWrite}
        tab={detailTab}
        onTab={setDetailTab}
        close={() => setDetail(null)}
        finalFocus={
          target || secretTarget
            ? false
            : () =>
                leavingForReport.current
                  ? false
                  : detailTrigger.current?.isConnected
                    ? detailTrigger.current
                    : true
        }
        refresh={refresh}
        onBudgetSaved={onBudgetSaved}
        edit={(storage) => setTarget({ kind: "edit", id: storage.id, view: storage })}
        rotate={setSecretTarget}
        viewServiceReport={
          detailIsCurrent
            ? () => {
                leavingForReport.current = true;
                setDetail(null);
                openSwitchProgress();
              }
            : undefined
        }
        onCheck={(storage) => void check(storage)}
        checking={busyId === detail?.id}
        failedToLoad={detailError}
        retry={() => {
          setDetailError(false);
          refresh();
        }}
      />
      {secretTarget && (
        <SecretDialog
          open
          storage={secretTarget}
          onClose={() => setSecretTarget(null)}
          onReplaced={updateStorageView}
        />
      )}

      <StorageDialog
        target={target}
        storages={target?.kind === "edit" ? [target.view] : storages}
        presets={presets}
        canWrite={canWrite}
        onSaved={() => {
          setTarget(null);
          refresh();
        }}
        onChanged={updateStorageView}
        onClose={() => setTarget(null)}
      />
      <ConfirmDialog
        open={blocker.state === "blocked"}
        title="离开存储管理？"
        description="配额策略中有尚未保存的修改。"
        confirmLabel="放弃修改并离开"
        destructive
        onConfirm={() => blocker.proceed?.()}
        onCancel={() => blocker.reset?.()}
      />
    </DataPage>
  );

  return (
    <ResizablePanelGroup elementRef={splitGroup} orientation={stacked ? "vertical" : "horizontal"}>
      <ResizablePanel
        id={`${guideId}-workspace`}
        minSize={guideOpen ? (stacked ? "40%" : MIN_WORKSPACE_WIDTH) : undefined}
        style={{ overflow: "hidden" }}
      >
        {workspace}
      </ResizablePanel>
      {guideOpen && (
        <>
          <ResizableHandle
            withHandle
            aria-label={stacked ? "调整使用说明高度" : "调整使用说明宽度"}
            className="hover:bg-ring data-[separator=active]:bg-ring"
          />
          <ResizablePanel
            id={`${guideId}-panel`}
            defaultSize={stacked ? "45%" : 380}
            minSize={stacked ? "25%" : MIN_GUIDE_WIDTH}
            maxSize={stacked ? "60%" : "50%"}
            style={{ overflow: "hidden" }}
          >
            <StorageGuide id={guideId} stacked={stacked} onClose={closeGuide} />
          </ResizablePanel>
        </>
      )}
    </ResizablePanelGroup>
  );
}
