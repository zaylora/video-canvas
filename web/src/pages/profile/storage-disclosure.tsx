import type { ReactNode } from "react";
import { ChevronDown, type LucideIcon } from "lucide-react";

import { DURATION, EASE_OUT_CSS, ms } from "@/lib/motion";

export function StorageDisclosure({
  icon: Icon,
  title,
  description,
  open,
  onOpenChange,
  children,
}: {
  icon: LucideIcon;
  title: string;
  description: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}) {
  return (
    <details
      open={open}
      onToggle={(event) => onOpenChange?.(event.currentTarget.open)}
      className="group border-border bg-card min-w-0 rounded-xl border"
    >
      <summary className="hover:bg-muted/60 active:bg-muted focus-visible:outline-ring flex cursor-pointer list-none items-center gap-3 rounded-xl px-4 py-3.5 outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 [&::-webkit-details-marker]:hidden">
        <span className="bg-muted text-foreground grid size-9 shrink-0 place-items-center rounded-lg">
          <Icon aria-hidden="true" className="size-4" />
        </span>
        <span className="grid min-w-0 flex-1 gap-0.5">
          <span className="font-medium">{title}</span>
          <span className="text-muted-foreground text-xs">{description}</span>
        </span>
        <ChevronDown
          aria-hidden="true"
          className="text-muted-foreground size-4 shrink-0 group-open:rotate-180 motion-safe:transition-transform"
          style={{ transitionDuration: ms(DURATION.fast), transitionTimingFunction: EASE_OUT_CSS }}
        />
      </summary>
      <div className="border-border border-t px-4 pt-2 pb-4">{children}</div>
    </details>
  );
}
