import { isElectron } from "~/env";

/**
 * Same-origin path the fide.work Worker forwards to the Fide auth backend. T3 environments
 * already own `/api/auth`, so Fide cannot use that path.
 */
export const FIDE_CLOUD_AUTH_PATH = "/fide/api/auth";

export const isT3Desktop = isElectron && window.location.protocol === "t3code:";

/** The Fide backend URL, or null when this build runs without Fide Cloud. */
export const fideCloudConvexUrl: string | null = import.meta.env.VITE_CONVEX_URL?.trim() || null;

/**
 * Origin of the Fide web app, which serves the auth proxy and the links Fide shares. Desktop runs
 * at `fide://app`, so it signs in through the hosted app across origins (see `crossDomain` in
 * `createFideAuth`); `apps/desktop/vite.config.ts` gives the main process the same origin.
 */
export function fideCloudOrigin(): string {
  if (!isElectron) return window.location.origin;
  const hostedAppUrl = import.meta.env.VITE_HOSTED_APP_URL?.trim();
  if (!hostedAppUrl) {
    // A default here could pair one deployment's sign-in with another's backend.
    throw new Error(
      "Set VITE_HOSTED_APP_URL to the Fide web app for VITE_CONVEX_URL's deployment, such as https://fide.work: desktop signs in through its auth proxy.",
    );
  }
  return new URL(hostedAppUrl).origin;
}

/**
 * Names the token `relayToken.mint` returns, for `resolveRelayClerkTokenOptions`. The Fide
 * relay token has one audience, so there is nothing else to select.
 */
export const FIDE_RELAY_TOKEN_TEMPLATE = "fide-relay";
