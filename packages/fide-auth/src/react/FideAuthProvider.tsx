import { ConvexBetterAuthProvider } from "@convex-dev/better-auth/react";
import { useConvexAuth, useMutation } from "convex/react";
import { type ReactNode, useEffect, useEffectEvent, useMemo, useState } from "react";

import { type FideWorkspaceRef, fideApi } from "../api";
import { searchWithoutInvite } from "../inviteLink";
import { acceptInvite } from "./acceptInvite";
import { type FideAuth, hasPendingInvite, takePendingInvite } from "./createFideAuth";
import {
  FideAuthContext,
  type FideDialogs,
  FideDialogsContext,
  type FideWorkspaceIconPicker,
} from "./context";
import { SignInDialog } from "./FideSignInForm";
import { setSigningOut } from "./signOut";

export interface FideInviteOptions {
  /**
   * Origin of the host app, such as `window.location.origin`. Invite links open this origin, so
   * it must serve a page inside `FideAuthProvider`.
   */
  readonly origin: string;
  /** The invite this page was opened with was accepted. */
  readonly onAccepted: (workspace: FideWorkspaceRef) => void;
  /** Accepting the invite failed; `message` is written for the person who opened the link. */
  readonly onError: (message: string) => void;
}

export interface FideAuthProviderProps {
  readonly auth: FideAuth;
  readonly invites: FideInviteOptions;
  /**
   * Shown when creating a workspace to explain what switching to it means in the
   * host app.
   */
  readonly createWorkspaceNote?: ReactNode;
  /**
   * Called after creating a workspace, joining from the workspace dialog, or changing a
   * workspace's URL, so the host can navigate to its slug.
   */
  readonly onWorkspaceChange?: (workspace: FideWorkspaceRef) => void;
  /** Called after the signed-in user leaves a workspace, so the host can navigate away from it. */
  readonly onWorkspaceLeave?: (workspaceId: string) => void;
  /** The dialog the workspace settings open to pick an icon, emoji, or monogram. */
  readonly workspaceIconPicker: FideWorkspaceIconPicker;
  readonly children: ReactNode;
}

function requireOrigin(origin: string): string {
  if (!URL.canParse(origin) || new URL(origin).origin !== origin) {
    throw new Error(
      `FideAuthProvider: invites.origin must be an origin such as https://app.example, got "${origin}".`,
    );
  }
  return origin;
}

/**
 * Connects the host app to Fide: authenticates Convex with the Better Auth session, accepts the
 * invite the page was opened with, and mounts Fide's sign-in dialog over the host's content.
 */
export function FideAuthProvider({
  auth,
  invites,
  createWorkspaceNote,
  onWorkspaceChange,
  onWorkspaceLeave,
  workspaceIconPicker,
  children,
}: FideAuthProviderProps): ReactNode {
  const inviteOrigin = requireOrigin(invites.origin);
  const [signInOpen, setSignInOpen] = useState(false);
  const [invitePending, setInvitePending] = useState(() => hasPendingInvite(auth));
  const context = useMemo(
    () => ({
      auth,
      inviteOrigin,
      invitePending,
      createWorkspaceNote,
      onWorkspaceChange,
      onWorkspaceLeave,
      WorkspaceIconPicker: workspaceIconPicker,
    }),
    [
      auth,
      inviteOrigin,
      invitePending,
      createWorkspaceNote,
      onWorkspaceChange,
      onWorkspaceLeave,
      workspaceIconPicker,
    ],
  );
  const dialogs = useMemo<FideDialogs>(
    () => ({
      openSignIn: () => setSignInOpen(true),
    }),
    [],
  );
  return (
    <ConvexBetterAuthProvider client={auth.convex} authClient={auth.authClient}>
      <FideAuthContext value={context}>
        <FideDialogsContext value={dialogs}>
          {children}
          <InviteAcceptance
            auth={auth}
            onSettled={() => setInvitePending(false)}
            onAccepted={invites.onAccepted}
            onError={invites.onError}
          />
          <SigningOutReset />
          <SignInDialog open={signInOpen} onOpenChange={setSignInOpen} />
        </FideDialogsContext>
      </FideAuthContext>
    </ConvexBetterAuthProvider>
  );
}

/** Accepts the invite link this page was opened with once the visitor is signed in. */
function InviteAcceptance({
  auth,
  onSettled,
  onAccepted,
  onError,
}: {
  readonly auth: FideAuth;
  readonly onSettled: () => void;
  readonly onAccepted: FideInviteOptions["onAccepted"];
  readonly onError: FideInviteOptions["onError"];
}): ReactNode {
  const { isAuthenticated } = useConvexAuth();
  const accept = useMutation(fideApi.invites.accept);
  const run = useEffectEvent(async (token: string) => {
    try {
      const result = await acceptInvite(token, accept);
      if (result.ok) onAccepted(result.workspace);
      else onError(result.message);
    } finally {
      onSettled();
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs pending invite token with browser history and Convex accept mutation on auth transition
  useEffect(() => {
    if (!isAuthenticated) return;
    const token = takePendingInvite(auth);
    if (!token) return;
    const { pathname, search, hash } = window.location;
    window.history.replaceState(
      window.history.state,
      "",
      pathname + searchWithoutInvite(search) + hash,
    );
    void run(token);
  }, [isAuthenticated, auth]);
  return null;
}

/** Ends the signing-out state once Convex reports no session, so queries resume at the next sign-in. */
function SigningOutReset(): null {
  const { isLoading, isAuthenticated } = useConvexAuth();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears external signing-out flag once Convex auth settles as signed out
  useEffect(() => {
    if (!isLoading && !isAuthenticated) setSigningOut(false);
  }, [isLoading, isAuthenticated]);
  return null;
}
