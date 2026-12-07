import type { FidePluginSource } from "@t3tools/contracts";
import { ExternalLinkIcon } from "lucide-react";

import { githubTreeUrl, shortCommit, sourceLabel } from "./pluginSource";

/** Where a fetched plugin came from, linked to its folder at the commit it was fetched at. */
export function PluginSourceLink({ source }: { readonly source: FidePluginSource }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5 break-all text-xs text-muted-foreground">
      <a
        href={githubTreeUrl(source)}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex items-center gap-1 font-mono text-foreground underline decoration-muted-foreground/60 underline-offset-2 hover:decoration-foreground"
      >
        <span>{sourceLabel(source)}</span>
        <ExternalLinkIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
      </a>
      <span>
        at {source.ref === source.commit ? "commit" : source.ref}{" "}
        <span className="font-mono">{shortCommit(source)}</span>
      </span>
    </span>
  );
}
