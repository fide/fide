import { FideLogo } from "@fide-work/ui";

import { cn } from "~/lib/utils";

/** Sidebar header brand lockup with the Alpha stage chip. */
export function FideBrandMark({ onBackdrop }: { readonly onBackdrop: boolean }) {
  return (
    <span
      className={cn(
        "inline-flex min-w-0 items-center gap-1.5 text-sm font-medium tracking-tight",
        onBackdrop ? "text-white" : "text-foreground",
      )}
    >
      <FideLogo className="text-base" />
      <span
        data-slot="fide-stage-chip"
        className={cn(
          "inline-flex h-4 shrink-0 items-center rounded-sm border px-1.5 text-3xs font-medium leading-none tracking-normal",
          onBackdrop
            ? "border-white/25 bg-white/12 text-white/85"
            : "border-border/80 bg-muted/60 text-muted-foreground",
        )}
      >
        Alpha
      </span>
    </span>
  );
}
