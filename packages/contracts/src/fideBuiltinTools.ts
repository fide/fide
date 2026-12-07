import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";
import { EnvironmentAuthorizationError } from "./auth.ts";
import { ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";

/**
 * Built-in tool groups a user can switch off. Browser and device tools keep upstream's
 * `enableAgentBrowserAccess` and `enableAgentDeviceAccess`; core tools are always on.
 */
export const FideBuiltinToolGroupId = Schema.Literals([
  "threads",
  "sourceControl",
  "html",
  "schedules",
  "plugins",
  "environmentAdmin",
]);
export type FideBuiltinToolGroupId = typeof FideBuiltinToolGroupId.Type;

/** One scope's settings; an omitted field inherits the environment default. */
export const FideBuiltinToolsPolicyLayer = Schema.Struct({
  /** Stops this project's agents from reaching other projects; it does not stop others reaching in. */
  restrictToProject: Schema.optionalKey(Schema.Boolean),
  disabledGroups: Schema.optionalKey(Schema.Array(FideBuiltinToolGroupId)),
});
export type FideBuiltinToolsPolicyLayer = typeof FideBuiltinToolsPolicyLayer.Type;

export const FideBuiltinToolsConfig = Schema.Struct({
  environment: FideBuiltinToolsPolicyLayer,
  projects: Schema.Record(ProjectId, FideBuiltinToolsPolicyLayer),
});
export type FideBuiltinToolsConfig = typeof FideBuiltinToolsConfig.Type;

export const FideBuiltinToolGroupInfo = Schema.Struct({
  id: FideBuiltinToolGroupId,
  label: TrimmedNonEmptyString,
  description: TrimmedNonEmptyString,
  /** The names agents see (`fide_*`). */
  tools: Schema.Array(TrimmedNonEmptyString),
  /** Denied whenever a thread is limited to its project, whatever this group's switch says. */
  lockedWhenProjectScoped: Schema.optionalKey(Schema.Boolean),
});
export type FideBuiltinToolGroupInfo = typeof FideBuiltinToolGroupInfo.Type;

export const FideBuiltinToolsPolicyResult = Schema.Struct({
  config: FideBuiltinToolsConfig,
  groups: Schema.Array(FideBuiltinToolGroupInfo),
});
export type FideBuiltinToolsPolicyResult = typeof FideBuiltinToolsPolicyResult.Type;

export const FideBuiltinToolsSetPolicyInput = Schema.Struct({
  /** Omitted: change the environment default. */
  projectId: Schema.optionalKey(ProjectId),
  /** An omitted field stays as it is; `null` clears it so it inherits again. */
  patch: Schema.Struct({
    restrictToProject: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
    disabledGroups: Schema.optionalKey(Schema.NullOr(Schema.Array(FideBuiltinToolGroupId))),
  }),
});
export type FideBuiltinToolsSetPolicyInput = typeof FideBuiltinToolsSetPolicyInput.Type;

export class FideBuiltinToolsError extends Schema.TaggedError<FideBuiltinToolsError>()(
  "FideBuiltinToolsError",
  { message: Schema.String },
) {}

export const FIDE_BUILTIN_TOOLS_WS_METHODS = {
  fideToolsGetBuiltinPolicy: "fide.tools.getBuiltinPolicy",
  fideToolsSetBuiltinPolicy: "fide.tools.setBuiltinPolicy",
} as const;

const rpcError = Schema.Union([FideBuiltinToolsError, EnvironmentAuthorizationError]);

export const FideBuiltinToolsRpcs = [
  Rpc.make(FIDE_BUILTIN_TOOLS_WS_METHODS.fideToolsGetBuiltinPolicy, {
    payload: Schema.Struct({}),
    success: FideBuiltinToolsPolicyResult,
    error: rpcError,
  }),
  Rpc.make(FIDE_BUILTIN_TOOLS_WS_METHODS.fideToolsSetBuiltinPolicy, {
    payload: FideBuiltinToolsSetPolicyInput,
    success: FideBuiltinToolsPolicyResult,
    error: rpcError,
  }),
] as const;
