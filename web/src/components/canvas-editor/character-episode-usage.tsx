import { useReactFlow } from "@xyflow/react";

import { EpisodeUsagePopover } from "@/components/canvas/episode-usage-popover";
import type { CanvasNode, EpisodeUsage } from "@/types";

export function CharacterEpisodeUsage({ id, usage }: { id: string; usage: EpisodeUsage }) {
  const { updateNodeData } = useReactFlow<CanvasNode>();
  const episodes = usage;
  if (!episodes?.available.length) return null;

  const toggle = (episode: number) =>
    updateNodeData(id, (node) => {
      const current = node.data.episodeUsage ?? node.data.character?.episodeUsage;
      if (!current || !current.available.includes(episode)) return {};
      const selected = current.selected.includes(episode)
        ? current.selected.filter((value) => value !== episode)
        : [...current.selected, episode].sort((left, right) => left - right);
      const next = { ...current, selected };
      return {
        episodeUsage: next,
        ...(node.data.character
          ? { character: { ...node.data.character, episodeUsage: next } }
          : {}),
      };
    });

  return (
    <EpisodeUsagePopover
      episodes={episodes.available.map((episode) => ({ no: episode }))}
      selected={episodes.selected}
      summary="出现集数"
      onToggle={toggle}
    >
      <div className="text-muted-foreground text-xs">本画布使用集数</div>
    </EpisodeUsagePopover>
  );
}
