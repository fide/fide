// Adapted from Executor’s dashboard. See ../LICENSE.
import type { ReactNode } from "react";
import { cn } from "~/lib/utils";

export function AppSectionHeader({
  children,
  className,
}: {
  readonly children: ReactNode;
  readonly className?: string;
}) {
  return (
    <header
      className={cn(
        "flex min-h-12 min-w-0 shrink-0 items-center justify-between gap-3 border-b px-4 py-2 text-sm max-md:px-3",
        className,
      )}
    >
      {children}
    </header>
  );
}

export function AppSectionTitle({
  children,
  className,
}: {
  readonly children: ReactNode;
  readonly className?: string;
}) {
  return <h2 className={cn("min-w-0 text-sm font-medium", className)}>{children}</h2>;
}
