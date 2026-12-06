import { toast } from "sonner";

import {
  restoreDeletedProject,
  storageManagementHref,
  type CleanupProjectKind,
} from "@/api/storage-cleanup";

export async function restoreProjectWithFeedback(kind: CleanupProjectKind, id: string) {
  try {
    await restoreDeletedProject(kind, id);
    toast.success("项目已恢复");
    return true;
  } catch {
    toast.error("无法恢复项目，请核对恢复期限后重试");
    return false;
  }
}

export function showProjectDeleted(
  kind: CleanupProjectKind,
  id: string,
  navigate: (path: string) => void,
  reload: () => void,
) {
  toast.success(kind === "canvas" ? "画布已移入回收站" : "短剧已移入回收站", {
    duration: 12_000,
    action: {
      label: "查看回收站",
      onClick: () => navigate(storageManagementHref({ view: "trash" })),
    },
    cancel: {
      label: "恢复项目",
      onClick: () => {
        void restoreProjectWithFeedback(kind, id).then((restored) => {
          if (restored) reload();
        });
      },
    },
  });
}
