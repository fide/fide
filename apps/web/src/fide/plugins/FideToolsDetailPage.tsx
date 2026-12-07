import type { EnvironmentMachineKind } from "@t3tools/contracts";
import type { ReactNode } from "react";

import { EnvironmentMachineIcon } from "~/components/EnvironmentMachineIcon";
import { Badge } from "~/components/ui/badge";
import { Dialog, DialogPopup } from "~/components/ui/dialog";

export interface ToolsDetailEnvironment {
  readonly label: string;
  readonly machineKind?: EnvironmentMachineKind | null | undefined;
}

/** Large centered dialog for Settings → Tools detail and editor views. */
export function FideToolsDialog({
  open,
  onClose,
  size = "lg",
  children,
}: {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly size?: "md" | "lg";
  readonly children: ReactNode;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
    >
      <DialogPopup
        className={
          size === "lg"
            ? "max-w-5xl sm:h-[min(48rem,calc(100dvh-4rem))]"
            : "max-w-3xl sm:max-h-[min(48rem,calc(100dvh-4rem))]"
        }
      >
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden px-3 py-5 sm:px-4 sm:py-6">
          {children}
        </div>
      </DialogPopup>
    </Dialog>
  );
}

/**
 * A Settings → Tools detail view (an MCP server or skill) inside `FideToolsDialog`: a title row,
 * then the body.
 */
export function FideToolsDetailPage({
  icon,
  title,
  environment,
  subtitle,
  actions,
  children,
}: {
  readonly icon?: ReactNode;
  readonly title: ReactNode;
  readonly environment?: ToolsDetailEnvironment | undefined;
  readonly subtitle?: ReactNode;
  /** Controls for the page's subject, beside the title. */
  readonly actions?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-5">
      <div className="flex shrink-0 flex-wrap items-start justify-between gap-3 ps-3 pe-10 sm:ps-4">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {icon}
            <h2 className="truncate text-lg font-semibold text-foreground">{title}</h2>
            {environment !== undefined ? (
              <Badge size="sm" variant="outline">
                {environment.machineKind ? (
                  <EnvironmentMachineIcon
                    aria-hidden
                    kind={environment.machineKind}
                    className="size-3 shrink-0 text-muted-foreground"
                  />
                ) : null}
                <span>{environment.label}</span>
              </Badge>
            ) : null}
          </div>
          {subtitle ? (
            <div className="min-w-0 break-all font-mono text-xs text-muted-foreground">
              {subtitle}
            </div>
          ) : null}
        </div>
        {actions ? (
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">{actions}</div>
        ) : null}
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3 sm:px-4">
        {children}
      </div>
    </div>
  );
}

/** Cancel and submit buttons under a detail page's form. */
export function FideToolsDetailFooter({ children }: { readonly children: ReactNode }) {
  return <div className="flex flex-wrap items-center justify-end gap-2">{children}</div>;
}
