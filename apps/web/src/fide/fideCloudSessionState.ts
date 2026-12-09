import { useFideSession } from "@fide-work/auth/react";
import { useConvexAuth } from "convex/react";
import { useEffect, useSyncExternalStore } from "react";

let signedIn = false;
let displayName: string | null = null;
const listeners = new Set<() => void>();

function setSessionState(nextSignedIn: boolean, nextDisplayName: string | null) {
  if (nextSignedIn === signedIn && nextDisplayName === displayName) return;
  signedIn = nextSignedIn;
  displayName = nextDisplayName;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Whether a Fide Cloud account is currently signed in and authenticated with Convex.
 * Safe to call anywhere, including desktop builds and tests without `FideCloudProvider`.
 */
export function useFideCloudSignedIn(): boolean {
  return useSyncExternalStore(subscribe, () => signedIn);
}

/** Current signed-in Fide account display name (name or email), or null outside Fide Cloud. */
export function readFideCloudUserDisplayName(): string | null {
  return displayName;
}

/** Mirrors Fide Cloud auth state into the external store while `FideCloudProvider` is mounted. */
export function FideCloudSessionTracker() {
  const session = useFideSession();
  const convex = useConvexAuth();
  const active =
    !session.isPending &&
    !session.error &&
    Boolean(session.data) &&
    !convex.isLoading &&
    convex.isAuthenticated;
  // Never fall back to raw email so email addresses are not leaked into agent prompts.
  const userName = active ? session.data?.user.name?.trim() || null : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes Fide Cloud auth availability to consumers outside FideAuthProvider
  useEffect(() => {
    setSessionState(active, userName);
  }, [active, userName]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resets signed-in flag when FideCloudProvider unmounts
  useEffect(() => () => setSessionState(false, null), []);

  return null;
}
