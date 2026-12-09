import { makeFunctionReference } from "convex/server";
import { ConvexError } from "convex/values";

import type { SavedWorkspaceConnection, WorkspaceConnectionKind } from "./workspaceConnections";

// Hand-written references to the Fide backend's environment, CLI sign-in, relay token, user settings, and workspace connection functions
// (Fide Cloud Convex backend). Workspaces, members, and invites come from
// `@fide-work/auth`. Keep each shape aligned with its handler.

export type CloudEnvironmentStatus =
  | "creating"
  | "running"
  | "pausing"
  | "paused"
  | "resuming"
  | "checking"
  | "deleting"
  | "deleted"
  | "uncertain";

export type CloudHostKind = "e2b" | "sprites" | "boat";
export type BoatMachineType = "small" | "default" | "large" | "xlarge";

export type CloudHostingAuthStatus = "active" | "expired";
export type BoatOAuthReturnTo = "hosting" | "new-sandbox";

export function cloudHostLabel(kind: CloudHostKind): string {
  switch (kind) {
    case "e2b":
      return "E2B";
    case "sprites":
      return "Sprites";
    case "boat":
      return "Boat";
  }
}

export interface CloudHostingAccount {
  readonly publicId: string;
  readonly name: string;
  readonly hostKind: CloudHostKind;
  /** Absent for API-key accounts. */
  readonly authKind?: "oauth";
  readonly authStatus?: CloudHostingAuthStatus;
}

export type CloudAutoPauseMode = "idle" | "fixed";

export interface CloudEnvironment {
  readonly publicId: string;
  readonly name: string;
  readonly status: CloudEnvironmentStatus;
  readonly error?: string;
  readonly expiresAt?: number;
  readonly serverStartedAt?: number;
  readonly serverConfigured: boolean;
  readonly autoPauseMinutes?: number;
  readonly autoPauseMode: CloudAutoPauseMode;
  readonly t3Url?: string;
  readonly hostingAccountName?: string;
  readonly hostKind: CloudHostKind;
  readonly canForget: boolean;
  readonly sandboxRecorded: boolean;
}

export interface CloudServerBuild {
  readonly version: string;
  readonly gitSha: string;
  readonly dirty: boolean;
}

export interface CloudServerStatus {
  readonly state: "starting" | "available" | "unavailable";
  readonly transportConnected?: boolean;
  readonly authenticated?: boolean;
  readonly message?: string;
  readonly build?: CloudServerBuild;
}

export interface CloudProvider {
  readonly id: string;
  readonly name: string;
  readonly available: boolean;
}

export type CloudServerAnswer =
  | { readonly operation: "status"; readonly status: CloudServerStatus }
  | { readonly operation: "providers.list"; readonly providers: readonly CloudProvider[] }
  | {
      readonly operation: "pairing.create";
      readonly pairing: { readonly credential: string; readonly expiresAt: number };
    };

export type CliAuthorizationOutcome = "approved" | "denied";

/** `invalid` covers an unknown, expired, used, or malformed code; the backend does not say which. */
export type DeviceResponseStatus = CliAuthorizationOutcome | "invalid";

/** Who can use a `fide connect` machine in its workspace: `personal` is private to the person who approved it. */
export type CliAccessMode = "personal" | "shared";

export interface RelayToken {
  readonly token: string;
  readonly expiresIn: number;
  readonly expiresAt: number;
}

/** The signed-in user's Labs switches; a missing key means the user never chose a value. */
export interface CloudLabsSettings {
  readonly boringSidebarEnabled?: boolean;
  readonly boringSidebarMultilineRows?: boolean;
  readonly guestSharingEnabled?: boolean;
  readonly linkedEnvironmentsEnabled?: boolean;
  readonly promptSuggestionsEnabled?: boolean;
  readonly simlockDeviceHostsEnabled?: boolean;
  readonly fastWorktreeCheckout?: boolean;
}

export const cloudApi = {
  userSettings: {
    get: makeFunctionReference<"query", Record<string, never>, { labs: CloudLabsSettings }>(
      "userSettings:get",
    ),
    updateLabs: makeFunctionReference<
      "mutation",
      { patch: CloudLabsSettings },
      { labs: CloudLabsSettings }
    >("userSettings:updateLabs"),
  },
  hostingAccounts: {
    settings: makeFunctionReference<
      "query",
      { workspacePublicId: string },
      {
        defaultAccountId: string | null;
        fideHostedAvailable: boolean;
        boatOAuthEnabled: boolean;
        accounts: CloudHostingAccount[];
      }
    >("hostingAccounts:settings"),
    connect: makeFunctionReference<
      "action",
      {
        workspacePublicId: string;
        accountId: string | null;
        hostKind?: CloudHostKind;
        name: string;
        apiKey: string;
      }
    >("hostingAccounts:connect"),
    rename: makeFunctionReference<
      "mutation",
      { workspacePublicId: string; accountId: string; name: string }
    >("hostingAccounts:rename"),
    setDefault: makeFunctionReference<
      "mutation",
      { workspacePublicId: string; accountId: string | null }
    >("hostingAccounts:setDefault"),
    disconnect: makeFunctionReference<"mutation", { workspacePublicId: string; accountId: string }>(
      "hostingAccounts:disconnect",
    ),
    beginOAuth: makeFunctionReference<
      "action",
      {
        workspacePublicId: string;
        accountId?: string | null;
        returnTo?: BoatOAuthReturnTo;
        origin?: string;
      },
      { url: string }
    >("hostingAccounts:beginOAuth"),
    completeOAuth: makeFunctionReference<
      "action",
      { code: string; state: string },
      { workspacePublicId: string; accountId: string; returnTo: BoatOAuthReturnTo }
    >("hostingAccounts:completeOAuth"),
  },
  environments: {
    list: makeFunctionReference<"query", { workspacePublicId: string }, CloudEnvironment[]>(
      "environments:list",
    ),
    create: makeFunctionReference<
      "mutation",
      {
        workspacePublicId: string;
        name: string;
        autoPauseMinutes?: number;
        autoPauseMode?: CloudAutoPauseMode;
        hostingAccountId?: string | null;
        boatMachineType?: BoatMachineType;
      },
      string
    >("environments:create"),
    lifecycle: makeFunctionReference<
      "mutation",
      { publicId: string; operation: "pause" | "resume" | "refresh" }
    >("environments:lifecycle"),
    forget: makeFunctionReference<"mutation", { publicId: string }>("environments:forget"),
    remove: makeFunctionReference<"mutation", { publicId: string }>("environments:remove"),
    defaults: makeFunctionReference<
      "query",
      { workspacePublicId: string },
      { minutes: number; mode: CloudAutoPauseMode }
    >("environments:defaults"),
    setDefault: makeFunctionReference<
      "mutation",
      { workspacePublicId: string; minutes: number; mode: CloudAutoPauseMode }
    >("environments:setDefault"),
    rename: makeFunctionReference<"mutation", { publicId: string; name: string }>(
      "environments:rename",
    ),
    setAutoPause: makeFunctionReference<
      "mutation",
      { publicId: string; minutes: number; mode: CloudAutoPauseMode }
    >("environments:setAutoPause"),
  },
  cliOAuth: {
    approvePkce: makeFunctionReference<
      "mutation",
      {
        codeChallenge: string;
        redirectUri: string;
        workspacePublicId: string;
        accessMode: CliAccessMode;
      },
      { code: string }
    >("cliOAuth:approvePkce"),
    respondDevice: makeFunctionReference<
      "mutation",
      {
        userCode: string;
        approve: boolean;
        // Required when approving; a denial needs neither.
        workspacePublicId?: string;
        accessMode?: CliAccessMode;
      },
      { status: DeviceResponseStatus }
    >("cliOAuth:respondDevice"),
  },
  relayToken: {
    mint: makeFunctionReference<"action", { workspacePublicId: string }, RelayToken>(
      "relayToken:mint",
    ),
  },
  workspaceConnections: {
    list: makeFunctionReference<"query", { workspacePublicId: string }, SavedWorkspaceConnection[]>(
      "workspaceConnections:list",
    ),
    add: makeFunctionReference<
      "mutation",
      { workspacePublicId: string; kind: WorkspaceConnectionKind; id: string; label: string }
    >("workspaceConnections:add"),
    remove: makeFunctionReference<
      "mutation",
      { workspacePublicId: string; kind: WorkspaceConnectionKind; id: string }
    >("workspaceConnections:remove"),
    rename: makeFunctionReference<
      "mutation",
      { workspacePublicId: string; kind: WorkspaceConnectionKind; id: string; label: string }
    >("workspaceConnections:rename"),
  },
  environmentServer: {
    start: makeFunctionReference<"mutation", { publicId: string }>("environmentServer:start"),
    request: makeFunctionReference<
      "action",
      {
        publicId: string;
        operation: CloudServerAnswer["operation"];
        proofKeyThumbprint?: string;
      },
      CloudServerAnswer
    >("environmentServer:request"),
  },
};

/** The backend's own message when it sent one, since those are written for the person reading. */
export function cloudErrorMessage(cause: unknown, fallback: string): string {
  return cause instanceof ConvexError && typeof cause.data === "string" ? cause.data : fallback;
}
