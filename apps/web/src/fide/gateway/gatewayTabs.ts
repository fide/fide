export const gatewayTabs = ["Apps", "Accounts", "Connections"] as const;
export type GatewayTab = (typeof gatewayTabs)[number];

export function gatewayTabHash(tab: GatewayTab) {
  return tab.toLowerCase();
}

// Tab hashes persist across scope changes. One-time settings search targets do not.
export function toolsScopeHash({ pathname, hash }: { pathname: string; hash: string }) {
  return pathname === "/settings/tools" &&
    (hash === "skills" || gatewayTabs.some((tab) => gatewayTabHash(tab) === hash))
    ? hash
    : "";
}
