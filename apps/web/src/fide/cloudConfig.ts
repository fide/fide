import { isElectron } from "~/env";

/**
 * Same-origin path the fide.work Worker forwards to the Fide auth backend. T3 environments
 * already own `/api/auth`, so Fide cannot use that path.
 */
export const FIDE_CLOUD_AUTH_PATH = "/fide/api/auth";

const convexUrl = import.meta.env.VITE_CONVEX_URL?.trim() || null;

/**
 * The Fide backend URL, or null when this build runs without Fide Cloud. Desktop has no
 * same-origin auth proxy, so Fide Cloud is web-only.
 */
export const fideCloudConvexUrl: string | null = isElectron ? null : convexUrl;

/**
 * Names the token `relayToken.mint` returns, for `resolveRelayClerkTokenOptions`. The Fide
 * relay token has one audience, so there is nothing else to select.
 */
export const FIDE_RELAY_TOKEN_TEMPLATE = "fide-relay";
