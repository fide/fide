import { signOutOfFide, useFideAuth, useFideSession } from "@fide-work/auth/react";
import { useNavigate } from "@tanstack/react-router";
import { useConvexAuth } from "convex/react";
import { useState } from "react";

import { SettingsRow } from "~/components/settings/settingsLayout";
import { Button } from "~/components/ui/button";
import { useFideActiveWorkspace } from "./useFideActiveWorkspace";
import { useSignedInQuery } from "./useSignedInQuery";
import { cloudApi } from "./convexApi";
import type { EnvironmentPresentation } from "~/state/environments";
import { FideSandboxRow } from "./FideSandboxRow";
import { fideCloudAuth } from "./FideCloudProvider";
import { FideWelcomeDialog } from "./FideWelcomeDialog";

/**
 * Rows for signing in to Fide and for the cloud environments of the signed-in workspace. They sit
 * inside an environments list, so each cloud environment is an environment like any other.
 * Renders nothing without Fide Cloud.
 */
type AddRoute = (environment: EnvironmentPresentation) => void;

/** `onAddRoute` opens the environments page's Add route dialog; without it, routes are not shown. */
export function FideSandboxList({
  autoConnect = false,
  onAddRoute,
}: {
  readonly autoConnect?: boolean;
  readonly onAddRoute?: AddRoute;
}) {
  if (!fideCloudAuth) return null;
  return <SessionRows autoConnect={autoConnect} onAddRoute={onAddRoute} />;
}

function SessionRows({
  autoConnect,
  onAddRoute,
}: {
  readonly autoConnect: boolean;
  readonly onAddRoute: AddRoute | undefined;
}) {
  const session = useFideSession();
  const convex = useConvexAuth();
  const signedIn = Boolean(session.data && convex.isAuthenticated);
  if (session.isPending || (session.data && convex.isLoading)) {
    return <SettingsRow title="Fide account" description="Checking your session…" />;
  }
  if (session.error) {
    return (
      <SettingsRow
        title="Fide account"
        status={
          <p role="alert" className="text-destructive">
            Could not check your session. Check your connection and try again.
          </p>
        }
      />
    );
  }
  if (signedIn && session.data) {
    return <SignedIn autoConnect={autoConnect} onAddRoute={onAddRoute} />;
  }
  if (session.data) {
    return (
      <AccountRow
        email={session.data.user.email}
        error="Your account is signed in, but Fide could not authenticate."
      />
    );
  }
  return <SignInRow />;
}

function SignInRow() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <SettingsRow
        title="Sign in with Fide"
        description="Use your Fide account to run agents in cloud sandboxes. Fide works on your own machines without an account."
        control={
          <Button size="sm" onClick={() => setOpen(true)}>
            Sign in
          </Button>
        }
      />
      <FideWelcomeDialog open={open} onOpenChange={setOpen} />
    </>
  );
}

function AccountRow({ email, error }: { readonly email: string; readonly error: string }) {
  const { authClient } = useFideAuth();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  async function signOut() {
    setBusy(true);
    setSignOutError(null);
    try {
      const result = await signOutOfFide(authClient);
      if (result.error) setSignOutError(result.error.message || "Could not sign out. Try again.");
      else await navigate({ to: "/" });
    } catch {
      setSignOutError("Could not reach the sign-in service. Try again.");
    }
    setBusy(false);
  }
  const problem = signOutError ?? error;
  return (
    <SettingsRow
      title="Fide account"
      description={email}
      status={
        problem ? (
          <p role="alert" className="text-destructive">
            {problem}
          </p>
        ) : null
      }
      control={
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void signOut()}>
          {busy ? "Signing out…" : "Sign out"}
        </Button>
      }
    />
  );
}

/** Cloud environments of the current workspace; the settings sidebar footer owns account and workspace switching. */
function SignedIn({
  autoConnect,
  onAddRoute,
}: {
  readonly autoConnect: boolean;
  readonly onAddRoute: AddRoute | undefined;
}) {
  const { workspaces, workspace } = useFideActiveWorkspace();
  return (
    <>
      {!workspaces ? (
        <SettingsRow title="Environments" description="Loading workspace…" />
      ) : !workspace ? (
        <SettingsRow title="No workspace" description="Create a workspace to use sandboxes." />
      ) : (
        <CloudEnvironments
          key={workspace.publicId}
          workspacePublicId={workspace.publicId}
          canManage={workspace.role === "owner"}
          autoConnect={autoConnect}
          onAddRoute={onAddRoute}
        />
      )}
    </>
  );
}

function CloudEnvironments({
  workspacePublicId,
  canManage,
  autoConnect,
  onAddRoute,
}: {
  readonly onAddRoute: AddRoute | undefined;
  readonly workspacePublicId: string;
  /** Owners create and manage sandboxes; members connect to them and pause or resume them. */
  readonly canManage: boolean;
  readonly autoConnect: boolean;
}) {
  const { isAuthenticated } = useConvexAuth();
  const environments = useSignedInQuery(
    cloudApi.environments.list,
    isAuthenticated ? { workspacePublicId } : "skip",
  );
  return (
    <>
      {environments === undefined ? (
        <SettingsRow title="Sandboxes" description="Loading…" />
      ) : environments.length === 0 ? (
        <SettingsRow
          title="No sandboxes"
          description={
            canManage
              ? "Choose Add environment to create one."
              : "A workspace owner can create one."
          }
        />
      ) : (
        environments.map((environment) => (
          <FideSandboxRow
            key={environment.publicId}
            environment={environment}
            workspacePublicId={workspacePublicId}
            canManage={canManage}
            autoConnect={autoConnect && environments.length === 1}
            onAddRoute={onAddRoute}
          />
        ))
      )}
    </>
  );
}
