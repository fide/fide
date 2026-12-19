import {
  ConvexProviderWithAuth,
  ConvexReactClient,
  useConvexAuth,
  useMutation,
  useQuery,
} from "convex/react";

import { createContext, Suspense, type ReactNode, use, useEffect, useState } from "react";

import { RenderErrorBoundary } from "~/components/RenderErrorBoundary";
import { GatewayTools } from "./gateway/lazyGatewayTools";
import { useStableCallback } from "~/hooks/useStableCallback";
import { createDesktopAuth } from "./desktopAuth";
import { fideApi, type FideWorkspace } from "./workspaceApi";
import { readLastWorkspaceId, resolveActiveWorkspace, writeLastWorkspaceId } from "./workspaceUrl";

type DesktopAuthClient = ReturnType<typeof createDesktopAuth>;

function isFideDesktopRuntime(): boolean {
  return (
    typeof window !== "undefined" &&
    Boolean(window.desktopBridge) &&
    (window.location.protocol === "t3code:" || window.location.protocol === "t3code-dev:")
  );
}

function parseHttpsUrl(raw: string | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed || !URL.canParse(trimmed)) return null;
  const parsed = new URL(trimmed);
  return parsed.protocol === "https:" ? parsed.origin : null;
}

export const fideOrigin = parseHttpsUrl(import.meta.env.VITE_HOSTED_APP_URL);
const fideConvexUrl = parseHttpsUrl(import.meta.env.VITE_CONVEX_URL);

const singletonAuth: DesktopAuthClient | null = fideOrigin ? createDesktopAuth(fideOrigin) : null;
const singletonConvex: ConvexReactClient | null = fideConvexUrl
  ? new ConvexReactClient(fideConvexUrl)
  : null;

export interface FideSessionUser {
  readonly id: string;
  readonly email: string;
  readonly name: string;
}

export interface FideSessionState {
  readonly id: string | null;
  readonly user: FideSessionUser | null;
  readonly expiresAt: string | Date | null;
  readonly isPending: boolean;
  readonly error: unknown;
  readonly refetch: () => Promise<unknown>;
}

export interface FideCloudContextValue {
  readonly configured: boolean;
  readonly convexConfigured: boolean;
  readonly origin: string | null;
  readonly auth: DesktopAuthClient | null;
  readonly session: FideSessionState;
  readonly isAuthenticated: boolean;
  readonly isAuthLoading: boolean;
  /** Undefined while loading or signed out; array once signed in and loaded. */
  readonly workspaces: readonly FideWorkspace[] | undefined;
  readonly workspace: FideWorkspace | null;
  readonly selectWorkspace: (publicId: string) => void;
  readonly createWorkspace: (name: string) => Promise<{ publicId: string; slug: string }>;
  readonly signOut: () => Promise<{ error?: unknown }>;
}

const EMPTY_SESSION: FideSessionState = {
  id: null,
  user: null,
  expiresAt: null,
  isPending: false,
  error: null,
  refetch: async () => undefined,
};

const DEFAULT_CONTEXT: FideCloudContextValue = {
  configured: false,
  convexConfigured: false,
  origin: null,
  auth: null,
  session: EMPTY_SESSION,
  isAuthenticated: false,
  isAuthLoading: false,
  workspaces: undefined,
  workspace: null,
  selectWorkspace: () => {},
  createWorkspace: async () => {
    throw new Error("Fide Cloud is not configured.");
  },
  signOut: async () => ({}),
};

const FideCloudContext = createContext<FideCloudContextValue>(DEFAULT_CONTEXT);

export function useFideCloud(): FideCloudContextValue {
  return use(FideCloudContext);
}

function useFideBetterAuthForConvex() {
  const session = singletonAuth!.useSession();
  const isAuthenticated = Boolean(session.data?.user);
  const { refetch } = session;

  const fetchAccessToken = useStableCallback(
    async ({ forceRefreshToken: _forceRefreshToken }: { forceRefreshToken: boolean }) => {
      if (!isAuthenticated || !singletonAuth) return null;
      try {
        const result = await singletonAuth.$fetch<{ token?: string }>("/convex/token", {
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
  convexConfigured,
  rawSession,
  convexIsAuthenticated,
  convexIsLoading,
  queriedWorkspaces,
  createWorkspaceMutation,
  children,
}: {
  readonly origin: string;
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
    const result = await singletonAuth!.signOut();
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
    expiresAt: rawSession.data?.session.expiresAt ?? null,
    isPending: rawSession.isPending,
    error: rawSession.error,
    refetch: rawSession.refetch,
  };

  const value: FideCloudContextValue = {
    configured: true,
    convexConfigured,
    origin,
    auth: singletonAuth,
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
    <FideCloudContext value={value}>
      {children}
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
    </FideCloudContext>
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
  children,
}: {
  readonly origin: string;
  readonly children: ReactNode;
}) {
  const rawSession = singletonAuth!.useSession();
  const convexAuth = useConvexAuth();
  const queryActive = Boolean(rawSession.data?.user) && convexAuth.isAuthenticated;
  const queriedWorkspaces = useQuery(fideApi.workspaces.list, queryActive ? {} : "skip");
  const createWorkspaceMutation = useMutation(fideApi.workspaces.create);

  return (
    <FideWorkspaceBridgeInner
      origin={origin}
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
  children,
}: {
  readonly origin: string;
  readonly children: ReactNode;
}) {
  const rawSession = singletonAuth!.useSession();
  return (
    <FideWorkspaceBridgeInner
      origin={origin}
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
export function FideCloudProvider({ children }: { readonly children: ReactNode }) {
  if (!isFideDesktopRuntime() || !singletonAuth || !fideOrigin) {
    return children;
  }
  if (!singletonConvex) {
    return <FideAuthOnlyBridge origin={fideOrigin}>{children}</FideAuthOnlyBridge>;
  }
  return (
    <ConvexProviderWithAuth client={singletonConvex} {...convexAuth}>
      <FideConvexWorkspaceBridge origin={fideOrigin}>{children}</FideConvexWorkspaceBridge>
    </ConvexProviderWithAuth>
  );
}
