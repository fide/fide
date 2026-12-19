import type { GatewayConnectedClient, GatewayConnectedClientAccess } from "./gatewaySchemas";

export function describeClientAccess(access: GatewayConnectedClientAccess): string {
  switch (access.kind) {
    case "all":
      return "Full access";
    case "tools":
      return `Selected tools in ${access.apps} ${access.apps === 1 ? "app" : "apps"}`;
    case "connection":
      return `Connection: ${access.name}`;
    case "api":
      return "Gateway API";
    case "desktop":
      return "Desktop sign-in";
  }
}

function clientName(client: GatewayConnectedClient): string {
  return client.name?.trim() || "Unnamed MCP client";
}

/**
 * Labels keyed by grant ID. Many environments sign in as "Fide", so a repeated name gains its
 * access, then its place among same-named grants by connection time.
 */
export function labelConnectedClients(
  clients: readonly GatewayConnectedClient[],
): ReadonlyMap<string, string> {
  const byName = new Map<string, GatewayConnectedClient[]>();
  for (const client of clients) {
    const name = clientName(client);
    byName.set(name, [...(byName.get(name) ?? []), client]);
  }
  const labels = new Map<string, string>();
  for (const [name, group] of byName) {
    if (group.length === 1) {
      labels.set(group[0]!.id, name);
      continue;
    }
    const byAccess = new Map<string, GatewayConnectedClient[]>();
    for (const client of group) {
      const key = `${name} (${describeClientAccess(client.access)})`;
      byAccess.set(key, [...(byAccess.get(key) ?? []), client]);
    }
    for (const [label, same] of byAccess) {
      if (same.length === 1) {
        labels.set(same[0]!.id, label);
        continue;
      }
      [...same]
        .toSorted((a, b) => a.connectedAt.localeCompare(b.connectedAt) || a.id.localeCompare(b.id))
        .forEach((client, index) => labels.set(client.id, `${label} #${index + 1}`));
    }
  }
  return labels;
}
