import { FideIcon } from "@fide-work/ui";
import { ProviderDriverKind } from "@t3tools/contracts";
import type { ReactNode } from "react";

import { ProviderInstanceIcon } from "~/components/chat/ProviderInstanceIcon";
import { cn } from "~/lib/utils";
import type { CloudProvider } from "./convexApi";

export type ServiceTone = "ready" | "pending" | "problem";

const DOT_BY_TONE: Record<ServiceTone, string> = {
  ready: "bg-success",
  pending: "bg-muted-foreground/60",
  problem: "bg-warning",
};

/**
 * The services a running sandbox hosts. T3 Code is the only one today; its providers sit under
 * it because they are T3 Code's, not the sandbox's.
 */
export function FideSandboxServices({
  status,
  tone,
  providers,
  showUnavailable,
  actions,
}: {
  readonly status: string;
  readonly tone: ServiceTone;
  /** Empty until T3 Code answers. */
  readonly providers: readonly CloudProvider[];
  readonly showUnavailable: boolean;
  readonly actions?: ReactNode;
}) {
  const listed = showUnavailable ? providers : providers.filter(({ available }) => available);
  const answered = tone === "ready";
  return (
    <section aria-label="Services" className="rounded-lg border bg-muted/32 px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="flex min-w-0 flex-1 items-center gap-2">
          <FideIcon className="size-4 shrink-0 text-foreground" />
          <span className="text-sm font-medium text-foreground">Fide</span>
        </span>
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <span aria-hidden className={cn("size-1.5 rounded-full", DOT_BY_TONE[tone])} />
          {status}
        </span>
        {actions ? <span className="flex items-center gap-2">{actions}</span> : null}
      </div>
      {answered ? (
        <ul aria-label="Providers" className="mt-2 flex flex-wrap gap-1.5">
          {listed.length === 0 ? (
            <li className="text-xs text-muted-foreground">No providers signed in</li>
          ) : (
            listed.map((provider) => (
              <li
                key={provider.id}
                className={cn(
                  "inline-flex h-6 items-center gap-1.5 rounded-md border bg-background px-2 text-xs text-foreground",
                  !provider.available && "text-muted-foreground",
                )}
              >
                <ProviderInstanceIcon
                  driverKind={ProviderDriverKind.make(provider.id)}
                  displayName={provider.name}
                  size="compact"
                  showBadge={false}
                  className={cn(!provider.available && "opacity-50 grayscale")}
                />
                {provider.name}
                {provider.available ? null : <span>· not signed in</span>}
              </li>
            ))
          )}
        </ul>
      ) : null}
    </section>
  );
}
