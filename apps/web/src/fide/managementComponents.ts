import { lazyRouteComponent } from "@tanstack/react-router";

// Share the router's preloadable components so a warmed page renders without suspending.
export const T3AccountMenu = lazyRouteComponent(() => import("./T3AccountMenu"));
export const T3Account = lazyRouteComponent(() => import("./T3Account"));
export const ClerkProfile = lazyRouteComponent(() => import("./ClerkProfile"));
export const WorkspaceTools = lazyRouteComponent(() => import("./gateway/WorkspaceTools"));
