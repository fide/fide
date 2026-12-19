import { ConvexReactClient } from "convex/react";
import { createDesktopAuth } from "./desktopAuth";
import { fideConvexUrl, fideOrigin } from "./fideConfig";

export type DesktopAuthClient = ReturnType<typeof createDesktopAuth>;

export const singletonAuth: DesktopAuthClient | null = fideOrigin
  ? createDesktopAuth(fideOrigin)
  : null;
export const singletonConvex: ConvexReactClient | null = fideConvexUrl
  ? new ConvexReactClient(fideConvexUrl)
  : null;
