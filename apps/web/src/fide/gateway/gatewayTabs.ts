export const gatewayTabs = ["Apps", "Accounts"] as const;
export type GatewayTab = (typeof gatewayTabs)[number];

export function gatewayTabHash(tab: GatewayTab) {
  return tab.toLowerCase();
}

export function skillHash(name: string) {
  return "skills/" + encodeURIComponent(name);
}

export function skillDetail(hash: string) {
  if (!hash.startsWith("skills/")) return null;
  try {
    return decodeURIComponent(hash.slice("skills/".length)) || null;
  } catch {
    return null;
  }
}

// Tab hashes persist across scope changes. One-time settings search targets do not.
export function toolsScopeHash({ pathname, hash }: { pathname: string; hash: string }) {
  return pathname === "/settings/tools" &&
    (connectionDetail(hash) ||
      hash === "skills" ||
      skillDetail(hash) !== null ||
      gatewayTabs.some((tab) => gatewayTabHash(tab) === hash))
    ? hash
    : "";
}

export const connectionTabs = {
  details: "Details",
  projects: "Projects",
  connect: "Connect",
  authorizations: "Authorizations",
} as const;
export type ConnectionTab = keyof typeof connectionTabs;

export function connectionHash(
  workspace: string,
  id: string | null,
  tab: ConnectionTab = "details",
) {
  return `servers/${workspace}/${id === null ? "full" : "named/" + id}/${tab}`;
}

export function connectionDetail(hash: string) {
  const match = /^servers\/([\w-]+)\/(?:full|named\/([\w-]+))\/([\w-]+)$/.exec(hash);
  if (!match) return null;
  const [, workspace, id, tab] = match;
  if (!workspace || !tab || !Object.hasOwn(connectionTabs, tab)) return null;
  return { workspace, id: id ?? null, tab: tab as ConnectionTab };
}
