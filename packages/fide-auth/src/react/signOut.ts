import { desktopSocial } from "./createFideAuth";

import { useQuery } from "convex/react";
import type { FunctionArgs, FunctionReference, FunctionReturnType } from "convex/server";
import { useSyncExternalStore } from "react";

import type { FideAuthClient } from "./createFideAuth";

// Signing out deletes the session on the server, which reruns every live query as signed out and
// logs "Unauthenticated" for each. The queries must unsubscribe before that request is sent, so
// the flag is set first and stays set until Convex reports the session as gone.
let signingOut = false;
const listeners = new Set<() => void>();

export function setSigningOut(value: boolean): void {
  if (signingOut === value) return;
  signingOut = value;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** True from the start of `signOutOfFide` until the session is gone. */
export function useFideSigningOut(): boolean {
  return useSyncExternalStore(subscribe, () => signingOut);
}

/**
 * `useQuery` that unsubscribes while signing out. Pass "skip" while signed out, as with
 * `useQuery`.
 */
export function useFideQuery<Query extends FunctionReference<"query">>(
  query: Query,
  args: FunctionArgs<Query> | "skip",
): FunctionReturnType<Query> | undefined {
  return useQuery(query, useFideSigningOut() ? "skip" : args);
}

/**
 * Signs out of Fide. Use it instead of `authClient.signOut()` so live queries stop first. Behaves
 * like `authClient.signOut()` otherwise, including its result and thrown errors.
 */
export async function signOutOfFide(
  authClient: FideAuthClient,
): Promise<Awaited<ReturnType<FideAuthClient["signOut"]>>> {
  setSigningOut(true);
  try {
    // Let React commit the skipped queries and Convex send their unsubscribes before the session is deleted.
    // oxlint-disable-next-line effecttsgo/global-timers -- let the React commit leave this browser task before deleting the session
    await new Promise((resolve) => setTimeout(resolve, 0));
    await desktopSocial.get(authClient)?.clear();
    const result = await authClient.signOut();
    if (result.error) setSigningOut(false);
    return result;
  } catch (cause) {
    setSigningOut(false);
    throw cause;
  }
}
