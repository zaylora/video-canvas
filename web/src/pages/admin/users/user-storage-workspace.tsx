import { ArrowLeft } from "lucide-react";
import { useLayoutEffect, useRef } from "react";

import { DataPage } from "@/components/admin-ui/data-panel";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

import { useUserDetail, type AccountStorageTab } from "./use-users";
import { UserQuotaTab } from "./user-quota-tab";
import { UserStorageCleanup } from "./user-storage-cleanup";
import { UserStorageMaterials } from "./user-storage-materials";

const tabs: { value: AccountStorageTab; label: string }[] = [
  { value: "usage", label: "用量与配额" },
  { value: "materials", label: "素材占用" },
  { value: "cleanup", label: "清理进度" },
];

export function UserStorageWorkspace({
  userId,
  name,
  tab,
  onTabChange,
  onClose,
  onChanged,
  writable,
}: {
  userId: number;
  name?: string;
  tab: AccountStorageTab;
  onTabChange: (tab: AccountStorageTab) => void;
  onClose: () => void;
  onChanged: () => void;
  writable: boolean;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const { detail, state, reload } = useUserDetail(userId);
  useLayoutEffect(() => heading.current?.focus(), []);

  return (
    <DataPage aria-labelledby="account-storage-heading">
      <div className="mx-auto grid w-full max-w-7xl content-start gap-4">
        <header className="grid justify-items-start gap-2">
          <Button variant="ghost" size="sm" onClick={onClose}>
            <ArrowLeft />
            返回用户列表
          </Button>
          <h1
            id="account-storage-heading"
            ref={heading}
            tabIndex={-1}
            className="text-2xl font-semibold tracking-tight outline-none"
          >
            {detail?.username ?? name ?? "用户存储管理"}
          </h1>
          {detail?.email && (
            <p className="text-muted-foreground text-sm wrap-anywhere">{detail.email}</p>
          )}
        </header>
        {state === "notfound" ? (
          <p role="status">该用户不存在或已不可用。</p>
        ) : (
          <>
            {state === "error" && (
              <Button variant="outline" className="w-fit" onClick={reload}>
                账号资料读取失败，重试
              </Button>
            )}
            <Tabs value={tab} onValueChange={(value) => onTabChange(value as AccountStorageTab)}>
              <TabsList
                variant="line"
                aria-label="账号存储管理"
                className="h-auto max-w-full flex-wrap"
              >
                {tabs.map(({ value, label }) => (
                  <TabsTrigger key={value} value={value}>
                    {label}
                  </TabsTrigger>
                ))}
              </TabsList>
              <TabsContent value="usage">
                {tab === "usage" && <UserQuotaTab userId={userId} onQuotaSaved={onChanged} />}
              </TabsContent>
              <TabsContent value="materials">
                {tab === "materials" && (
                  <UserStorageMaterials userId={userId} writable={writable} />
                )}
              </TabsContent>
              <TabsContent value="cleanup">
                {tab === "cleanup" && <UserStorageCleanup userId={userId} />}
              </TabsContent>
            </Tabs>
          </>
        )}
      </div>
    </DataPage>
  );
}
