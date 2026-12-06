import type { ComponentProps } from "react";

import { TabsList } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";

export function StorageTabsList({ className, ...props }: ComponentProps<typeof TabsList>) {
  return (
    <TabsList
      {...props}
      variant="line"
      className={cn(
        "max-w-full shrink-0 flex-wrap justify-start gap-x-2 gap-y-1 self-start group-data-horizontal/tabs:h-auto [&>[role=tab]]:h-9 [&>[role=tab]]:flex-none [&>[role=tab]]:after:bottom-0!",
        className,
      )}
    />
  );
}
