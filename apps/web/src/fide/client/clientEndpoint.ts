import type { ProjectId } from "@t3tools/contracts";
import {
  isLocalLoopbackHost,
  isPrivateNetworkHost,
  isSharedAddressSpaceHost,
  isTailnetHost,
} from "@t3tools/shared/hostClassification";

export type ClientEndpointConnection = {
  readonly targetTag: string;
  readonly httpBaseUrl: string;
};

export type ClientApiEndpoint =
  | {
      readonly kind: "direct";
      readonly url: string;
      /** Who can reach `url`: anyone, the user's own network, or only the computer it names. */
      readonly reach: "public" | "network" | "loopback";
    }
  /** This client reaches the environment through a relay or SSH tunnel, whose address is its own. */
  | { readonly kind: "indirect"; readonly path: string };

function isDirectConnection(connection: ClientEndpointConnection): boolean {
  return (
    connection.targetTag === "PrimaryConnectionTarget" ||
    connection.targetTag === "BearerConnectionTarget"
  );
}

/**
 * Where an outside custom client sends Client API requests for a project, as far as this client
 * can tell. Only a direct connection's address is the environment's own; relay and SSH addresses are not.
 */
export function clientApiEndpoint(
  connection: ClientEndpointConnection,
  projectId: ProjectId,
): ClientApiEndpoint {
  const path = `/api/client/${encodeURIComponent(projectId)}`;
  if (!isDirectConnection(connection)) {
    return { kind: "indirect", path };
  }
  const base = new URL(connection.httpBaseUrl);
  const host = base.hostname;
  const reach = isLocalLoopbackHost(host)
    ? "loopback"
    : isPrivateNetworkHost(host) || isTailnetHost(host) || isSharedAddressSpaceHost(host)
      ? "network"
      : "public";
  return { kind: "direct", url: new URL(path, base.origin).toString(), reach };
}

/**
 * Direct A2A v1.0 JSON-RPC endpoint URL for a project, or `null` for non-direct relay/SSH
 * connections whose address is not the environment's own.
 */
export function a2aEndpointUrl(
  connection: ClientEndpointConnection,
  projectId: ProjectId,
): string | null {
  if (!isDirectConnection(connection)) {
    return null;
  }
  const base = new URL(connection.httpBaseUrl);
  return new URL(`/a2a/${encodeURIComponent(projectId)}`, base.origin).toString();
}

/**
 * Direct A2A v1.0 Agent Card URL for a project, or `null` for non-direct relay/SSH connections
 * whose address is not the environment's own.
 */
export function a2aAgentCardUrl(
  connection: ClientEndpointConnection,
  projectId: ProjectId,
): string | null {
  if (!isDirectConnection(connection)) {
    return null;
  }
  const base = new URL(connection.httpBaseUrl);
  return new URL(
    `/a2a/${encodeURIComponent(projectId)}/.well-known/agent-card.json`,
    base.origin,
  ).toString();
}

/** The environment's MCP URL, or `null` for non-direct relay/SSH connections. */
export function mcpEndpointUrl(connection: ClientEndpointConnection): string | null {
  if (!isDirectConnection(connection)) {
    return null;
  }
  return new URL("/mcp", new URL(connection.httpBaseUrl).origin).toString();
}
