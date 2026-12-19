import { createContext, use } from "react";
import type { DesktopAuthClient } from "./fideClients";
import type { FideWorkspace } from "./workspaceApi";

interface FideSessionUser {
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

export const FideCloudContext = createContext<FideCloudContextValue>(DEFAULT_CONTEXT);

export function useFideCloud(): FideCloudContextValue {
  return use(FideCloudContext);
}
