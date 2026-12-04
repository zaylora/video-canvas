import { useState } from "react";
import { toast } from "sonner";

import { submitJob } from "@/api/drama";
import { dramaErrorMessage } from "@/api/drama/errors";
import type { DramaJob, DramaJobInput } from "@/api/drama/type";
import { Button } from "@/components/ui/button";
import { useSharedWorkspace } from "@/hooks/use-shared-workspace";
import { useDramaJobsStore } from "@/store/drama";
import { episodesLabel, writingAssetPrompts } from "@/utils/drama/jobs";

import { useWorkspace } from "./context";

/** 提交函数：生产走真实接口，测试替换成假的，避免全局 mock 影响别的用例 */
type SubmitJob = (id: string, req: DramaJobInput) => Promise<DramaJob>;

/**
 * 资产提示词恢复入口：拆解第二步失败后资产卡已在画布上，只是提示词没写进去。
 * 只提交 asset_prompts，不重拆——重拆会被「已拆解」门禁拒绝（67006），也会丢掉现有资产卡。
 * 范围跟资产管理页的分集筛选走：选中某集只补这一集，全集视图才一次补齐本项目的待补集。
 */
export function AssetPromptsRecovery({
  ep = 0,
  submit = submitJob,
}: {
  ep?: number;
  submit?: SubmitJob;
} = {}) {
  const shared = useSharedWorkspace();
  const { drama, jobs, refresh } = useWorkspace();
  const [busy, setBusy] = useState(false);
  const pending = drama.episodes
    .filter((row) => row.assetPromptsPending && (ep === 0 || row.no === ep))
    .map((row) => row.no);
  if (shared || pending.length === 0) return null;

  const restore = async () => {
    setBusy(true);
    try {
      const next = await submit(drama.id, { step: "asset_prompts", episodes: pending });
      useDramaJobsStore.getState().applyJob(drama.id, next);
      void refresh();
    } catch (e) {
      toast.error(dramaErrorMessage(e, "补写资产提示词失败，请稍后再试"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Button
      variant="outline"
      size="sm"
      disabled={busy || writingAssetPrompts(jobs)}
      title="资产已拆解但提示词没写完：点此补写，不会重新拆解资产"
      onClick={() => void restore()}
    >
      补写资产提示词（{episodesLabel(pending)}）
    </Button>
  );
}
