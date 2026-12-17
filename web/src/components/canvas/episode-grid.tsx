import { cn } from "@/lib/utils";

export type EpisodeGridItem = { no: number; title?: string };

export function EpisodeGrid({
  episodes,
  selected,
  onToggle,
  disabled = false,
}: {
  episodes: readonly EpisodeGridItem[];
  selected: readonly number[];
  onToggle: (episode: number) => void;
  disabled?: boolean;
}) {
  return (
    <div className="-m-0.5 grid max-h-40 grid-cols-6 gap-1 overflow-y-auto p-0.5 [scrollbar-width:thin]">
      {episodes.map((episode) => {
        const on = selected.includes(episode.no);
        return (
          <button
            key={episode.no}
            type="button"
            aria-pressed={on}
            disabled={disabled}
            title={episode.title}
            onClick={() => onToggle(episode.no)}
            className={cn(
              "focus-visible:ring-ring/50 h-7 rounded-md border text-xs tabular-nums outline-none focus-visible:ring-2 disabled:cursor-not-allowed disabled:opacity-40",
              on ? "bg-primary text-primary-foreground border-transparent" : "hover:bg-muted",
            )}
          >
            {episode.no}
          </button>
        );
      })}
    </div>
  );
}
