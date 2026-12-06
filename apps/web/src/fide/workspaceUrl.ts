import { useSyncExternalStore } from "react";

// Workspaces appear as a first URL segment (`/acme/<environmentId>/<threadId>`). The router never
// sees it: `input` strips it and `output` adds it back, so upstream route files stay unchanged.

/**
 * Routes opened from outside any workspace (CLI browser steps, pairing and guest links, first
 * run). They stay unprefixed so those links work signed out and do not name a workspace.
 */
export const GLOBAL_ROUTE_SEGMENTS: ReadonlySet<string> = new Set([
  "login",
  "pair",
  "connect",
  "connect-agent",
  "approve-agent",
  "guest",
  "welcome",
]);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Must match `PUBLIC_ID_ALPHABET` in the Fide control plane.
const ENVIRONMENT_PUBLIC_ID = /^environment_[2-9a-hj-km-np-tv-z]{16}$/;

type FirstSegment = "app" | "environment" | "workspace";

/** Decides what the first path segment is from the URL alone, so no sign-in state is needed. */
export function classifyFirstSegment(
  segment: string,
  appSegments: ReadonlySet<string>,
): FirstSegment {
  if (appSegments.has(segment)) return "app";
  if (UUID.test(segment) || ENVIRONMENT_PUBLIC_ID.test(segment)) return "environment";
  return "workspace";
}

interface RouteNode {
  readonly options: object;
  readonly children?: unknown;
}

/**
 * The fixed first segments of the route tree. Pathless layouts (`_chat`) are walked through, so
 * their children count as root segments; `$param` segments are environments, not app routes.
 */
export function appRootSegments(root: RouteNode): ReadonlySet<string> {
  const segments = new Set<string>();
  const visit = (route: RouteNode) => {
    const path = "path" in route.options ? route.options.path : undefined;
    const first =
      typeof path === "string" ? path.split("/").find((part) => part !== "") : undefined;
    if (first === undefined) {
      if (Array.isArray(route.children))
        for (const child of route.children as RouteNode[]) visit(child);
      return;
    }
    if (!first.startsWith("$")) segments.add(first);
  };
  visit(root);
  return segments;
}

type Split = { readonly workspaceSlug: string | null; readonly pathname: string };

/**
 * Malformed percent-encoding must not throw while the router reads history, before the workspace
 * gate can render. The raw segment names no workspace, so the gate reports it as not found.
 */
function decodeSlug(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** Splits an external pathname into the workspace slug (if any) and the router's own pathname. */
export function splitWorkspacePath(pathname: string, appSegments: ReadonlySet<string>): Split {
  const [, first = "", ...rest] = pathname.split("/");
  if (first === "" || classifyFirstSegment(first, appSegments) !== "workspace") {
    return { workspaceSlug: null, pathname };
  }
  return { workspaceSlug: decodeSlug(first), pathname: `/${rest.join("/")}` };
}

/** Adds the workspace slug to a router pathname unless the route is global. */
export function prefixWorkspacePath(pathname: string, workspaceSlug: string | null): string {
  if (workspaceSlug === null) return pathname;
  const first = pathname.split("/")[1] ?? "";
  if (GLOBAL_ROUTE_SEGMENTS.has(first)) return pathname;
  const prefix = `/${encodeURIComponent(workspaceSlug)}`;
  return pathname === "/" ? prefix : `${prefix}${pathname}`;
}

let urlWorkspaceSlug: string | null = null;
const listeners = new Set<() => void>();

function setUrlWorkspaceSlug(slug: string | null) {
  if (slug === urlWorkspaceSlug) return;
  urlWorkspaceSlug = slug;
  for (const listener of listeners) listener();
}

/**
 * The router's `rewrite` option. `input` records the workspace of each location the router reads
 * from history; `output` prefixes links built afterwards with it. Switch workspace with
 * `router.history.push(href)`: `navigate({ href })` rebuilds the location from the current URL and
 * keeps the old slug.
 */
export function createWorkspaceUrlRewrite(appSegments: ReadonlySet<string>) {
  return {
    input: ({ url }: { readonly url: URL }) => {
      const split = splitWorkspacePath(url.pathname, appSegments);
      setUrlWorkspaceSlug(split.workspaceSlug);
      const next = new URL(url);
      next.pathname = split.pathname;
      return next;
    },
    output: ({ url }: { readonly url: URL }) => {
      const next = new URL(url);
      next.pathname = prefixWorkspacePath(url.pathname, urlWorkspaceSlug);
      return next;
    },
  };
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Local per-device memory of the last workspace opened, used on unprefixed routes. */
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
 * Picks the active workspace for the current location. When the URL names a workspace slug, only
 * that workspace matches; unprefixed URLs fall back to the device's last-opened workspace, then
 * the first workspace in the account's list.
 */
export function resolveActiveWorkspace<
  Workspace extends { readonly publicId: string; readonly slug: string },
>(
  workspaces: readonly Workspace[],
  urlSlug: string | null,
  lastWorkspaceId: string | null,
): Workspace | null {
  if (urlSlug !== null) {
    return (
      workspaces.find(
        (workspace) => workspace.slug === urlSlug || workspace.publicId === urlSlug,
      ) ?? null
    );
  }
  if (lastWorkspaceId !== null) {
    const remembered = workspaces.find((workspace) => workspace.publicId === lastWorkspaceId);
    if (remembered) return remembered;
  }
  return workspaces[0] ?? null;
}

/**
 * Target external href when switching workspaces. Settings pages stay on the same section in the
 * new workspace; workspace-specific views such as threads return to the new workspace's root.
 */
export function workspaceSwitchHref(currentInnerPathname: string, slug: string): string {
  const inner = currentInnerPathname.startsWith("/settings") ? currentInnerPathname : "/";
  return prefixWorkspacePath(inner, slug);
}

/**
 * Whether an unprefixed location should redirect a signed-in visitor to their active workspace.
 * Invite links (`?fideInvite=...`) stay on `/` until `FideAuthProvider` accepts them and navigates
 * to the invited workspace.
 */
export function shouldRedirectRootToWorkspace(pathname: string, search: string): boolean {
  if (pathname !== "/") return false;
  return !new URLSearchParams(search).has("fideInvite");
}

/** The workspace slug in the current URL, or null for an unprefixed URL (local use, global routes). */
export function useFideUrlWorkspaceSlug(): string | null {
  return useSyncExternalStore(subscribe, () => urlWorkspaceSlug);
}

export function getFideUrlWorkspaceSlug(): string | null {
  return urlWorkspaceSlug;
}
