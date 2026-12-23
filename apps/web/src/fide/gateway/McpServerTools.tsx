import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import { McpClient, McpProtocol } from "effect/ai";
import { FetchHttpClient, HttpClient } from "effect/http";
import { Atom } from "effect/reactivity";
import { useState } from "react";
import { Button } from "~/components/ui/button";
import type { McpToolsEndpoint } from "./mcpToolsEndpoint";
import { ToolSchemas } from "./app/tools/tool-schema";
import { ToolBrowser, ToolBrowserLoading } from "./app/tools/tools";

const list = (
  endpoint: McpToolsEndpoint,
  protocol: Parameters<typeof McpClient.http>[0]["protocol"],
) =>
  McpClient.make({ name: "fide", version: "1.0.0", timeout: "20 seconds" }).pipe(
    Effect.provideServiceEffect(McpClient.Transport, McpClient.http({ ...endpoint, protocol })),
    Effect.flatMap((client) => client.listTools()),
    Effect.scoped,
  );

// The client speaks one protocol version at a time, so older servers need another attempt.
const unsupportedVersion = ({ reason }: Effect.Error<ReturnType<typeof list>>) =>
  reason._tag === "UnsupportedError" || (reason._tag === "HttpError" && reason.status === 400);

const listServerTools = (endpoint: McpToolsEndpoint) =>
  list(endpoint, McpProtocol.v2025_11_25).pipe(
    Effect.catchIf(unsupportedVersion, () => list(endpoint, McpProtocol.v2025_06_18)),
    Effect.catchIf(unsupportedVersion, () => list(endpoint, McpProtocol.v2025_03_26)),
    Effect.map((tools) =>
      tools.map((tool) => ({
        name: tool.name,
        description: tool.description ?? "",
        // The client fills in missing hints, so only a positive read-only hint is known to be real.
        ...(tool.annotations?.readOnlyHint ? { readOnly: true } : {}),
        ...((tool.title ?? tool.annotations?.title)
          ? { title: tool.title ?? tool.annotations?.title ?? "" }
          : {}),
        inputSchema: tool.inputSchema,
        outputSchema: tool.outputSchema,
      })),
    ),
    // A redirect could carry the configured headers to another site.
    Effect.provideService(FetchHttpClient.RequestInit, {
      redirect: "error",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      cache: "no-store",
    }),
    Effect.provide(FetchHttpClient.layer),
    // Trace headers would fail the server's CORS check, and spans would record its address.
    Effect.provideService(HttpClient.TracerPropagationEnabled, false),
    Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
    Effect.result,
  );

export default function McpServerTools({ endpoint }: { endpoint: McpToolsEndpoint }) {
  const [atom] = useState(() => Atom.make(listServerTools(endpoint)));
  const result = useAtomValue(atom);
  const retry = useAtomRefresh(atom);
  if (result._tag === "Failure") throw result.cause;
  if (result._tag !== "Success" || result.waiting) return <ToolBrowserLoading />;
  if (result.value._tag === "Failure") {
    const { reason } = result.value.failure;
    const signIn = reason._tag === "HttpError" && reason.status === 401;
    return (
      <div role="alert" className="flex flex-wrap items-center justify-between gap-2 p-5">
        <p className="text-muted-foreground">
          {signIn
            ? "This server needs a sign-in, so its tools can’t be listed here."
            : "Couldn’t load this server’s tools."}
        </p>
        {!signIn && (
          <Button size="sm" variant="outline" onClick={retry}>
            Retry
          </Button>
        )}
      </div>
    );
  }
  return (
    <ToolBrowser
      items={result.value.success}
      routers={[]}
      filterKey={`toolSearch:mcp:${endpoint.url}`}
      empty="This server has no tools."
    >
      {(tool) => <ToolSchemas tool={tool} />}
    </ToolBrowser>
  );
}
