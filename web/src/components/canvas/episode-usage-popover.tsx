import type { ReactNode } from "react";
import { CalendarRange } from "lucide-react";

import { ChromeButton } from "@/components/canvas/chrome/chrome";
import { EpisodeGrid, type EpisodeGridItem } from "@/components/canvas/episode-grid";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

const EPISODES_COLLISION = { side: "flip", align: "shift" } as const;

export function EpisodeUsagePopover({
  episodes,
  selected,
  onToggle,
  summary,
  children,
  disabled = false,
}: {
  episodes: readonly EpisodeGridItem[];
  selected: readonly number[];
  onToggle: (episode: number) => void;
  summary: string;
  children?: ReactNode;
  disabled?: boolean;
}) {
  return (
    <Popover>
      <PopoverTrigger
        render={
          <ChromeButton
            aria-label="出现集数"
            title="出现集数"
            className="text-foreground gap-1.5 px-2.5"
          />
        }
      >
        <CalendarRange />
        <span className="max-md:hidden">{summary}</span>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        sideOffset={10}
        collisionAvoidance={EPISODES_COLLISION}
        className="nodrag nowheel max-h-(--available-height) w-72 gap-2 overflow-y-auto rounded-xl p-3"
      >
        {children}
        <div className="text-muted-foreground pt-1 text-xs">出现集数 · 都不勾 = 全集</div>
        <EpisodeGrid
          episodes={episodes}
          selected={selected}
          onToggle={onToggle}
          disabled={disabled}
        />
      </PopoverContent>
    </Popover>
  );
}
