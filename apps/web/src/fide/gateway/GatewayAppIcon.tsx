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
