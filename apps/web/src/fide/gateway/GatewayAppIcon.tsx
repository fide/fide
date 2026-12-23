import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import type { GatewayApp, GatewayAppIcon as GatewayAppIconData } from "./gatewaySchemas";
import { resolveAppIcon } from "./gatewayAppIcon.logic";
import { FideIcon } from "../FideManagementDialog";
import { PackageIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import type { AppIconSource } from "./gatewayAppIcon.logic";

/** One app tile for Apps, the install dialog, Accounts, and Connections. */
export function GatewayAppIcon({
  source,
  size = "md",
  className,
}: {
  readonly source: AppIconSource;
  readonly size?: "sm" | "md";
  readonly className?: string;
}) {
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const fail = (src: string) => () => setFailed((current) => new Set(current).add(src));
  const image =
    source.kind === "image" && !failed.has(source.light) && !failed.has(source.dark)
      ? source
      : null;
  return (
    <span
      aria-hidden
      className={cn(
        "inline-flex shrink-0 items-center justify-center overflow-hidden border border-border bg-background",
        size === "sm" ? "size-5 rounded-md" : "size-8 rounded-lg",
        className,
      )}
    >
      {source.kind === "fide" ? (
        <FideIcon className={size === "sm" ? "size-3" : "size-4.5"} />
      ) : image ? (
        <>
          <img
            src={image.light}
            alt=""
            loading="lazy"
            referrerPolicy="no-referrer"
            className="size-[70%] object-contain dark:hidden"
            onError={fail(image.light)}
          />
          <img
            src={image.dark}
            alt=""
            loading="lazy"
            referrerPolicy="no-referrer"
            className="hidden size-[70%] object-contain dark:block"
            onError={fail(image.dark)}
          />
        </>
      ) : (
        <PackageIcon className={cn("text-muted-foreground", size === "sm" ? "size-3" : "size-4")} />
      )}
    </span>
  );
}

export function AppIconStack({
  summary,
  label,
  apps,
  catalogIcons,
}: {
  readonly summary: string;
  readonly label: string;
  readonly apps: readonly GatewayApp[];
  readonly catalogIcons: ReadonlyMap<string, readonly GatewayAppIconData[]>;
}) {
  if (!apps.length) return <span className="text-xs text-muted-foreground">{summary}</span>;
  const shown = apps.slice(0, 4);
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="flex min-w-0 items-center gap-2" />}>
        <span className="flex shrink-0 items-center -space-x-1">
          {shown.map((app) => (
            <GatewayAppIcon
              key={app.id}
              size="sm"
              source={resolveAppIcon(app, catalogIcons)}
              className="ring-2 ring-card"
            />
          ))}
          {apps.length > shown.length ? (
            <span className="inline-flex min-w-5 h-5 px-1 items-center justify-center rounded-md border border-border bg-muted text-3xs text-muted-foreground ring-2 ring-card">
              +{apps.length - shown.length}
            </span>
          ) : null}
        </span>
        <span className="sr-only">{label} </span>
        {apps.length === 1 ? (
          <span className="truncate text-sm">{apps[0]?.name}</span>
        ) : (
          <span className="sr-only">{summary}</span>
        )}
      </TooltipTrigger>
      <TooltipPopup className="max-w-xs">{summary}</TooltipPopup>
    </Tooltip>
  );
}
