import { useConvexAuth } from "convex/react";
import { type ComponentType, type Context, createContext, type ReactNode, use } from "react";

import { type FideWorkspace, type FideWorkspaceIconChoice, type FideWorkspaceRef, fideApi } from "../api";
import type { FideAuth } from "./createFideAuth";
import { useFideQuery } from "./signOut";

/** The host's icon picker dialog, which the workspace icon row opens. */
export type FideWorkspaceIconPicker = ComponentType<{
  readonly open: boolean;
  readonly current: FideWorkspaceIconChoice | null;
  /** Picks a default color and monogram until an icon is chosen. */
  readonly workspaceName: string;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSelect: (icon: FideWorkspaceIconChoice) => void;
}>;

export interface FideAuthContextValue {
  readonly auth: FideAuth;
  readonly inviteOrigin: string;
  readonly invitePending: boolean;
  readonly createWorkspaceNote: ReactNode;
  readonly onWorkspaceChange: ((workspace: FideWorkspaceRef) => void) | undefined;
  readonly onWorkspaceLeave: ((workspaceId: string) => void) | undefined;
  readonly WorkspaceIconPicker: FideWorkspaceIconPicker;
}

/** Runs a mutation that returns the changed workspace, then reports that workspace to the host. */
export async function reportWorkspaceChange(
  mutate: () => Promise<FideWorkspaceRef>,
  onWorkspaceChange: ((workspace: FideWorkspaceRef) => void) | undefined,
): Promise<void> {
  const workspace = await mutate();
  onWorkspaceChange?.(workspace);
}

export interface FideDialogs {
  readonly openSignIn: () => void;
}

export const FideAuthContext: Context<FideAuthContextValue | null> =
  createContext<FideAuthContextValue | null>(null);
export const FideDialogsContext: Context<FideDialogs | null> =
  createContext<FideDialogs | null>(null);

function required<T>(value: T | null, hook: string): T {
  if (value === null) throw new Error(`${hook} must be used inside <FideAuthProvider>.`);
  return value;
}

export function useFideAuthContext(): FideAuthContextValue {
  return required(use(FideAuthContext), "Fide auth hooks");
}

/** The clients passed to `FideAuthProvider`, for calls such as `authClient.signOut()`. */
export function useFideAuth(): FideAuth {
  return required(use(FideAuthContext), "useFideAuth").auth;
}

/** The Better Auth session of the signed-in Fide account. */
export function useFideSession(): ReturnType<FideAuth["authClient"]["useSession"]> {
  return useFideAuth().authClient.useSession();
}

/**
 * True from page load until the invite link the page was opened with has been accepted or has
 * failed. Hosts use it to avoid showing workspace setup to an account that is about to join one.
 */
export function useFideInvitePending(): boolean {
  return useFideAuthContext().invitePending;
}

/** Opens the dialogs `FideAuthProvider` mounts over the host's content. */
export function useFideDialogs(): FideDialogs {
  return required(use(FideDialogsContext), "useFideDialogs");
}

/**
 * The account's workspaces. Undefined until Convex has authenticated the session and the list has
 * loaded, so also undefined while signed out.
 */
export function useFideWorkspaces(): readonly FideWorkspace[] | undefined {
  required(use(FideAuthContext), "useFideWorkspaces");
  const { isAuthenticated } = useConvexAuth();
  return useFideQuery(fideApi.workspaces.list, isAuthenticated ? {} : "skip");
}
