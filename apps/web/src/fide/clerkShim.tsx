import { signOutOfFide, useFideAuth, useFideDialogs } from "@fide-work/auth/react";
import type { ReactNode } from "react";

import { toastManager } from "~/components/ui/toast";
import { type FideOpenUserProfileProps, openFideAccountPages } from "./FideAccountPagesDialog";
import { mintFideRelayToken } from "./fideRelayAccount";
import { useFideAccountId } from "./useFideAccountId";
import { useFideActiveWorkspace } from "./useFideActiveWorkspace";

// Fide's build resolves `@clerk/react` and Clerk's Electron modules to this file (vite/fide.ts), so the Connect UI's
// Clerk hooks read the Fide session. It supplies only what apps/web/src calls. Typechecking checks
// the callers against Clerk's types, not this file, so a missing member fails at its call site.

/** Mints a relay token for the workspace that is active when it is called. */
function useRelayTokenReader() {
  const { convex } = useFideAuth();
  const workspacePublicId = useFideActiveWorkspace().workspace?.publicId;
  return () => {
    if (!workspacePublicId) {
      return Promise.reject(new Error("Select a workspace before connecting this machine."));
    }
    return mintFideRelayToken(convex, workspacePublicId);
  };
}

/** Clerk's `useAuth`. Pending sessions do not exist for Fide accounts, so the option is ignored. */
export function useAuth(_options?: { readonly treatPendingAsSignedOut?: boolean }) {
  const readToken = useRelayTokenReader();
  const { accountId } = useFideAccountId();
  return {
    isLoaded: accountId !== undefined,
    isSignedIn: accountId === undefined ? undefined : accountId !== null,
    userId: accountId,
    // Always a fresh token: callers that cache read it through the managed relay session.
    getToken: async (_options?: { readonly template?: string; readonly skipCache?: boolean }) =>
      accountId ? await readToken() : null,
  };
}

/** The slice of Clerk's `useClerk` the Connect UI calls. */
export function useClerk() {
  const { authClient } = useFideAuth();
  const readToken = useRelayTokenReader();
  const { openSignIn } = useFideDialogs();
  const { accountId, sessionFailed } = useFideAccountId();
  return {
    status: (sessionFailed ? "error" : accountId === undefined ? "loading" : "ready") as
      | "error"
      | "loading"
      | "ready",
    openSignIn: (_props?: object) => openSignIn(),
    signOut: async (options?: { readonly redirectUrl?: string }) => {
      const result = await signOutOfFide(authClient);
      if (result.error) throw new Error(result.error.message || "Could not sign out.");
      if (options?.redirectUrl) window.location.assign(options.redirectUrl);
    },
    openUserProfile: (props?: FideOpenUserProfileProps) => {
      if (!openFideAccountPages(props)) {
        toastManager.add({
          type: "error",
          title: "Fide account pages are not available here.",
        });
      }
    },
    session: accountId ? { getToken: (_options?: object) => readToken() } : null,
  };
}

function UserProfilePage(_props: {
  readonly label: string;
  readonly labelIcon: ReactNode;
  readonly url: string;
  readonly children?: ReactNode;
}): null {
  return null;
}

/** Fide shows its own account menu, so Clerk's avatar renders nothing. */
export const UserButton = Object.assign(
  function UserButton(_props: {
    readonly appearance?: unknown;
    readonly children?: ReactNode;
  }): null {
    return null;
  },
  { UserProfilePage },
);

/** `@clerk/electron/passkeys`, which only `ClerkProvider` reads. */
export const passkeys = undefined;

export function ClerkProvider(): never {
  throw new Error(
    "Fide does not use Clerk. Unset VITE_CLERK_PUBLISHABLE_KEY; Fide sign-in provides the Connect session.",
  );
}
