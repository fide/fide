import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";
import { AuthMcpClientAccess, EnvironmentAuthorizationError } from "./auth.ts";
import { IsoDateTime, ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";
import { RuntimeMode } from "./providerPolicy.ts";

export const FIDE_CLIENT_MIN_TURN_LIMIT_SECONDS = 30;
export const FIDE_CLIENT_MAX_TURN_LIMIT_SECONDS = 3600;
export const FIDE_CLIENT_DEFAULT_TURN_LIMIT_SECONDS = 600;

/** Which projects a Server API key can reach. An empty `projects` array fails closed (all projects deleted). */
export const FideClientKeyScope = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("environment") }),
  Schema.Struct({
    kind: Schema.Literal("projects"),
    projectIds: Schema.Array(ProjectId),
  }),
]);
export type FideClientKeyScope = typeof FideClientKeyScope.Type;

export const FideClientCreateKeyScope = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("environment") }),
  Schema.Struct({
    kind: Schema.Literal("projects"),
    projectIds: Schema.Array(ProjectId).check(Schema.isMinLength(1)),
  }),
]);
export type FideClientCreateKeyScope = typeof FideClientCreateKeyScope.Type;

export const FideClientThreadVisibility = Schema.Literals(["own-threads", "all-threads"]);
export type FideClientThreadVisibility = typeof FideClientThreadVisibility.Type;

export const keyScopeIncludesProject = (scope: FideClientKeyScope, projectId: ProjectId): boolean =>
  scope.kind === "environment" || scope.projectIds.includes(projectId);

export const keyScopeIsEmpty = (scope: FideClientKeyScope): boolean =>
  scope.kind === "projects" && scope.projectIds.length === 0;

/** A key as clients see it; the secret is returned once, by `fide.client.createKey`. */
export const FideClientKey = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  /** The key's non-secret start (`fide_proj_<id>_` or `fide_env_<id>_`), so a caller's key can be matched to its entry. */
  prefix: TrimmedNonEmptyString,
  scope: FideClientKeyScope,
  threadVisibility: FideClientThreadVisibility,
  accessLevel: AuthMcpClientAccess,
  createdAt: IsoDateTime,
});
export type FideClientKey = typeof FideClientKey.Type;

/** A project's A2A v1.0 endpoint; it reuses the project's runtime mode, model, turn limit, and keys. */
export const FideClientA2ASettings = Schema.Struct({
  /** The Agent Card `name`. */
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  /** The Agent Card `description`, which A2A requires; also the single skill's description. */
  description: TrimmedNonEmptyString.check(Schema.isMaxLength(2000)),
  /** When true, the Agent Card needs a project key like JSON-RPC calls do. */
  requireAuthForCard: Schema.Boolean,
});
export type FideClientA2ASettings = typeof FideClientA2ASettings.Type;

/** What the operator sets for a project's Client API; `fide.client.configure` replaces it whole. */
export const FideClientProjectSettings = Schema.Struct({
  enabled: Schema.Boolean,
  /** Chosen by the operator; there is no default, so no endpoint silently gets Full access. */
  runtimeMode: RuntimeMode,
  /** Overrides the project's default model for external client threads. */
  modelSelection: Schema.optionalKey(ModelSelection),
  /** Server-side wall-clock turn limit in seconds; stops stalled unattended runs. */
  turnLimitSeconds: Schema.Number.check(
    Schema.isInt(),
    Schema.isBetween({
      minimum: FIDE_CLIENT_MIN_TURN_LIMIT_SECONDS,
      maximum: FIDE_CLIENT_MAX_TURN_LIMIT_SECONDS,
    }),
  ),
  /** Browser origins allowed to call this project's client endpoints over CORS. */
  allowedOrigins: Schema.Array(TrimmedNonEmptyString),
  /** A2A is served exactly while this is present and the project is enabled; absent means off. */
  a2a: Schema.optionalKey(FideClientA2ASettings),
});
export type FideClientProjectSettings = typeof FideClientProjectSettings.Type;

export const FideClientProjectEntry = Schema.Struct({
  ...FideClientProjectSettings.fields,
  projectId: ProjectId,
  keys: Schema.Array(FideClientKey),
});
export type FideClientProjectEntry = typeof FideClientProjectEntry.Type;

export const FideOAuthGrantSummary = Schema.Struct({
  sessionId: Schema.String,
  protocol: Schema.Literals(["mcp", "a2a"]),
  projectIds: Schema.NullOr(Schema.Array(ProjectId)),
});
export type FideOAuthGrantSummary = typeof FideOAuthGrantSummary.Type;

export const FideClientListResult = Schema.Struct({
  projects: Schema.Array(FideClientProjectEntry),
  keys: Schema.Array(FideClientKey),
  oauthGrants: Schema.optionalKey(Schema.Array(FideOAuthGrantSummary)),
});
export type FideClientListResult = typeof FideClientListResult.Type;

export const FideClientConfigureInput = Schema.Struct({
  ...FideClientProjectSettings.fields,
  projectId: ProjectId,
});
export type FideClientConfigureInput = typeof FideClientConfigureInput.Type;

export const FideClientCreateKeyInput = Schema.Struct({
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(100)),
  scope: FideClientCreateKeyScope,
  threadVisibility: FideClientThreadVisibility,
  accessLevel: AuthMcpClientAccess,
});
export type FideClientCreateKeyInput = typeof FideClientCreateKeyInput.Type;

export const FideClientCreateKeyResult = Schema.Struct({
  key: FideClientKey,
  /** Shown once: only a salted hash is kept. */
  secret: TrimmedNonEmptyString,
});
export type FideClientCreateKeyResult = typeof FideClientCreateKeyResult.Type;

export const FideClientRevokeKeyInput = Schema.Struct({
  keyId: TrimmedNonEmptyString,
});
export type FideClientRevokeKeyInput = typeof FideClientRevokeKeyInput.Type;

export class FideClientError extends Schema.TaggedError<FideClientError>()("FideClientError", {
  message: Schema.String,
}) {}

export const FIDE_CLIENT_WS_METHODS = {
  fideClientList: "fide.client.list",
  fideClientConfigure: "fide.client.configure",
  fideClientCreateKey: "fide.client.createKey",
  fideClientRevokeKey: "fide.client.revokeKey",
} as const;

const rpcError = Schema.Union([FideClientError, EnvironmentAuthorizationError]);

export const FideClientRpcs = [
  Rpc.make(FIDE_CLIENT_WS_METHODS.fideClientList, {
    payload: Schema.Struct({}),
    success: FideClientListResult,
    error: rpcError,
  }),
  Rpc.make(FIDE_CLIENT_WS_METHODS.fideClientConfigure, {
    payload: FideClientConfigureInput,
    success: FideClientProjectEntry,
    error: rpcError,
  }),
  Rpc.make(FIDE_CLIENT_WS_METHODS.fideClientCreateKey, {
    payload: FideClientCreateKeyInput,
    success: FideClientCreateKeyResult,
    error: rpcError,
  }),
  Rpc.make(FIDE_CLIENT_WS_METHODS.fideClientRevokeKey, {
    payload: FideClientRevokeKeyInput,
    error: rpcError,
  }),
] as const;
