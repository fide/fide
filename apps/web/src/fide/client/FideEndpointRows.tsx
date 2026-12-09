import { ProjectId, type EnvironmentId, type FideExternalProtocol } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import * as Option from "effect/Option";
import { CheckIcon, CopyIcon } from "lucide-react";

import { readCachedCloudLinkState } from "~/cloud/cloudLinkState";
import { Button } from "~/components/ui/button";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { relayEnvironmentDiscovery } from "~/state/relay";
import { usePreparedConnection } from "~/state/session";

import {
  a2aAgentCardUrl,
  a2aEndpointUrl,
  clientApiEndpoint,
  mcpEndpointUrl,
  type ClientEndpointConnection,
} from "./clientEndpoint";

/** Stands in for a project ID so one URL shows the shape shared by every project in scope. */
const PATTERN_PROJECT_ID = ProjectId.make("PROJECT_ID");
const toPattern = (location: string) => location.replace(PATTERN_PROJECT_ID, "<projectId>");

function useEndpointConnection(environmentId: EnvironmentId): ClientEndpointConnection | null {
  const prepared = Option.getOrNull(usePreparedConnection(environmentId));
  const discovery = useAtomValue(relayEnvironmentDiscovery.stateValueAtom);
  if (prepared === null) return null;
  if (prepared.target._tag === "RelayConnectionTarget") {
    const relayEndpoint = discovery.environments.get(environmentId)?.environment.endpoint;
    if (relayEndpoint?.providerKind === "cloudflare_tunnel") {
      return { targetTag: "PrimaryConnectionTarget", httpBaseUrl: relayEndpoint.httpBaseUrl };
    }
    const cachedTunnel = readCachedCloudLinkState({ environmentId })?.tunnelHostname;
    if (cachedTunnel) {
      return { targetTag: "PrimaryConnectionTarget", httpBaseUrl: `https://${cachedTunnel}` };
    }
  }
  return { targetTag: prepared.target._tag, httpBaseUrl: prepared.httpBaseUrl };
}

/** The one project a row set names, or `null` when it covers several or every project. */
const singleProject = (projectIds: ReadonlyArray<ProjectId> | null) =>
  projectIds !== null && projectIds.length === 1 ? projectIds[0]! : null;

export function CopyableUrlRow({
  label,
  url,
  copyLabel,
}: {
  readonly label: string;
  readonly url: string;
  readonly copyLabel: string;
}) {
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  return (
    <div className="flex min-w-0 items-center gap-2 rounded-lg border border-border bg-muted/50 px-3 py-2">
      <span className="shrink-0 text-xs text-muted-foreground">{label}</span>
      <span className="min-w-0 flex-1 truncate font-mono text-xs text-foreground">{url}</span>
      <Button
        type="button"
        size="icon-xs"
        variant="ghost"
        aria-label={copyLabel}
        onClick={() => copyToClipboard(url)}
      >
        {isCopied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
      </Button>
    </div>
  );
}

function DirectOriginRequired({
  service,
  paths,
}: {
  service: string;
  paths: ReadonlyArray<string>;
}) {
  return (
    <div className="space-y-1 text-xs text-muted-foreground">
      <p>Use this environment&apos;s public HTTPS origin with the {service} path below:</p>
      {paths.map((path) => (
        <p key={path} className="font-mono text-foreground">
          {path}
        </p>
      ))}
    </div>
  );
}

export function McpEndpointRow({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const connection = useEndpointConnection(environmentId);
  if (connection === null) return null;
  const url = mcpEndpointUrl(connection);
  return url === null ? (
    <DirectOriginRequired service="MCP" paths={["/mcp"]} />
  ) : (
    <CopyableUrlRow label="MCP endpoint" url={url} copyLabel="Copy MCP endpoint URL" />
  );
}

/** Client SDK endpoint for one project, or the shared pattern when `projectIds` is several or `null` (all). */
export function ClientApiEndpointRows({
  environmentId,
  projectIds,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectIds: ReadonlyArray<ProjectId> | null;
}) {
  const connection = useEndpointConnection(environmentId);
  if (connection === null) return null;
  const endpoint = clientApiEndpoint(connection, singleProject(projectIds) ?? PATTERN_PROJECT_ID);
  if (endpoint.kind === "indirect") {
    return <DirectOriginRequired service="Client API" paths={[toPattern(endpoint.path)]} />;
  }
  return (
    <div className="space-y-1.5">
      <CopyableUrlRow
        label="Client SDK endpoint"
        url={toPattern(endpoint.url)}
        copyLabel="Copy Client SDK endpoint URL"
      />
      {endpoint.reach !== "public" ? (
        <p className="text-xs text-muted-foreground">
          {endpoint.reach === "loopback" ? "Loopback only." : "Local network only."} Use this
          environment&apos;s public HTTPS origin for remote apps.
        </p>
      ) : null}
    </div>
  );
}

/** A2A endpoint (and Agent Card, for one project), or the shared endpoint pattern for several or all. */
export function A2AEndpointRows({
  environmentId,
  projectIds,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectIds: ReadonlyArray<ProjectId> | null;
}) {
  const connection = useEndpointConnection(environmentId);
  if (connection === null) return null;
  const projectId = singleProject(projectIds);
  const endpointUrl = a2aEndpointUrl(connection, projectId ?? PATTERN_PROJECT_ID);
  const agentCardUrl = projectId === null ? null : a2aAgentCardUrl(connection, projectId);
  if (endpointUrl === null) {
    const encoded = projectId === null ? "<projectId>" : encodeURIComponent(projectId);
    return (
      <DirectOriginRequired
        service="A2A"
        paths={[
          `/a2a/${encoded}`,
          ...(projectId === null ? [] : [`/a2a/${encoded}/.well-known/agent-card.json`]),
        ]}
      />
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <CopyableUrlRow
        label="A2A endpoint"
        url={toPattern(endpointUrl)}
        copyLabel="Copy A2A endpoint URL"
      />
      {agentCardUrl !== null ? (
        <CopyableUrlRow label="Agent Card" url={agentCardUrl} copyLabel="Copy Agent Card URL" />
      ) : null}
    </div>
  );
}

/** The endpoints a key can be used at, one set per protocol it lists. */
export function KeyEndpointRows({
  environmentId,
  protocols,
  projectIds,
}: {
  readonly environmentId: EnvironmentId;
  readonly protocols: ReadonlyArray<FideExternalProtocol>;
  /** The projects the key reaches; `null` means every project. */
  readonly projectIds: ReadonlyArray<ProjectId> | null;
}) {
  return (
    <div className="flex flex-col gap-2">
      {protocols.includes("mcp") ? <McpEndpointRow environmentId={environmentId} /> : null}
      {protocols.includes("sdk") ? (
        <ClientApiEndpointRows environmentId={environmentId} projectIds={projectIds} />
      ) : null}
      {protocols.includes("a2a") ? (
        <A2AEndpointRows environmentId={environmentId} projectIds={projectIds} />
      ) : null}
    </div>
  );
}

/** The `@fide-work/client/server` snippet for the same endpoint(s) `ClientApiEndpointRows` shows. */
export function ClientSdkSnippet({
  environmentId,
  projectIds,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectIds: ReadonlyArray<ProjectId> | null;
}) {
  const connection = useEndpointConnection(environmentId);
  if (connection === null) return null;
  const single = singleProject(projectIds);
  const endpoint = clientApiEndpoint(connection, single ?? PATTERN_PROJECT_ID);
  const baseUrl = toPattern(endpoint.kind === "direct" ? endpoint.url : endpoint.path);
  const comment =
    single === null
      ? "// The same FIDE_CLIENT_KEY works for every project in scope.\n// Swap <projectId> in baseUrl to choose the project.\n"
      : "";
  return (
    <pre className="overflow-x-auto rounded-md border border-border/60 bg-muted/40 px-3 py-2 font-mono text-xs text-foreground">
      {`import { mintThreadToken } from "@fide-work/client/server";

${comment}const session = await mintThreadToken({
  baseUrl: "${baseUrl}",
  apiKey: process.env.FIDE_CLIENT_KEY!,
});`}
    </pre>
  );
}
