import * as Schema from "effect/Schema";

// Wire contract shared with the Fide control plane. Keep in lockstep.
export const environmentConfigFile = "environment.json";

export const EnvironmentConfig = Schema.Struct({
  environmentId: Schema.NonEmptyString,
  serverKey: Schema.NonEmptyString,
  fideKey: Schema.NonEmptyString,
});
export type EnvironmentConfig = typeof EnvironmentConfig.Type;

export const environmentRequestPath = "/fide/v1/requests";
export const environmentSignatureHeader = "x-fide-signature";
export const environmentRequestLifetimeMs = 30_000;
export const environmentClockSkewMs = 60_000;
export const environmentRpcStartGuardMs = environmentRequestLifetimeMs + environmentClockSkewMs;
export const serverStartedRecentlyCode = "server_started_recently";

// Written next to the packed server's `dist/` by the Fide sandbox image build
// `packages/environments-e2b/src/stage-server.mjs`. Absent when running from source.
export const fideBuildFile = "fide-build.json";

export const FideBuild = Schema.Struct({
  version: Schema.String,
  gitSha: Schema.String,
  // The packed tree had uncommitted changes, so `gitSha` alone does not describe it.
  dirty: Schema.Boolean,
});
export type FideBuild = typeof FideBuild.Type;

export const ServiceActivity = Schema.Struct({
  busy: Schema.Boolean,
  idleMs: Schema.Number,
});
export type ServiceActivity = typeof ServiceActivity.Type;

export const ServiceStatus = Schema.Struct({
  state: Schema.Literals(["starting", "available", "unavailable"]),
  transportConnected: Schema.optionalKey(Schema.Boolean),
  authenticated: Schema.optionalKey(Schema.Boolean),
  message: Schema.optionalKey(Schema.String),
  build: Schema.optionalKey(FideBuild),
  activity: Schema.optionalKey(ServiceActivity),
});
export type ServiceStatus = typeof ServiceStatus.Type;

export const ManagedProvider = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  available: Schema.Boolean,
});
export type ManagedProvider = typeof ManagedProvider.Type;

export const ServicePairing = Schema.Struct({
  credential: Schema.String,
  expiresAt: Schema.Number,
});
export type ServicePairing = typeof ServicePairing.Type;

export const ServiceOperation = Schema.Literals(["status", "providers.list"]);
export type ServiceOperation = typeof ServiceOperation.Type;

export const PairingCreateInput = Schema.Struct({
  linkUserId: Schema.String,
  ownerUserId: Schema.String,
  callerUserId: Schema.String,
  proofKeyThumbprint: Schema.NonEmptyString,
  membershipId: Schema.optionalKey(Schema.NonEmptyString),
});
export type PairingCreateInput = typeof PairingCreateInput.Type;

// Applied after the relay has moved the link; `ownerUserId` is `workspace_<id>:user_<id>`.
export const AccessSetModeInput = Schema.Struct({
  accessMode: Schema.Literals(["personal", "shared"]),
  ownerUserId: Schema.NonEmptyString,
});
export type AccessSetModeInput = typeof AccessSetModeInput.Type;

// One-shot removal push from Convex to a reachable Shared sandbox when a member leaves or is removed.
export const AccessRevokeMemberInput = Schema.Struct({
  workspaceUserId: Schema.NonEmptyString,
  memberUserId: Schema.NonEmptyString,
  membershipId: Schema.optionalKey(Schema.NonEmptyString),
});
export type AccessRevokeMemberInput = typeof AccessRevokeMemberInput.Type;

export const T3RpcInput = Schema.Struct({ method: Schema.String, payload: Schema.Unknown });
export type T3RpcInput = typeof T3RpcInput.Type;

export const ServiceResult = Schema.Union([
  Schema.Struct({ operation: Schema.Literal("status"), status: ServiceStatus }),
  Schema.Struct({
    operation: Schema.Literal("providers.list"),
    providers: Schema.Array(ManagedProvider),
  }),
  Schema.Struct({ operation: Schema.Literal("pairing.create"), pairing: ServicePairing }),
  Schema.Struct({ operation: Schema.Literal("access.setMode"), revokedSessions: Schema.Number }),
  Schema.Struct({ operation: Schema.Literal("access.revokeMember"), revokedSessions: Schema.Number }),
  Schema.Struct({
    operation: Schema.Literal("t3.rpc"),
    ok: Schema.Literal(true),
    value: Schema.Unknown,
  }),
  Schema.Struct({
    operation: Schema.Literal("t3.rpc"),
    ok: Schema.Literal(false),
    error: Schema.Unknown,
  }),
]);
export type ServiceResult = typeof ServiceResult.Type;

const requestBase = {
  environmentId: Schema.String,
  nonce: Schema.String,
  expiresAt: Schema.Number,
};

export const EnvironmentRequest = Schema.Union([
  Schema.Struct({ ...requestBase, operation: ServiceOperation }),
  Schema.Struct({
    ...requestBase,
    operation: Schema.Literal("pairing.create"),
    input: PairingCreateInput,
  }),
  Schema.Struct({
    ...requestBase,
    operation: Schema.Literal("access.setMode"),
    input: AccessSetModeInput,
  }),
  Schema.Struct({
    ...requestBase,
    operation: Schema.Literal("access.revokeMember"),
    input: AccessRevokeMemberInput,
  }),
  Schema.Struct({ ...requestBase, operation: Schema.Literal("t3.rpc"), input: T3RpcInput }),
]);
export type EnvironmentRequest = typeof EnvironmentRequest.Type;

const reply = { environmentId: Schema.String, nonce: Schema.String };
export const EnvironmentResponse = Schema.Union([
  Schema.Struct({ ...reply, ok: Schema.Literal(true), result: ServiceResult }),
  Schema.Struct({
    ...reply,
    ok: Schema.Literal(false),
    message: Schema.String,
    code: Schema.optionalKey(Schema.String),
  }),
]);
export type EnvironmentResponse = typeof EnvironmentResponse.Type;
