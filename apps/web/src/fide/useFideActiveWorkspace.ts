import type { FideWorkspace, FideWorkspaceRef } from "@fide-work/auth";
import { useFideWorkspaces } from "@fide-work/auth/react";
import { useEffect } from "react";

import type { AppRouter } from "~/router";
import {
  prefixWorkspacePath,
  readLastWorkspaceId,
  resolveActiveWorkspace,
  useFideUrlWorkspaceSlug,
  workspaceSwitchHref,
  writeLastWorkspaceId,
} from "./workspaceUrl";

export interface FideActiveWorkspace {
  /** Undefined until the account is signed in and its workspace list has loaded. */
  readonly workspaces: readonly FideWorkspace[] | undefined;
  readonly workspace: FideWorkspace | null;
  readonly urlSlug: string | null;
}

/**
 * The active Fide workspace for this tab: from the URL slug when present, otherwise the last
 * workspace opened on this device (or the account's first workspace).
 */
export function useFideActiveWorkspace(): FideActiveWorkspace {
  const workspaces = useFideWorkspaces();
  const urlSlug = useFideUrlWorkspaceSlug();
  const workspace = workspaces
    ? resolveActiveWorkspace(workspaces, urlSlug, readLastWorkspaceId())
    : null;
  const matchedPublicId = urlSlug !== null ? (workspace?.publicId ?? null) : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- remembers the URL's workspace in localStorage for unprefixed routes on this device
  useEffect(() => {
    if (matchedPublicId !== null) writeLastWorkspaceId(matchedPublicId);
  }, [matchedPublicId]);

  return { workspaces, workspace, urlSlug };
}

/** Switches this tab to `workspace` through history so TanStack Router's rewrite picks up the slug. */
export function switchToWorkspace(
  router: AppRouter,
  workspace: FideWorkspaceRef,
  options?: { readonly keepSettingsPath?: boolean; readonly replace?: boolean },
): void {
  writeLastWorkspaceId(workspace.publicId);
  const href =
    options?.keepSettingsPath === false
      ? prefixWorkspacePath("/", workspace.slug)
      : workspaceSwitchHref(router.state.location.pathname, workspace.slug);
  if (options?.replace) router.history.replace(href);
  else router.history.push(href);
}

/** Leaves the current workspace URL so the workspace gate does not stay on a revoked slug. */
export function leaveCurrentWorkspace(router: AppRouter, leftWorkspaceId: string): void {
  if (readLastWorkspaceId() === leftWorkspaceId) {
    writeLastWorkspaceId(null);
  }
  router.history.replace("/");
}
