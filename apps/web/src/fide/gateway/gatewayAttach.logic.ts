import type { McpServerConfig } from "@t3tools/contracts";
import { listAppAccountRequirements } from "./gatewayApps.logic";
import type { GatewayMcpConnection, GatewayResourceApp } from "./gatewaySchemas";

const RESERVED_SERVER_NAMES = new Set(["fide"]);

export type SharedEligibilityResult =
  | { readonly eligible: true }
  | { readonly eligible: false; readonly reason: string };

/**
 * UI guardrail for attaching a workspace Connection to a Shared environment:
 * every App in the Connection must have `everyone` audience and use only app-linked or
 * credential-free run targets (`{ kind: "app" }`), rejecting `private`, `groups`, personal
 * `user` accounts (`{ kind: "account", id }`), unknown apps, and empty connections (fail closed).
 */
export function evaluateSharedEnvironmentEligibility(
  connection: GatewayMcpConnection,
  resourceAppsById: ReadonlyMap<string, GatewayResourceApp>,
): SharedEligibilityResult {
  if (connection.policy.apps.length === 0) {
    return { eligible: false, reason: "Connection has no apps configured." };
  }
  for (const appEntry of connection.policy.apps) {
    const resource = resourceAppsById.get(appEntry.app);
    if (!resource) {
      return {
        eligible: false,
        reason: "Includes an app that is no longer available in this workspace.",
      };
    }
    if (resource.access.audience.kind === "private") {
      return {
        eligible: false,
        reason: `${resource.app.name} is shared with Only me.`,
      };
    }
    if (resource.access.audience.kind === "groups") {
      return {
        eligible: false,
        reason: `${resource.app.name} is restricted to specific groups.`,
      };
    }
    if (appEntry.runsAs.length === 0) {
      return {
        eligible: false,
        reason: `${resource.app.name} has no valid account target.`,
      };
    }
    const hasUserScopedRequirement = listAppAccountRequirements(resource.app).some(
      (req) => req.scope === "user",
    );
    if (hasUserScopedRequirement || appEntry.runsAs.some((target) => target.kind !== "app")) {
      return {
        eligible: false,
        reason: `${resource.app.name} uses a personal account.`,
      };
    }
  }
  return { eligible: true };
}

export interface PartitionedConnections {
  readonly eligible: readonly GatewayMcpConnection[];
  readonly excluded: ReadonlyArray<{
    readonly connection: GatewayMcpConnection;
    readonly reason: string;
  }>;
}

export function partitionConnectionsForEnvironment(
  connections: readonly GatewayMcpConnection[],
  resourceApps: readonly GatewayResourceApp[],
  isSharedEnvironment: boolean,
): PartitionedConnections {
  if (!isSharedEnvironment) {
    return { eligible: connections, excluded: [] };
  }
  const byId = new Map(resourceApps.map((entry) => [entry.app.id, entry]));
  const eligible: GatewayMcpConnection[] = [];
  const excluded: Array<{ readonly connection: GatewayMcpConnection; readonly reason: string }> = [];
  for (const connection of connections) {
    const verdict = evaluateSharedEnvironmentEligibility(connection, byId);
    if (verdict.eligible) {
      eligible.push(connection);
    } else {
      excluded.push({ connection, reason: verdict.reason });
    }
  }
  return { eligible, excluded };
}

function slugifyServerName(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

export function deriveWorkspaceConnectionServerName(
  connection: Pick<GatewayMcpConnection, "id" | "name">,
  takenNames: ReadonlySet<string>,
): string {
  const takenLower = new Set<string>(RESERVED_SERVER_NAMES);
  for (const name of takenNames) takenLower.add(name.toLowerCase());
  const base = slugifyServerName(connection.name) || slugifyServerName(connection.id) || "workspace-connection";
  if (!takenLower.has(base)) return base;
  for (let suffix = 2; suffix < 10_000; suffix += 1) {
    const candidate = `${base}-${suffix}`;
    if (!takenLower.has(candidate)) return candidate;
  }
  return `${base}-${Date.now()}`;
}

export function buildWorkspaceConnectionMcpConfig(connectionUrl: string): McpServerConfig {
  return {
    enabled: true,
    transport: {
      type: "http",
      url: connectionUrl,
      headers: [],
    },
  };
}
