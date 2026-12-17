export const LAST_WORKSPACE_STORAGE_KEY = "fide:lastWorkspaceId";

export function readLastWorkspaceId(): string | null {
  try {
    return typeof window === "undefined"
      ? null
      : window.localStorage.getItem(LAST_WORKSPACE_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function writeLastWorkspaceId(publicId: string | null): void {
  try {
    if (typeof window === "undefined") return;
    if (publicId === null) window.localStorage.removeItem(LAST_WORKSPACE_STORAGE_KEY);
    else window.localStorage.setItem(LAST_WORKSPACE_STORAGE_KEY, publicId);
  } catch {
    // Ignore storage errors in restricted browsing modes.
  }
}

/**
 * Picks the active workspace from the current memberships. Uses the remembered workspace if the
 * user is still a member; otherwise falls back to the first workspace (or null when none exist).
 */
export function resolveActiveWorkspace<
  Workspace extends { readonly publicId: string; readonly slug: string },
>(workspaces: readonly Workspace[], selectedPublicId: string | null): Workspace | null {
  if (selectedPublicId !== null) {
    const matched = workspaces.find((workspace) => workspace.publicId === selectedPublicId);
    if (matched) return matched;
  }
  return workspaces[0] ?? null;
}

export function inviteToken(link: string, origin: string): string | null {
  if (!URL.canParse(link)) return null;
  const url = new URL(link);
  if (url.protocol !== "https:" || url.origin !== origin || url.pathname !== "/") return null;
  const tokens = url.searchParams.getAll("fideInvite");
  return tokens.length === 1 && tokens[0] && /^[0-9a-f]{64}$/.test(tokens[0]) ? tokens[0] : null;
}
