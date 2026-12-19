import { msg, mSource } from "gt-react";
import type { GatewayConnectedClient, GatewayConnectedClientAccess } from "./gatewaySchemas";

export function describeClientAccess(
  access: GatewayConnectedClientAccess,
  resolve: typeof mSource = mSource,
): string {
  switch (access.kind) {
    case "all":
      return resolve(msg("Full access"));
    case "tools":
      return resolve(
        msg`Selected tools in ${{ value1: access.apps }} ${{ value2: access.apps === 1 ? "app" : "apps" }}`,
      );
    case "connection":
      return resolve(msg`Connection: ${{ value1: access.name }}`);
    case "api":
      return resolve(msg("Gateway API"));
    case "desktop":
      return resolve(msg("Desktop sign-in"));
  }
}

function clientName(client: GatewayConnectedClient, resolve: typeof mSource = mSource): string {
  return client.name?.trim() || resolve(msg("Unnamed MCP client"));
}

/**
 * Labels keyed by grant ID. Many environments sign in as "Fide", so a repeated name gains its
 * access, then its place among same-named grants by connection time.
 */
export function labelConnectedClients(
  clients: readonly GatewayConnectedClient[],
  resolve: typeof mSource = mSource,
): ReadonlyMap<string, string> {
  const byName = new Map<string, GatewayConnectedClient[]>();
  for (const client of clients) {
    const name = clientName(client, resolve);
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
      const key = `${name} (${describeClientAccess(client.access, resolve)})`;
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
