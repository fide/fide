import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { isBuiltInFideApp } from "../gatewayAppIcon.logic";
import type { GatewayApp, GatewayMcpConnection } from "../gatewaySchemas";
import { connectionServerName, readAssignment } from "../manageProjects.logic";

/**
 * A workspace server, other than Full access, that already lets agents in the project create apps.
 * One that limits the Fide app's tools does not count, because deploying may be left out.
 */
export function findFideAppServer(input: {
  workspacePublicId: string;
  url: string;
  settings: Pick<ServerSettings, "mcpServers" | "projectSettingsOverrides">;
  projectId: ProjectId;
  connections: readonly GatewayMcpConnection[];
  apps: readonly Pick<GatewayApp, "id" | "copiedFrom">[];
}) {
  const fideApps = new Set(input.apps.filter(isBuiltInFideApp).map((app) => app.id));
  for (const connection of input.connections) {
    if (!connection.policy.apps.some((e) => fideApps.has(e.app) && e.tools.kind === "all"))
      continue;
    const name = connectionServerName(input.workspacePublicId, connection.id);
    const assigned = readAssignment(input.settings, name, input.url);
    if (assigned === "all" || assigned?.includes(input.projectId))
      return { name, label: connection.name, assigned };
  }
  return null;
}
