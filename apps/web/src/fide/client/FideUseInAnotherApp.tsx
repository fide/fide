import { createContext, use, useState, type ReactNode } from "react";

import { Button } from "~/components/ui/button";
import { DialogPopup } from "~/components/ui/dialog";
import { Skeleton } from "~/components/ui/skeleton";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { WizardFooter, WizardHeader } from "~/components/ui/wizard";
import type { EnvironmentPresentation } from "~/state/environments";

import { FideClientSdkSetup } from "./FideClientSdkSetup";

type Mode = "mcp" | "a2a" | "sdk";

const ModeContext = createContext<{
  readonly mode: Mode;
  readonly setMode: (mode: Mode) => void;
} | null>(null);

/** Switches the "Use in another app" dialog between MCP, A2A, and SDK; the MCP wizard hosts it. */
export function FideModeSwitch() {
  const context = use(ModeContext);
  if (context === null) throw new Error("FideModeSwitch must render inside FideUseInAnotherApp.");
  return (
    <ToggleGroup
      aria-label="Use in another app through"
      value={[context.mode]}
      onValueChange={(next) => {
        const value = next[0];
        if (value === "mcp" || value === "a2a" || value === "sdk") context.setMode(value);
      }}
    >
      <Toggle value="mcp">MCP</Toggle>
      <Toggle value="a2a">A2A</Toggle>
      <Toggle value="sdk">SDK</Toggle>
    </ToggleGroup>
  );
}

/** Skeleton matching the MCP app picker while reachability is being checked. */
export function FideMcpCheckingSkeleton() {
  return (
    <div role="status" aria-busy="true" className="space-y-4">
      <span className="sr-only">Checking Fide Connect…</span>
      <Skeleton className="h-4 w-44" />
      <div className="grid gap-2.5 sm:grid-cols-2">
        {Array.from({ length: 6 }, (_, index) => (
          <div
            key={index}
            className="flex items-center gap-3 rounded-xl border border-border/60 bg-card/50 p-3.5"
          >
            <Skeleton shape="card" className="size-9 shrink-0" />
            <div className="min-w-0 flex-1 space-y-2">
              <Skeleton className="h-3.5 w-24" />
              <Skeleton className="h-3 w-36" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * Stable large dialog shell for "Use in another app" (MCP / A2A / SDK), matching
 * `FideToolsDialog` large (`max-w-5xl sm:h-[min(48rem,calc(100dvh-4rem))]`).
 */
export function FideUseInAnotherApp({
  environment,
  title,
  onClose,
  children,
}: {
  readonly environment: EnvironmentPresentation | null;
  readonly title: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  const [mode, setMode] = useState<Mode>("mcp");
  return (
    <DialogPopup className="max-w-5xl sm:h-[min(48rem,calc(100dvh-4rem))]">
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden [&>[data-slot=dialog-panel]]:flex-1">
        <ModeContext value={{ mode, setMode }}>
          {mode === "mcp" ? (
            children
          ) : (
            <>
              <WizardHeader title={title}>
                <FideModeSwitch />
              </WizardHeader>
              <div
                data-slot="dialog-panel"
                className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-background/80 ring-1 ring-black/5 sm:overflow-hidden dark:bg-white/2 dark:ring-white/5"
              >
                {environment === null ? (
                  <h3 className="px-6 py-5 text-base font-medium">
                    Connect to an environment first.
                  </h3>
                ) : (
                  <FideClientSdkSetup
                    key={environment.environmentId}
                    environment={environment}
                    surface={mode}
                  />
                )}
              </div>
              <WizardFooter>
                <Button onClick={onClose}>Done</Button>
              </WizardFooter>
            </>
          )}
        </ModeContext>
      </div>
    </DialogPopup>
  );
}
