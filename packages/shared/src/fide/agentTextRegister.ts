// @effect-diagnostics nodeBuiltinImport:off -- Node module hooks, loaded with `node --import`.
import * as NodeModule from "node:module";
import * as NodeURL from "node:url";

import { isUpstreamAgentTextModule, rewriteAgentTextLiterals } from "./agentTextBuild.ts";
import { isServerUiStatusModule, rewriteUiTextLiterals } from "./uiTextBuild.ts";

const rewriterFor = (path: string) =>
  isUpstreamAgentTextModule(path)
    ? rewriteAgentTextLiterals
    : isServerUiStatusModule(path)
      ? rewriteUiTextLiterals
      : undefined;

// Gives source runs (`node src/bin.ts`) the rewrites the server bundle gets at build time.
NodeModule.registerHooks({
  load(url, context, nextLoad) {
    const result = nextLoad(url, context);
    if (!url.startsWith("file:") || result.source === undefined || result.source === null) {
      return result;
    }
    const path = NodeURL.fileURLToPath(url);
    const rewrite = rewriterFor(path);
    if (rewrite === undefined) return result;
    const code =
      typeof result.source === "string"
        ? result.source
        : new TextDecoder().decode(result.source as Uint8Array);
    const rewritten = rewrite(code, path);
    return rewritten === undefined ? result : { ...result, source: rewritten.code };
  },
});
