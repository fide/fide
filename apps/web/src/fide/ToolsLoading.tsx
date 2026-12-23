import { Skeleton } from "~/components/ui/skeleton";

export function ToolsLoading({ label, children }: { label: string; children?: React.ReactNode }) {
  return (
    <div
      role="status"
      aria-label={label}
      className="flex min-h-0 flex-1 flex-col transition-opacity delay-150 duration-150 starting:opacity-0 motion-reduce:transition-none"
    >
      {children ?? (
        <div aria-hidden className="space-y-4 p-3">
          <Skeleton className="h-3 w-2/3 max-w-72" />
          <Skeleton className="h-3 w-1/2 max-w-56" />
          <Skeleton className="h-3 w-3/5 max-w-64" />
        </div>
      )}
    </div>
  );
}
