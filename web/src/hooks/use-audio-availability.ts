import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { create } from "zustand";

import { getAsset, getUnavailableAudioAssetIds } from "@/api/asset";
import type { CanvasNodeData } from "@/types";
import { activeOutputIdOf, readOutputs } from "@/utils/canvas/outputs";

const EMPTY: ReadonlySet<string> = new Set();
export const CanvasAudioAvailability = createContext(EMPTY);
const useDeletedAudio = create<{ ids: ReadonlySet<string> }>(() => ({ ids: EMPTY }));

export const useCanvasAudioAvailability = () => useContext(CanvasAudioAvailability);

export function recordDeletedAudio(id: string) {
  useDeletedAudio.setState(({ ids }) => ({ ids: new Set(ids).add(id) }));
}

export function useDeletedAudioIds() {
  return useDeletedAudio((state) => state.ids);
}

export const deletedAudioIdsNow = () => useDeletedAudio.getState().ids;

/** 来源未确认时返回 undefined，避免角色详情短暂把上传音色当作可直接解绑的音色。 */
export function useUploadedAudio(id: string | undefined, source?: string): boolean | undefined {
  const [checked, setChecked] = useState<{ id: string; uploaded: boolean }>();
  useEffect(() => {
    if (!id || source) return;
    let active = true;
    void getAsset(id)
      .then((asset) => {
        if (active)
          setChecked({ id, uploaded: asset.kind === "audio" && asset.source === "upload" });
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [id, source]);
  if (source) return source === "upload";
  return checked?.id === id ? checked?.uploaded : undefined;
}

export function currentAudioId(data: CanvasNodeData): string | undefined {
  if (data.kind !== "audio") return undefined;
  return (
    readOutputs(data).find((output) => output.id === activeOutputIdOf(data))?.assetId ??
    data.assetId
  );
}

export function audioIdsOfNodes(nodes: readonly { data: CanvasNodeData }[]): string[] {
  const ids = new Set<string>();
  for (const { data } of nodes) {
    const audioId = currentAudioId(data);
    if (audioId) ids.add(audioId);
    if (data.character?.voice?.mode === "audio") ids.add(data.character.voice.assetId);
    if (Array.isArray(data.params?.audios)) {
      for (const id of data.params.audios) ids.add(String(id));
    }
  }
  return [...ids].sort();
}

export function useAudioAvailability(
  ids: readonly string[],
  enabled: boolean,
): ReadonlySet<string> {
  const key = enabled ? ids.join(",") : "";
  const deleted = useDeletedAudioIds();
  const [checked, setChecked] = useState<ReadonlySet<string>>(EMPTY);
  useEffect(() => {
    if (!key) return;
    let active = true;
    let revision = 0;
    const refresh = () => {
      const request = ++revision;
      void getUnavailableAudioAssetIds(key.split(","))
        .then((result) => {
          if (active && request === revision) setChecked(result);
        })
        .catch(() => undefined);
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    refresh();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      active = false;
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [key]);
  return useMemo(
    () =>
      key ? new Set(key.split(",").filter((id) => checked.has(id) || deleted.has(id))) : EMPTY,
    [checked, deleted, key],
  );
}
