import { FideLogo } from "@fide-work/ui";

import { cn } from "~/lib/utils";

/** Sidebar header brand mark. */
export function FideBrandMark({ onBackdrop }: { readonly onBackdrop: boolean }) {
  return (
    <span
      className={cn(
        "inline-flex min-w-0 items-center text-sm font-medium tracking-tight",
        onBackdrop ? "text-white" : "text-foreground",
      )}
    >
      <FideLogo className="text-base" />
    </span>
  );
}
