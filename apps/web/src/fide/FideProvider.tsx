import { ConvexProviderWithAuth, useConvexAuth, useMutation, useQuery } from "convex/react";

import { Suspense, type ReactNode, useEffect, useState } from "react";

import { RenderErrorBoundary } from "~/components/RenderErrorBoundary";
import { hasCloudPublicConfig } from "~/cloud/publicConfig";
import { ClerkProfile, T3Account, T3AccountMenu, WorkspaceTools } from "./managementComponents";
import { FideWorkspaceProjectsProvider } from "./FideWorkspaceProjectsProvider";
import { GatewayTools } from "./gateway/lazyGatewayTools";
import { useStableCallback } from "~/hooks/useStableCallback";
import { scheduleSessionCheck } from "./desktopAuth";
import {
  getFideAuthClient,
  getFideConvexClient,
  useFideDesktopSession,
  type DesktopAuthClient,
} from "./fideClients";
import { fideOrigin } from "./fideConfig";
import { FideContext, type FideContextValue, type FideSessionState } from "./useFide";
import { fideApi, type FideWorkspace } from "./workspaceApi";
import { readLastWorkspaceId, resolveActiveWorkspace, writeLastWorkspaceId } from "./workspaceUrl";

function isFideDesktopRuntime(): boolean {
  return (
    typeof window !== "undefined" &&
    Boolean(window.desktopBridge) &&
    (window.location.protocol === "t3code:" || window.location.protocol === "t3code-dev:")
  );
}

function useFideBetterAuthForConvex() {
  const session = useFideDesktopSession();
  const isAuthenticated = Boolean(session.data?.user);
  const { refetch } = session;

  const fetchAccessToken = useStableCallback(
    async ({ forceRefreshToken: _forceRefreshToken }: { forceRefreshToken: boolean }) => {
      const auth = getFideAuthClient();
      if (!isAuthenticated || !auth) return null;
      try {
        const result = await auth.$fetch<{ token?: string }>("/convex/token", {
          method: "GET",
        });
        const status = result.error?.status;
        if (status === 401 || status === 403) {
          void refetch();
          return null;
        }
        return result.data?.token ?? null;
      } catch {
        // Keep the existing Better Auth session intact on transient network errors (e.g. wake from sleep).
        return null;
      }
    },
  );

  return {
    isLoading: session.isPending,
    isAuthenticated,
    fetchAccessToken,
  };
}

function FideWorkspaceBridgeInner({
  origin,
  auth,
  convexConfigured,
  rawSession,
  convexIsAuthenticated,
  convexIsLoading,
  queriedWorkspaces,
  createWorkspaceMutation,
  children,
}: {
  readonly origin: string;
  readonly auth: DesktopAuthClient;
  readonly convexConfigured: boolean;
  readonly rawSession: ReturnType<DesktopAuthClient["useSession"]>;
  readonly convexIsAuthenticated: boolean;
  readonly convexIsLoading: boolean;
  readonly queriedWorkspaces: readonly FideWorkspace[] | undefined;
  readonly createWorkspaceMutation:
    | ((args: { readonly name: string }) => Promise<{ publicId: string; slug: string }>)
    | null;
  readonly children: ReactNode;
}) {
  const isSignedIn = Boolean(rawSession.data?.user);
  const queryActive = isSignedIn && convexIsAuthenticated;

  const expiresAt = rawSession.data?.session.expiresAt;
  const { refetch } = rawSession;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- recheck the cookie even when Settings is closed
  useEffect(() => {
    if (expiresAt) return scheduleSessionCheck(new Date(expiresAt).getTime(), refetch);
  }, [expiresAt, refetch]);

  const [selectedId, setSelectedId] = useState<string | null>(() => readLastWorkspaceId());

  // Clear workspace data immediately when signed out so no stale memberships remain.
  const workspaces = queryActive ? queriedWorkspaces : undefined;
  const workspace = workspaces ? resolveActiveWorkspace(workspaces, selectedId) : null;

  // Keep persisted localStorage selection aligned when membership changes (e.g. removed from active workspace).
  const resolvedId = workspace?.publicId ?? null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- persist active workspace id to localStorage
  useEffect(() => {
    if (!workspaces) return;
    writeLastWorkspaceId(resolvedId);
  }, [workspaces, resolvedId]);

  const selectWorkspace = (publicId: string) => {
    setSelectedId(publicId);
    writeLastWorkspaceId(publicId);
  };

  const createWorkspace = async (name: string) => {
    if (!createWorkspaceMutation) {
      throw new Error("Fide workspaces require VITE_CONVEX_URL to be configured.");
    }
    const created = await createWorkspaceMutation({ name });
    setSelectedId(created.publicId);
    writeLastWorkspaceId(created.publicId);
    return created;
  };

  const signOut = async () => {
    const result = await auth.signOut();
    setSelectedId(null);
    return result;
  };

  const session: FideSessionState = {
    id: rawSession.data?.session.id ?? null,
    user: rawSession.data?.user
      ? {
          id: rawSession.data.user.id,
          email: rawSession.data.user.email,
          name: rawSession.data.user.name,
        }
      : null,
    isPending: rawSession.isPending,
    error: rawSession.error,
    refetch: rawSession.refetch,
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Warm the menu immediately and schedule the heavier account modules outside startup.
  useEffect(() => {
    if (!hasCloudPublicConfig()) return;
    void T3AccountMenu.preload?.();
    const idle = window.requestIdleCallback(() => {
      void T3Account.preload?.();
      void ClerkProfile.preload?.();
    });
    return () => window.cancelIdleCallback(idle);
  }, []);

  const hasWorkspace = Boolean(session.id && workspace);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Load the tools summary alongside the gateway subscriptions.
  useEffect(() => {
    if (hasWorkspace) void WorkspaceTools.preload?.();
  }, [hasWorkspace]);

  const value: FideContextValue = {
    configured: true,
    convexConfigured,
    origin,
    auth,
    session,
    isAuthenticated: queryActive,
    isAuthLoading: rawSession.isPending || (isSignedIn && convexIsLoading),
    workspaces,
    workspace,
    selectWorkspace,
    createWorkspace,
    signOut,
  };

  return (
    <FideContext value={value}>
      <FideWorkspaceProjectsProvider>{children}</FideWorkspaceProjectsProvider>
      {queryActive && session.id ? (
        <RenderErrorBoundary
          resetKeys={[session.id, workspace?.publicId, workspace?.role]}
          fallback={null}
        >
          <FideManagementPrefetch workspace={workspace} />
        </RenderErrorBoundary>
      ) : null}
      {session.id && workspace ? (
        <RenderErrorBoundary resetKeys={[session.id, workspace.publicId]} fallback={null}>
          <Suspense fallback={null}>
            <GatewayTools workspace={workspace} />
          </Suspense>
        </RenderErrorBoundary>
      ) : null}
    </FideContext>
  );
}

// Keep the dialog's Convex subscriptions live without rerendering the app on each update.
function FideManagementPrefetch({ workspace }: { readonly workspace: FideWorkspace | null }) {
  useQuery(fideApi.auth.linkedSocialProviders, {});
  useQuery(fideApi.members.list, workspace ? { workspaceId: workspace.publicId } : "skip");
  useQuery(
    fideApi.invites.list,
    workspace && workspace.role !== "member" ? { workspaceId: workspace.publicId } : "skip",
  );
  return null;
}

function FideConvexWorkspaceBridge({
  origin,
  auth,
  children,
}: {
  readonly origin: string;
  readonly auth: DesktopAuthClient;
  readonly children: ReactNode;
}) {
  const rawSession = useFideDesktopSession();
  const convexAuth = useConvexAuth();
  const queryActive = Boolean(rawSession.data?.user) && convexAuth.isAuthenticated;
  const queriedWorkspaces = useQuery(fideApi.workspaces.list, queryActive ? {} : "skip");
  const createWorkspaceMutation = useMutation(fideApi.workspaces.create);

  return (
    <FideWorkspaceBridgeInner
      origin={origin}
      auth={auth}
      convexConfigured
      rawSession={rawSession}
      convexIsAuthenticated={convexAuth.isAuthenticated}
      convexIsLoading={convexAuth.isLoading}
      queriedWorkspaces={queriedWorkspaces}
      createWorkspaceMutation={createWorkspaceMutation}
    >
      {children}
    </FideWorkspaceBridgeInner>
  );
}

function FideAuthOnlyBridge({
  origin,
  auth,
  children,
}: {
  readonly origin: string;
  readonly auth: DesktopAuthClient;
  readonly children: ReactNode;
}) {
  const rawSession = useFideDesktopSession();
  return (
    <FideWorkspaceBridgeInner
      origin={origin}
      auth={auth}
      convexConfigured={false}
      rawSession={rawSession}
      convexIsAuthenticated={false}
      convexIsLoading={false}
      queriedWorkspaces={undefined}
      createWorkspaceMutation={null}
    >
      {children}
    </FideWorkspaceBridgeInner>
  );
}

// Convex accepts a hook as a stable provider option.
const convexAuth = { useAuth: useFideBetterAuthForConvex };

/** Provides Fide authentication and workspace memberships independently of T3 Connect. */
export function FideProvider({ children }: { readonly children: ReactNode }) {
  if (!isFideDesktopRuntime() || !fideOrigin) {
    return children;
  }
  const auth = getFideAuthClient();
  if (!auth) {
    return children;
  }
  const convex = getFideConvexClient();
  if (!convex) {
    return (
      <FideAuthOnlyBridge origin={fideOrigin} auth={auth}>
        {children}
      </FideAuthOnlyBridge>
    );
  }
  return (
    <ConvexProviderWithAuth client={convex} {...convexAuth}>
      <FideConvexWorkspaceBridge origin={fideOrigin} auth={auth}>
        {children}
      </FideConvexWorkspaceBridge>
    </ConvexProviderWithAuth>
  );
}
