import { lazy } from "react";

// Mount the same lazy component during prefetch so the first tab also has its code ready.
export const GatewayTools = lazy(() => import("./GatewayTools"));
