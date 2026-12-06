import { useFideSession } from "@fide-work/auth/react";
import { useConvexAuth } from "convex/react";

import { fideAccountId, fideRelayUserId, type FideAuthSnapshot } from "./fideRelayAccount";

/**
 * The signed-in Fide account as `fideAccountId` reports it, the user the relay account service
 * observes (`fideRelayUserId`), and whether reading the session failed.
 */
export function useFideAccountId() {
  const session = useFideSession();
  const convex = useConvexAuth();
  const sessionFailed = !!session.error;
  const snapshot: FideAuthSnapshot = {
    sessionPending: session.isPending,
    sessionFailed,
    userId: session.data?.user.id ?? null,
    convexLoading: convex.isLoading,
    convexAuthenticated: convex.isAuthenticated,
  };
  return {
    accountId: fideAccountId(snapshot),
    relayUserId: fideRelayUserId(snapshot),
    sessionFailed,
  };
}
