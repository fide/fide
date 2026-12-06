import type { FidePluginSource } from "@t3tools/contracts";

import { githubTreeUrl, shortCommit, sourceLabel } from "./pluginSource";

/** Where a fetched plugin came from, linked to its folder at the commit it was fetched at. */
export function PluginSourceLink({ source }: { readonly source: FidePluginSource }) {
  return (
    <p className="break-all text-2xs text-muted-foreground">
      <a
        href={githubTreeUrl(source)}
        target="_blank"
        rel="noreferrer"
        className="font-mono underline underline-offset-2 hover:text-foreground"
      >
        {sourceLabel(source)}
      </a>{" "}
      <span>
        at {source.ref === source.commit ? "commit" : source.ref}{" "}
        <span className="font-mono">{shortCommit(source)}</span>
      </span>
    </p>
  );
}
