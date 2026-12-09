import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";
import { AuthMcpClientAccess, EnvironmentAuthorizationError } from "./auth.ts";
import { IsoDateTime, ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";

export const FIDE_CLIENT_MIN_TURN_LIMIT_SECONDS = 30;
export const FIDE_CLIENT_MAX_TURN_LIMIT_SECONDS = 3600;
export const FIDE_CLIENT_DEFAULT_TURN_LIMIT_SECONDS = 600;

/** Which projects an Environment API key can reach. An empty `projects` array fails closed (all projects deleted). */
export const FideEnvironmentApiKeyScope = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("environment") }),
  Schema.Struct({
    kind: Schema.Literal("projects"),
    projectIds: Schema.Array(ProjectId),
  }),
]);
export type FideEnvironmentApiKeyScope = typeof FideEnvironmentApiKeyScope.Type;

export const FideCreateEnvironmentApiKeyScope = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("environment") }),
  Schema.Struct({
    kind: Schema.Literal("projects"),
    projectIds: Schema.Array(ProjectId).check(Schema.isMinLength(1)),
  }),
]);
export type FideCreateEnvironmentApiKeyScope = typeof FideCreateEnvironmentApiKeyScope.Type;

export const FideClientThreadVisibility = Schema.Literals(["own-threads", "all-threads"]);
export type FideClientThreadVisibility = typeof FideClientThreadVisibility.Type;

export const keyScopeIncludesProject = (
  scope: FideEnvironmentApiKeyScope,
  projectId: ProjectId,
): boolean => scope.kind === "environment" || scope.projectIds.includes(projectId);

export const keyScopeIsEmpty = (scope: FideEnvironmentApiKeyScope): boolean =>
  scope.kind === "projects" && scope.projectIds.length === 0;

/** The protocols an Environment API key may be used on; a key authenticates only on those it lists. */
export const FideExternalProtocol = Schema.Literals(["mcp", "sdk", "a2a"]);
export type FideExternalProtocol = typeof FideExternalProtocol.Type;

/** Server-side wall-clock turn limit in seconds; stops stalled unattended runs. */
export const FideClientTurnLimitSeconds = Schema.Number.check(
  Schema.isInt(),
  Schema.isBetween({
    minimum: FIDE_CLIENT_MIN_TURN_LIMIT_SECONDS,
    maximum: FIDE_CLIENT_MAX_TURN_LIMIT_SECONDS,
  }),
);

/** Exact browser origins (`https://app.example.com`) allowed to call the Client SDK routes with a key. */
export const FideClientAllowedOrigins = Schema.Array(TrimmedNonEmptyString);

const FideExternalProtocols = Schema.Array(FideExternalProtocol);
const NonEmptyFideExternalProtocols = FideExternalProtocols.check(Schema.isMinLength(1));

/** An Environment API key as clients see it; the secret is returned once, by `fide.environmentApiKey.create`. */
export const FideEnvironmentApiKey = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  /** The key's non-secret start (`fide_proj_<id>_` or `fide_env_<id>_`), so a caller's key can be matched to its entry. */
  prefix: TrimmedNonEmptyString,
  /** A disabled key is rejected on every protocol and ends its open streams, but is kept. */
  enabled: Schema.Boolean,
  scope: FideEnvironmentApiKeyScope,
  threadVisibility: FideClientThreadVisibility,
  /** Also the runtime mode of turns the key starts; `read-only` keys cannot start or change turns. */
  accessLevel: AuthMcpClientAccess,
  protocols: FideExternalProtocols,
  turnLimitSeconds: FideClientTurnLimitSeconds,
  /** CORS origins for the Client SDK browser routes. */
  allowedOrigins: FideClientAllowedOrigins,
  /** Overrides each project's default model for turns this key starts; absent means the project's default. */
  modelSelection: Schema.optionalKey(ModelSelection),
  createdAt: IsoDateTime,
  lastUsedAt: Schema.optionalKey(IsoDateTime),
});
export type FideEnvironmentApiKey = typeof FideEnvironmentApiKey.Type;

/**
 * A project's A2A v1.0 Agent Card. A2A is served at `/a2a/<projectId>` exactly while `enabled`;
 * who may call it, and with which limits, is set on Environment API keys.
 */
export const FideProjectA2ACard = Schema.Struct({
  projectId: ProjectId,
  enabled: Schema.Boolean,
  /** The Agent Card `name`. */
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  /** The Agent Card `description`, which A2A requires; also the single skill's description. */
  description: TrimmedNonEmptyString.check(Schema.isMaxLength(2000)),
  /** When true, the Agent Card needs credentials like JSON-RPC calls do. */
  requireAuthForCard: Schema.Boolean,
});
export type FideProjectA2ACard = typeof FideProjectA2ACard.Type;

export const FideOAuthGrantSummary = Schema.Struct({
  sessionId: Schema.String,
  protocol: Schema.Literals(["mcp", "a2a"]),
  projectIds: Schema.NullOr(Schema.Array(ProjectId)),
});
export type FideOAuthGrantSummary = typeof FideOAuthGrantSummary.Type;

export const FideClientListResult = Schema.Struct({
  keys: Schema.Array(FideEnvironmentApiKey),
  a2aCards: Schema.Array(FideProjectA2ACard),
  oauthGrants: Schema.optionalKey(Schema.Array(FideOAuthGrantSummary)),
});
export type FideClientListResult = typeof FideClientListResult.Type;

/** What an operator sets on a key. Create and update both take the whole of it; omitting `modelSelection` clears the override. */
const environmentApiKeySettingsFields = {
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(100)),
  enabled: Schema.Boolean,
  scope: FideCreateEnvironmentApiKeyScope,
  threadVisibility: FideClientThreadVisibility,
  accessLevel: AuthMcpClientAccess,
  protocols: NonEmptyFideExternalProtocols,
  turnLimitSeconds: FideClientTurnLimitSeconds,
  allowedOrigins: FideClientAllowedOrigins,
  modelSelection: Schema.optionalKey(ModelSelection),
};

export const FideCreateEnvironmentApiKeyInput = Schema.Struct(environmentApiKeySettingsFields);
export type FideCreateEnvironmentApiKeyInput = typeof FideCreateEnvironmentApiKeyInput.Type;

export const FideUpdateEnvironmentApiKeyInput = Schema.Struct({
  keyId: TrimmedNonEmptyString,
  ...environmentApiKeySettingsFields,
});
export type FideUpdateEnvironmentApiKeyInput = typeof FideUpdateEnvironmentApiKeyInput.Type;

export const FideCreateEnvironmentApiKeyResult = Schema.Struct({
  key: FideEnvironmentApiKey,
  /** Shown once: only a salted hash is kept. */
  secret: TrimmedNonEmptyString,
});
export type FideCreateEnvironmentApiKeyResult = typeof FideCreateEnvironmentApiKeyResult.Type;

export const FideRevokeEnvironmentApiKeyInput = Schema.Struct({
  keyId: TrimmedNonEmptyString,
});
export type FideRevokeEnvironmentApiKeyInput = typeof FideRevokeEnvironmentApiKeyInput.Type;

export const FideRemoveA2ACardInput = Schema.Struct({
  projectId: ProjectId,
});
export type FideRemoveA2ACardInput = typeof FideRemoveA2ACardInput.Type;

export class FideClientError extends Schema.TaggedError<FideClientError>()("FideClientError", {
  message: Schema.String,
}) {}

export const FIDE_CLIENT_WS_METHODS = {
  fideClientList: "fide.client.list",
  fideA2aConfigure: "fide.a2a.configure",
  fideA2aRemove: "fide.a2a.remove",
  fideEnvironmentApiKeyCreate: "fide.environmentApiKey.create",
  fideEnvironmentApiKeyUpdate: "fide.environmentApiKey.update",
  fideEnvironmentApiKeyRevoke: "fide.environmentApiKey.revoke",
} as const;

const rpcError = Schema.Union([FideClientError, EnvironmentAuthorizationError]);

export const FideClientRpcs = [
  Rpc.make(FIDE_CLIENT_WS_METHODS.fideClientList, {
    payload: Schema.Struct({}),
    success: FideClientListResult,
    error: rpcError,
  }),
  Rpc.make(FIDE_CLIENT_WS_METHODS.fideA2aConfigure, {
    payload: FideProjectA2ACard,
    success: FideProjectA2ACard,
    error: rpcError,
  }),
  Rpc.make(FIDE_CLIENT_WS_METHODS.fideA2aRemove, {
    payload: FideRemoveA2ACardInput,
    error: rpcError,
  }),
  Rpc.make(FIDE_CLIENT_WS_METHODS.fideEnvironmentApiKeyCreate, {
    payload: FideCreateEnvironmentApiKeyInput,
    success: FideCreateEnvironmentApiKeyResult,
    error: rpcError,
  }),
  Rpc.make(FIDE_CLIENT_WS_METHODS.fideEnvironmentApiKeyUpdate, {
    payload: FideUpdateEnvironmentApiKeyInput,
    success: FideEnvironmentApiKey,
    error: rpcError,
  }),
  Rpc.make(FIDE_CLIENT_WS_METHODS.fideEnvironmentApiKeyRevoke, {
    payload: FideRevokeEnvironmentApiKeyInput,
    error: rpcError,
  }),
] as const;
