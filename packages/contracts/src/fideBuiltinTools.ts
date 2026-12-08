import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";
import { EnvironmentAuthorizationError } from "./auth.ts";
import { ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { FidePluginMcpTool } from "./fidePlugins.ts";

/**
 * Built-in tool groups a user can switch off. Browser and device tools keep upstream's
 * `enableAgentBrowserAccess` and `enableAgentDeviceAccess`.
 */
export const FideBuiltinToolGroupId = Schema.Literals([
  "core",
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
  /** Master switch for the built-in Fide MCP server (defaults to true). */
  enabled: Schema.optionalKey(Schema.Boolean),
  /** Stops this project's agents from reaching other projects; it does not stop others reaching in. */
  restrictToProject: Schema.optionalKey(Schema.Boolean),
  disabledGroups: Schema.optionalKey(Schema.Array(FideBuiltinToolGroupId)),
  /** Individual built-in tool names (`fide_*`) switched off. */
  disabledTools: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
});
export type FideBuiltinToolsPolicyLayer = typeof FideBuiltinToolsPolicyLayer.Type;

export const FideBuiltinToolsConfig = Schema.Struct({
  environment: FideBuiltinToolsPolicyLayer,
  projects: Schema.Record(ProjectId, FideBuiltinToolsPolicyLayer),
});
export type FideBuiltinToolsConfig = typeof FideBuiltinToolsConfig.Type;

export const FideBuiltinToolDisplayGroupId = Schema.Union([
  FideBuiltinToolGroupId,
  Schema.Literals(["browser", "device"]),
]);
export type FideBuiltinToolDisplayGroupId = typeof FideBuiltinToolDisplayGroupId.Type;

export const FideBuiltinToolGroupInfo = Schema.Struct({
  id: FideBuiltinToolDisplayGroupId,
  label: TrimmedNonEmptyString,
  description: TrimmedNonEmptyString,
  /** The names agents see (`fide_*`). */
  tools: Schema.Array(TrimmedNonEmptyString),
  /** Live MCP tool metadata (description and JSON Schema) for rendering with `McpToolDetails`. */
  toolDetails: Schema.optionalKey(Schema.Array(FidePluginMcpTool)),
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
    enabled: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
    restrictToProject: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
    disabledGroups: Schema.optionalKey(Schema.NullOr(Schema.Array(FideBuiltinToolGroupId))),
    disabledTools: Schema.optionalKey(Schema.NullOr(Schema.Array(TrimmedNonEmptyString))),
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
