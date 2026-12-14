import { ConvexBetterAuthProvider } from "@convex-dev/better-auth/react";
import { useAction, useConvexAuth, useMutation } from "convex/react";
import { type FormEvent, type ReactNode, useEffect, useEffectEvent, useMemo, useState } from "react";

import { type FideWorkspaceRef, fideApi, fideErrorMessage } from "../api";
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
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
} from "@fide-work/ui";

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

interface PendingVerification {
  readonly token: string;
  readonly workspaceName: string;
  readonly invitedEmail: string;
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
  const requestVerification = useAction(fideApi.invites.requestVerification);
  const [verification, setVerification] = useState<PendingVerification | null>(null);
  const [codeSent, setCodeSent] = useState(false);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const settleInvite = useEffectEvent((token: string, result: Awaited<ReturnType<typeof acceptInvite>>) => {
    if (result.ok) {
      onAccepted(result.workspace);
    } else if (result.kind === "verification_required") {
      setVerification({
        token,
        workspaceName: result.workspaceName,
        invitedEmail: result.invitedEmail,
      });
      setCodeSent(false);
      setCode("");
      setError(null);
    } else {
      onError(result.message);
    }
    onSettled();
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
    void acceptInvite(token, accept).then((result) => settleInvite(token, result));
  }, [isAuthenticated, auth, accept]);

  async function sendCode() {
    if (!verification || busy) return;
    setBusy(true);
    setError(null);
    try {
      await requestVerification({ token: verification.token });
      setCodeSent(true);
    } catch (cause) {
      setError(fideErrorMessage(cause, "Could not send a verification code. Please try again."));
    } finally {
      setBusy(false);
    }
  }

  async function submitCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!verification || !code.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await acceptInvite(verification.token, accept, code.trim());
      if (result.ok) {
        setVerification(null);
        onAccepted(result.workspace);
      } else if (result.kind === "invalid_code") {
        setError(result.message);
      } else if (result.kind === "error") {
        setError(result.message);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={verification !== null}
      onOpenChange={(open) => {
        if (!open && !busy) setVerification(null);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Verify invited email</DialogTitle>
          <DialogDescription>
            {verification
              ? `This invitation to ${verification.workspaceName} was sent to ${verification.invitedEmail}. Verify that mailbox to join on your current Fide account without changing your sign-in email.`
              : null}
          </DialogDescription>
        </DialogHeader>
        {verification ? (
          codeSent ? (
            <form onSubmit={(event) => void submitCode(event)} className="flex flex-col gap-3">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="invite-verify-code">6-digit code</Label>
                <Input
                  id="invite-verify-code"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  placeholder="123456"
                  value={code}
                  disabled={busy}
                  onChange={(event) => setCode(event.target.value)}
                  required
                  autoFocus
                />
              </div>
              {error ? (
                <p role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              ) : null}
              <div className="flex justify-end gap-2">
                <Button type="button" variant="ghost" disabled={busy} onClick={() => void sendCode()}>
                  Resend code
                </Button>
                <Button type="submit" disabled={busy || !code.trim()}>
                  {busy ? "Verifying…" : "Join workspace"}
                </Button>
              </div>
            </form>
          ) : (
            <div className="flex flex-col gap-3">
              {error ? (
                <p role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              ) : null}
              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => setVerification(null)}
                >
                  Cancel
                </Button>
                <Button type="button" disabled={busy} onClick={() => void sendCode()}>
                  {busy ? "Sending…" : `Send code to ${verification.invitedEmail}`}
                </Button>
              </div>
            </div>
          )
        ) : null}
      </DialogContent>
    </Dialog>
  );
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
