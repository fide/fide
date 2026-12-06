import {
  type ConnectAuthorizeRequest,
  connectLoopbackRedirectUri,
} from "@t3tools/shared/connectAuth";

import type { CliAccessMode } from "./convexApi";

/** Where an approved machine links, and who can use it there. */
export interface ConnectTarget {
  readonly workspacePublicId: string;
  readonly accessMode: CliAccessMode;
}

/** RFC 8628's `verification_uri_complete` carries the code in this query parameter. */
const DEVICE_USER_CODE_PARAM = "user_code";

export function readDeviceUserCode(url: URL): string {
  return url.searchParams.get(DEVICE_USER_CODE_PARAM)?.trim() ?? "";
}

// Mirrors the backend's user code alphabet (`USER_CODE_ALPHABET` in packages/convex cliOAuth.ts).
const DEVICE_USER_CODE_PATTERN = /^[BCDFGHJKLMNPQRSTVWXZ]{8}$/;

/**
 * Whether the input could be a device code once spaces and hyphens are removed. Wrong codes count
 * against a per-user limit, so a typo should be caught before the request.
 */
export function isWellFormedDeviceUserCode(input: string): boolean {
  return DEVICE_USER_CODE_PATTERN.test(input.replace(/[\s-]/g, "").toUpperCase());
}

interface ConnectWorkspaceChoice {
  readonly publicId: string;
  readonly role: "owner" | "member";
}

/**
 * The workspace and access mode to approve with. The workspace defaults to the active one. Only an
 * owner can share a machine with `Workspace members`, so a request for it in a workspace where the
 * person is a member becomes `Only me`.
 */
export function chooseConnectTarget<Workspace extends ConnectWorkspaceChoice>(
  workspaces: readonly Workspace[],
  defaultWorkspaceId: string | null,
  selectedWorkspaceId: string | null,
  requestedMode: CliAccessMode,
): { readonly workspace: Workspace | null; readonly accessMode: CliAccessMode } {
  const named = (id: string | null) => workspaces.find(({ publicId }) => publicId === id);
  const workspace = named(selectedWorkspaceId) ?? named(defaultWorkspaceId) ?? workspaces[0] ?? null;
  const accessMode = workspace?.role === "owner" ? requestedMode : "only_me";
  return { workspace, accessMode };
}

type ApprovePkce = (
  args: {
    readonly codeChallenge: string;
    readonly redirectUri: string;
  } & ConnectTarget,
) => Promise<{ readonly code: string }>;

/**
 * Approves the CLI's request and returns the loopback URL the stock CLI waits on. Its listener
 * accepts only a callback that carries its own `state` and a `code`.
 */
export async function authorizeCliRequest(
  approvePkce: ApprovePkce,
  request: ConnectAuthorizeRequest,
  target: ConnectTarget,
): Promise<string> {
  const redirectUri = connectLoopbackRedirectUri(request.loopbackPort);
  const { code } = await approvePkce({
    codeChallenge: request.challenge,
    redirectUri,
    workspacePublicId: target.workspacePublicId,
    accessMode: target.accessMode,
  });
  const callback = new URL(redirectUri);
  callback.searchParams.set("code", code);
  callback.searchParams.set("state", request.state);
  return callback.toString();
}
