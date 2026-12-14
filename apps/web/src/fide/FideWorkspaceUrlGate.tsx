import { type FideWorkspace, fideApi } from "@fide-work/auth";
import { useFideSession, useFideSigningOut, useFideWorkspaces } from "@fide-work/auth/react";
import { WorkspaceAvatar } from "@fide-work/ui";
import { useConvexAuth, useQueries } from "convex/react";
import { ConvexError } from "convex/values";
import { type ReactNode, useEffect, useSyncExternalStore } from "react";

import { Button } from "~/components/ui/button";
import type { AppRouter } from "~/router";
import { FideConnectPage, FideConnectSignOut, FideLoginGate } from "./FideConnectPage";
import { fideCloudAuth, useFideRouter } from "./FideCloudProvider";
import { switchToWorkspace } from "./useFideActiveWorkspace";
import { useFideAccountId } from "./useFideAccountId";
import {
  readLastWorkspaceId,
  resolveActiveWorkspace,
  shouldRedirectRootToWorkspace,
  useFideUrlWorkspaceSlug,
  writeLastWorkspaceId,
} from "./workspaceUrl";

/**
 * Holds the app back while a URL names a workspace the visitor cannot use (signed out asks to sign
 * in; a slug the account is not a member of is not found), and redirects signed-in visits to `/`
 * into the last-opened or personal workspace before the index route runs.
 */
export function FideWorkspaceUrlGate({
  children,
  cloudEnabled: enabled,
}: {
  readonly children: ReactNode;
  readonly cloudEnabled?: boolean;
}) {
  const cloudEnabled = enabled ?? (fideCloudAuth !== null);
  const slug = useFideUrlWorkspaceSlug();
  const router = useFideRouter();
  if (slug === null) {
    if (!cloudEnabled || !router) return children;
    return <RootWorkspaceRedirect router={router}>{children}</RootWorkspaceRedirect>;
  }
  if (!cloudEnabled) {
    return (
      <FideConnectPage
        context="Workspace"
        title="Workspaces need Fide sign-in"
        description="This copy of Fide is not connected to Fide accounts, so it cannot open workspace links."
      />
    );
  }
  return <WorkspaceGuard slug={slug}>{children}</WorkspaceGuard>;
}

function RootWorkspaceRedirect({
  router,
  children,
}: {
  readonly router: AppRouter;
  readonly children: ReactNode;
}) {
  const locationKey = useSyncExternalStore(
    (listener) => router.history.subscribe(listener),
    () => `${router.history.location.pathname}\0${router.history.location.search}`,
  );
  const [pathname = "", search = ""] = locationKey.split("\0");
  const eligible = shouldRedirectRootToWorkspace(pathname, search);
  const session = useFideSession();
  const convex = useConvexAuth();
  const workspaces = useFideWorkspaces();
  const signedIn = Boolean(session.data) && !convex.isLoading && convex.isAuthenticated;
  const target =
    eligible && signedIn && workspaces
      ? resolveActiveWorkspace(workspaces, null, readLastWorkspaceId())
      : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- redirects signed-in root visits to the user's last or personal workspace URL
  useEffect(() => {
    if (!target) return;
    switchToWorkspace(router, target, { keepSettingsPath: false, replace: true });
    void router.load();
  }, [router, target]);

  if (!eligible) return children;
  if (session.isPending || (session.data && convex.isLoading)) return null;
  if (!session.data || !convex.isAuthenticated) return children;
  if (workspaces === undefined) return null;
  if (target !== null) return null;
  return children;
}

function WorkspaceGuard({
  slug,
  children,
}: {
  readonly slug: string;
  readonly children: ReactNode;
}) {
  const { accountId } = useFideAccountId();
  const signingOut = useFideSigningOut();
  const workspaces = useFideWorkspaces();
  const router = useFideRouter();
  const listed = workspaces ? resolveActiveWorkspace(workspaces, slug, null) : null;
  const { workspace } = useQueries(
    accountId && !signingOut && workspaces !== undefined && !listed
      ? { workspace: { query: fideApi.workspaces.get, args: { workspaceId: slug } } }
      : {},
  );
  const resolvedPublicId =
    listed?.publicId ??
    (workspace !== undefined && !(workspace instanceof Error) ? workspace.publicId : null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- remembers valid workspace URL visits in localStorage for future root redirects
  useEffect(() => {
    if (resolvedPublicId !== null) writeLastWorkspaceId(resolvedPublicId);
  }, [resolvedPublicId]);

  if (resolvedPublicId !== null) return children;
  return (
    <FideLoginGate>
      <WorkspaceLookupStatus
        result={workspace}
        signingOut={signingOut}
        workspaces={workspaces}
        onSelectWorkspace={
          router
            ? (target) => {
                switchToWorkspace(router, target, { keepSettingsPath: false, replace: true });
                void router.load();
              }
            : undefined
        }
      />
    </FideLoginGate>
  );
}

function WorkspaceLookupStatus({
  result,
  signingOut,
  workspaces,
  onSelectWorkspace,
}: {
  readonly result: unknown;
  readonly signingOut: boolean;
  readonly workspaces: readonly FideWorkspace[] | undefined;
  readonly onSelectWorkspace: ((workspace: FideWorkspace) => void) | undefined;
}) {
  if (signingOut) {
    return <p className="text-sm text-muted-foreground">Signing out…</p>;
  }
  // Signing out fails live queries with "Unauthenticated" before the client learns it is signed out.
  if (
    result === undefined ||
    (result instanceof ConvexError && result.data === "Unauthenticated")
  ) {
    return <p className="text-sm text-muted-foreground">Opening workspace…</p>;
  }
  // The backend words a missing workspace and a non-member the same way; other failures are bugs.
  if (result instanceof ConvexError && typeof result.data === "string") {
    return (
      <div className="flex w-full max-w-72 flex-col items-center gap-4">
        <p role="alert" className="text-sm text-destructive">
          {result.data}
        </p>
        {workspaces && workspaces.length > 0 && onSelectWorkspace ? (
          <div className="flex w-full flex-col gap-2">
            <p className="text-xs text-muted-foreground">
              {workspaces.length === 1 ? "Continue to your workspace" : "Choose a workspace"}
            </p>
            <div className="flex max-h-56 flex-col gap-2 overflow-y-auto">
              {workspaces.map((ws) => (
                <Button
                  key={ws.publicId}
                  type="button"
                  size="lg"
                  variant="outline"
                  className="w-full justify-start"
                  onClick={() => onSelectWorkspace(ws)}
                >
                  <WorkspaceAvatar seed={ws.publicId} icon={ws.icon} className="size-4 shrink-0" />
                  <span className="truncate">{ws.name}</span>
                </Button>
              ))}
            </div>
          </div>
        ) : null}
        <FideConnectSignOut label="Sign out" />
      </div>
    );
  }
  throw result;
}
