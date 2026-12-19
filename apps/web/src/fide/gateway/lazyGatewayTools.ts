import { lazy } from "react";

export const gatewayTabs = ["Apps", "Accounts", "Connections"] as const;
export type GatewayTab = (typeof gatewayTabs)[number];

// Mount the same lazy component during prefetch so the first tab also has its code ready.
export const GatewayTools = lazy(() => import("./GatewayTools"));
