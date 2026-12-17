import { useGatewayAtoms } from "./gatewayQueries";
import type { FideWorkspace } from "@fide-work/auth";
import { useFideSession } from "@fide-work/auth/react";
import { useAtomMount } from "@effect/atom-react";
import { useConvexAuth } from "convex/react";
import { RefreshCwIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
import { Button } from "~/components/ui/button";

import { fideCloudAuth } from "../FideCloudProvider";
import { FideWelcomeDialog } from "../FideWelcomeDialog";
import { useFideActiveWorkspace } from "../useFideActiveWorkspace";

import type { GatewayError } from "./gatewayClient";

export function GatewayErrorState({
  title,
  error,
  onRetry,
  unauthenticatedNoun = "workspace tools",
}: {
  readonly title: string;
  readonly error: GatewayError;
  readonly onRetry: () => void;
  readonly unauthenticatedNoun?: string;
}) {
  const [signingIn, setSigningIn] = useState(false);

  if (error.kind === "unauthenticated") {
    return (
      <>
        <SettingsSection title={title}>
          <SettingsRow
            title="Session expired"
            description={`Your Fide session expired. Sign in again to manage ${unauthenticatedNoun}.`}
            control={
              <div className="flex items-center gap-2">
                {fideCloudAuth ? (
                  <Button size="sm" onClick={() => setSigningIn(true)}>
                    Sign in again
                  </Button>
                ) : null}
                <Button size="sm" variant="outline" onClick={onRetry}>
                  <RefreshCwIcon className="size-3.5" aria-hidden />
                  Retry
                </Button>
              </div>
            }
          />
        </SettingsSection>
        {fideCloudAuth ? <FideWelcomeDialog open={signingIn} onOpenChange={setSigningIn} /> : null}
      </>
    );
  }

  if (error.kind === "unavailable") {
    return (
      <SettingsSection title={title}>
        <SettingsRow
          title="Workspace tools unavailable"
          description={error.message}
          control={
            <Button size="sm" variant="outline" onClick={onRetry}>
              <RefreshCwIcon className="size-3.5" aria-hidden />
              Retry
            </Button>
          }
        />
      </SettingsSection>
    );
  }

  const heading =
    error.kind === "drift"
      ? "Gateway response mismatch"
      : error.kind === "forbidden"
        ? "Permission denied"
        : "Could not load workspace tools";

  return (
    <SettingsSection title={title}>
      <SettingsRow
        title={heading}
        description={error.message}
        control={
          <Button size="sm" variant="outline" onClick={onRetry}>
            <RefreshCwIcon className="size-3.5" aria-hidden />
            Retry
          </Button>
        }
      />
    </SettingsSection>
  );
}

function SignedOutPrompt({
  title,
  canSignIn,
}: {
  readonly title: string;
  readonly canSignIn: boolean;
}) {
  const [signingIn, setSigningIn] = useState(false);
  return (
    <>
      <SettingsSection title={title}>
        <SettingsRow
          title="Sign in to Fide to connect apps across environments"
          description="Connect workspace accounts, install hosted apps, and create scoped MCP connections."
          control={
            canSignIn ? (
              <Button size="sm" onClick={() => setSigningIn(true)}>
                Sign in with Fide
              </Button>
            ) : null
          }
        />
      </SettingsSection>
      {canSignIn ? <FideWelcomeDialog open={signingIn} onOpenChange={setSigningIn} /> : null}
    </>
  );
}

type GatewayWorkspaceState =
  | { readonly kind: "checking" }
  | { readonly kind: "signedOut" }
  | { readonly kind: "ready"; readonly workspace: FideWorkspace };

function useGatewayWorkspace(): GatewayWorkspaceState {
  const session = useFideSession();
  const convex = useConvexAuth();
  const { workspaces, workspace } = useFideActiveWorkspace();
  if (
    session.isPending ||
    (session.data && convex.isLoading) ||
    (session.data && convex.isAuthenticated && workspaces === undefined)
  ) {
    return { kind: "checking" };
  }
  if (!session.data || !convex.isAuthenticated || !workspace) return { kind: "signedOut" };
  return { kind: "ready", workspace };
}

function GatewayTabFrameInner({
  title,
  children,
}: {
  readonly title: string;
  readonly children: (workspace: FideWorkspace) => ReactNode;
}) {
  const state = useGatewayWorkspace();
  if (state.kind === "checking") {
    return (
      <SettingsSection title={title}>
        <SettingsRow title="Checking your Fide workspace…" />
      </SettingsSection>
    );
  }

  if (state.kind === "signedOut") return <SignedOutPrompt title={title} canSignIn />;

  return children(state.workspace);
}

/**
 * Shared guard for workspace gateway tabs (`Apps`, `Connections`, `Accounts`).
 * Prevents gateway fetches when signed out, or without an active workspace.
 */
export function GatewayTabFrame({
  title,
  children,
}: {
  readonly title: string;
  readonly children: (workspace: FideWorkspace) => ReactNode;
}) {
  if (!fideCloudAuth) {
    return <SignedOutPrompt title={title} canSignIn={false} />;
  }

  return <GatewayTabFrameInner title={title}>{children}</GatewayTabFrameInner>;
}

function MountGatewayQueries({ workspacePublicId }: { readonly workspacePublicId: string }) {
  // The accounts query reads the directory the Apps tab shows, so these cover all three tabs.
  const queries = useGatewayAtoms();
  useAtomMount(queries.gatewayAccountsAtom(workspacePublicId));
  useAtomMount(queries.gatewayConnectionsAtom(workspacePublicId));
  useAtomMount(queries.gatewayConnectedClientsAtom(workspacePublicId));
  return null;
}

function GatewayPrefetchInner() {
  const state = useGatewayWorkspace();
  return state.kind === "ready" ? (
    <MountGatewayQueries workspacePublicId={state.workspace.publicId} />
  ) : null;
}

/**
 * Loads the gateway tabs' data while Tools settings is open, so switching to Apps, Connections, or
 * Accounts shows it at once. Loads nothing where those tabs fetch nothing.
 */
export function GatewayPrefetch() {
  if (!fideCloudAuth) return null;
  return <GatewayPrefetchInner />;
}
