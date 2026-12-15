import type { ReactNode } from "react";

/** An email address shown inline in running text. */
export function EmailChip({ children }: { readonly children: string }): ReactNode {
  return (
    <span className="inline-flex items-center rounded-md border border-border/70 bg-muted/60 px-1.5 py-0.5 font-mono text-[11px] font-medium text-foreground">
      {children}
    </span>
  );
}
