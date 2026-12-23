import type { GatewayConnectedClient, GatewayConnectedClientAccess } from "./gatewaySchemas";

export function describeClientAccess(access: GatewayConnectedClientAccess): string {
  switch (access.kind) {
    case "all":
      return "Full access";
    case "tools":
      return `Selected tools in ${access.apps} ${access.apps === 1 ? "app" : "apps"}`;
    case "connection":
      return access.name;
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
  environmentLabels?: ReadonlyMap<string, string>,
): ReadonlyMap<string, string> {
  const byName = new Map<string, GatewayConnectedClient[]>();
  for (const client of clients) {
    const environment = client.environment;
    const name = environment
      ? `${clientName(client)} · ${environmentLabels?.get(environment.id) ?? environment.label}`
      : clientName(client);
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
      const key = client.environment ? name : `${name} (${describeClientAccess(client.access)})`;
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

// Never group by display name. A renamed or missing connection can still have a grant.
export function signInsFor(
  clients: readonly GatewayConnectedClient[],
  target:
    | { kind: "full" }
    | { kind: "connection"; id: string }
    | { kind: "other"; ids: ReadonlySet<string> },
) {
  return clients.filter(({ access }) => {
    if (target.kind === "full") return access.kind === "all";
    if (target.kind === "connection")
      return access.kind === "connection" && access.connection === target.id;
    return (
      access.kind !== "all" && (access.kind !== "connection" || !target.ids.has(access.connection))
    );
  });
}
