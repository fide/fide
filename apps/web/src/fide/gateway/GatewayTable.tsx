import { ChevronRightIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "~/lib/utils";

const columns = {
  apps: "@min-[42rem]/gateway:grid-cols-[17rem_minmax(0,1fr)_5rem_max-content]",
  accounts: "@min-[42rem]/gateway:grid-cols-[minmax(0,1fr)_minmax(10rem,1fr)_8rem_max-content]",
  clients: "@min-[42rem]/gateway:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)_auto]",
  connections:
    "@min-[42rem]/gateway:grid-cols-[minmax(13rem,1fr)_minmax(10rem,1fr)_12rem_max-content]",
};
export const toolsStatusLabel = "Status";

const labels = {
  apps: ["App", "Description", "Accounts"],
  accounts: ["Account", "Used by", toolsStatusLabel],
  clients: ["Application", "Activity"],
  connections: ["Server", "Apps", "Projects"],
};
type TableKind = keyof typeof columns;

export function GatewayTable({
  kind,
  lastLabel,
  children,
}: {
  kind: TableKind;
  lastLabel?: string | undefined;
  children: ReactNode;
}) {
  const names = lastLabel ? [...labels[kind].slice(0, -1), lastLabel] : labels[kind];
  return (
    <div className="@container/gateway">
      <div className={cn("divide-y divide-border/50 @min-[42rem]/gateway:grid", columns[kind])}>
        <div
          aria-hidden
          className="hidden grid-cols-subgrid items-center gap-x-4 px-4 py-2 text-xs font-normal text-muted-foreground/75 @min-[42rem]/gateway:col-span-full @min-[42rem]/gateway:grid"
        >
          {names.map((label) => (
            <span key={label} className="truncate">
              {label}
            </span>
          ))}
        </div>
        {children}
      </div>
    </div>
  );
}

export const gatewayRow =
  "grid min-h-11 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 px-3 py-2.5 sm:px-4 @min-[42rem]/gateway:col-span-full @min-[42rem]/gateway:grid-cols-subgrid";

export function GatewayInfoRow({
  title,
  description,
  status,
  control,
  open,
}: {
  open?: { label: string; onClick: () => void };
  title: ReactNode;
  description: ReactNode;
  status?: ReactNode;
  control: ReactNode;
}) {
  return (
    <div className={cn(gatewayRow, open && "relative hover:bg-muted/50")}>
      {open && (
        <button
          type="button"
          className="absolute inset-0 cursor-pointer rounded-md focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          aria-label={open.label}
          onClick={open.onClick}
        />
      )}
      <div className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">{title}</div>
      <div className="min-w-0 text-xs text-muted-foreground [overflow-wrap:anywhere] @max-[42rem]/gateway:row-start-2">
        {description}
      </div>
      {status && <div className="@max-[42rem]/gateway:row-start-3">{status}</div>}
      <div className="flex justify-end @max-[42rem]/gateway:col-start-2 @max-[42rem]/gateway:row-start-1 @max-[42rem]/gateway:row-span-2">
        {open ? (
          <>
            <div className="relative">{control}</div>
            <ChevronRightIcon
              aria-hidden
              className="ms-1 size-4 self-center text-muted-foreground pointer-events-none"
            />
          </>
        ) : (
          control
        )}
      </div>
    </div>
  );
}
