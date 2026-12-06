import { AppWindowIcon } from "lucide-react";

import { cn } from "../lib/utils";

export function T3AppIcon(props: { readonly className?: string }) {
  return <AppWindowIcon className={cn("text-muted-foreground", props.className)} aria-hidden />;
}
