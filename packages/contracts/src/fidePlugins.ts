import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";

import { EnvironmentAuthorizationError } from "./auth.ts";
import { ThreadId, ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";

// Wire shapes for the environment's plugin record (`apps/server/src/fide/plugins/`).

const ViewKey = Schema.String.check(Schema.isPattern(/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/));
export const FidePluginViewAction = Schema.Literals([
  "thread.create",
  "thread.open",
  "thread.send",
  "thread.status",
  "context",
]);
const ViewTool = Schema.Struct({
  plugin: Schema.optionalKey(ViewKey),
  connection: ViewKey,
  name: TrimmedNonEmptyString,
  optional: Schema.optionalKey(Schema.Boolean),
});
export const FidePluginConnectionToolRequirement = Schema.Struct({
  name: TrimmedNonEmptyString,
  optional: Schema.optionalKey(Schema.Boolean),
  /** Expected JSON Schema subset (e.g. `required`, `properties`) checked for drift. */
  inputSchema: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
});
export type FidePluginConnectionToolRequirement = typeof FidePluginConnectionToolRequirement.Type;

export const FidePluginConnectionDependency = Schema.Struct({
  id: ViewKey,
  title: Schema.optionalKey(TrimmedNonEmptyString),
  description: Schema.optionalKey(TrimmedNonEmptyString),
  suggestedServer: Schema.optionalKey(
    Schema.Struct({
      name: Schema.optionalKey(TrimmedNonEmptyString),
      url: Schema.optionalKey(TrimmedNonEmptyString),
    }),
  ),
  tools: Schema.Array(FidePluginConnectionToolRequirement),
});
export type FidePluginConnectionDependency = typeof FidePluginConnectionDependency.Type;

export const FidePluginView = Schema.Struct({
  id: ViewKey,
  title: TrimmedNonEmptyString,
  icon: Schema.optionalKey(TrimmedNonEmptyString),
  csp: Schema.optionalKey(
    Schema.Struct({
      connectDomains: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
      resourceDomains: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
    }),
  ),
  source: Schema.Union([
    Schema.Struct({
      entry: Schema.String.check(Schema.isPattern(/^views\/(?:[\w-]+\/)*[\w-]+\.html$/)),
    }),
    Schema.Struct({
      server: ViewKey,
      resourceUri: Schema.String.check(Schema.isPattern(/^ui:\/\/[^\s]+$/)),
    }),
  ]),
  tools: Schema.optionalKey(Schema.Array(ViewTool)),
  openingTool: Schema.optionalKey(
    Schema.Struct({
      name: TrimmedNonEmptyString,
      arguments: Schema.Record(Schema.String, Schema.Unknown),
    }),
  ),
  actions: Schema.optionalKey(Schema.Array(FidePluginViewAction)),
});
export type FidePluginView = typeof FidePluginView.Type;

export const FidePluginInputValue = Schema.Union([Schema.String, Schema.Number, Schema.Boolean]);
export type FidePluginInputValue = typeof FidePluginInputValue.Type;

export const FidePluginInputValues = Schema.Record(Schema.String, FidePluginInputValue);
export type FidePluginInputValues = typeof FidePluginInputValues.Type;

export const FidePluginInputOption = Schema.Struct({
  value: Schema.String,
  label: Schema.String,
  description: Schema.optionalKey(Schema.String),
});
export type FidePluginInputOption = typeof FidePluginInputOption.Type;

export const FidePluginInputWhen = Schema.Record(
  Schema.String,
  Schema.Union([FidePluginInputValue, Schema.Array(FidePluginInputValue)]),
);
export type FidePluginInputWhen = typeof FidePluginInputWhen.Type;

export const FidePluginInputSpec = Schema.Struct({
  type: Schema.Literals(["string", "number", "boolean"]),
  title: Schema.String,
  description: Schema.String,
  default: Schema.optionalKey(FidePluginInputValue),
  required: Schema.optionalKey(Schema.Boolean),
  sensitive: Schema.optionalKey(Schema.Boolean),
  min: Schema.optionalKey(Schema.Number),
  max: Schema.optionalKey(Schema.Number),
  options: Schema.optionalKey(Schema.Array(FidePluginInputOption)),
  when: Schema.optionalKey(FidePluginInputWhen),
});
export type FidePluginInputSpec = typeof FidePluginInputSpec.Type;

/** Effective input value for condition evaluation: provided/saved value, else manifest default. */
function effectiveFidePluginInputValue(
  spec: FidePluginInputSpec,
  values: Readonly<Record<string, FidePluginInputValue | undefined>>,
  key: string,
): FidePluginInputValue | undefined {
  if (Object.hasOwn(values, key) && values[key] !== undefined) return values[key];
  return spec.default;
}

/**
 * Whether `key` is active under `specs` and `values`. An input with `when` is active only when
 * every referenced input is itself active and its effective value matches the condition.
 */
export function isFidePluginInputActive(
  specs: Readonly<Record<string, FidePluginInputSpec>>,
  values: Readonly<Record<string, FidePluginInputValue | undefined>>,
  key: string,
  visiting?: Set<string>,
): boolean {
  const spec = specs[key];
  if (spec === undefined) return false;
  const when = spec.when;
  if (when === undefined) return true;
  const seen = visiting ?? new Set<string>();
  if (seen.has(key)) return false;
  seen.add(key);
  for (const [depKey, expected] of Object.entries(when)) {
    const depSpec = specs[depKey];
    if (depSpec === undefined || !isFidePluginInputActive(specs, values, depKey, seen)) {
      seen.delete(key);
      return false;
    }
    const actual = effectiveFidePluginInputValue(depSpec, values, depKey);
    const matched = Array.isArray(expected)
      ? actual !== undefined && expected.includes(actual)
      : actual === expected;
    if (!matched) {
      seen.delete(key);
      return false;
    }
  }
  seen.delete(key);
  return true;
}

/** Active input values (including manifest defaults for active inputs); drops inactive entries. */
export function activeFidePluginInputs(
  specs: Readonly<Record<string, FidePluginInputSpec>>,
  values: Readonly<Record<string, FidePluginInputValue | undefined>>,
): FidePluginInputValues {
  const active: Record<string, FidePluginInputValue> = {};
  for (const [key, spec] of Object.entries(specs)) {
    if (!isFidePluginInputActive(specs, values, key)) continue;
    const value = effectiveFidePluginInputValue(spec, values, key);
    if (value !== undefined) active[key] = value;
  }
  return active;
}

/** Where a plugin was fetched from; a plugin installed from an environment folder has none. */
export const FidePluginSource = Schema.Struct({
  kind: Schema.Literal("github"),
  /** `owner/name` on github.com. */
  repository: Schema.String,
  /** The branch, tag, or commit the URL named; the default branch when it named none. */
  ref: Schema.String,
  /** The commit the plugin was fetched at; the checkout never moves off it. */
  commit: Schema.String,
  /** The plugin's folder in the repository; empty for the repository root. */
  path: Schema.String,
});
export type FidePluginSource = typeof FidePluginSource.Type;

export const FidePluginExecutionTier = Schema.Literals(["no-local-code", "local-code"]);
export type FidePluginExecutionTier = typeof FidePluginExecutionTier.Type;

export const FidePluginSkippedItem = Schema.Struct({
  kind: Schema.Literals(["mcp-server", "skill", "unsupported-component"]),
  name: Schema.String,
  reason: Schema.String,
});
export type FidePluginSkippedItem = typeof FidePluginSkippedItem.Type;

/** The plugin's folder could not be read; `problem` says what to fix. */
export const FidePluginUnavailable = Schema.Struct({
  status: Schema.Literal("unavailable"),
  problem: Schema.String,
});

export const FidePluginOAuthState = Schema.Literals(["signed-out", "connected", "needs-auth"]);
export type FidePluginOAuthState = typeof FidePluginOAuthState.Type;

export const FideManagedConnectionOwnerKind = Schema.Literals(["standalone", "plugin"]);
export type FideManagedConnectionOwnerKind = typeof FideManagedConnectionOwnerKind.Type;

export const FideManagedConnection = Schema.Struct({
  /** Stable opaque ID independent of server name and URL; rotated on replacement. */
  id: TrimmedNonEmptyString,
  ownerKind: FideManagedConnectionOwnerKind,
  /** Owning plugin name when `ownerKind === "plugin"`. */
  ownerPlugin: Schema.optionalKey(TrimmedNonEmptyString),
  serverName: TrimmedNonEmptyString,
  transport: Schema.Literals(["stdio", "http", "streamable-http", "sse"]),
  summary: Schema.String,
  url: Schema.optionalKey(Schema.String),
  oauth: Schema.optionalKey(FidePluginOAuthState),
  /** Verified account identity when supplied by the service; absent means account unknown. */
  accountLabel: Schema.optionalKey(TrimmedNonEmptyString),
  /** Whether agents have this connection enabled globally in settings. */
  agentEnabled: Schema.Boolean,
});
export type FideManagedConnection = typeof FideManagedConnection.Type;

export const FideConnectionDriftIssue = Schema.Struct({
  tool: Schema.String,
  optional: Schema.Boolean,
  kind: Schema.Literals(["missing-tool", "schema-mismatch"]),
  detail: Schema.String,
});
export type FideConnectionDriftIssue = typeof FideConnectionDriftIssue.Type;

export const FideConnectionDriftStatus = Schema.Struct({
  status: Schema.Literals(["ok", "degraded", "blocked", "unavailable"]),
  summary: Schema.String,
  issues: Schema.Array(FideConnectionDriftIssue),
});
export type FideConnectionDriftStatus = typeof FideConnectionDriftStatus.Type;

export const FidePluginConnectionBinding = Schema.Struct({
  projectId: ProjectId,
  plugin: TrimmedNonEmptyString,
  dependencyId: ViewKey,
  connectionId: TrimmedNonEmptyString,
  /** True when the bound `connectionId` no longer matches a live connection on this environment. */
  stale: Schema.Boolean,
  /** Views and hooks on this plugin that depend on this binding. */
  views: Schema.Array(Schema.String),
  hooks: Schema.Array(Schema.String),
  updatedAt: Schema.String,
});
export type FidePluginConnectionBinding = typeof FidePluginConnectionBinding.Type;

export const FidePluginsListConnectionsResult = Schema.Struct({
  connections: Schema.Array(FideManagedConnection),
  bindings: Schema.Array(FidePluginConnectionBinding),
});
export type FidePluginsListConnectionsResult = typeof FidePluginsListConnectionsResult.Type;

export const FidePluginsBindConnectionInput = Schema.Struct({
  projectId: ProjectId,
  plugin: TrimmedNonEmptyString,
  dependencyId: ViewKey,
  connectionId: TrimmedNonEmptyString,
});
export type FidePluginsBindConnectionInput = typeof FidePluginsBindConnectionInput.Type;

export const FidePluginsUnbindConnectionInput = Schema.Struct({
  projectId: ProjectId,
  plugin: TrimmedNonEmptyString,
  dependencyId: ViewKey,
});
export type FidePluginsUnbindConnectionInput = typeof FidePluginsUnbindConnectionInput.Type;

export const FidePluginsCheckConnectionDriftInput = Schema.Struct({
  projectId: ProjectId,
  plugin: TrimmedNonEmptyString,
  dependencyId: ViewKey,
});
export type FidePluginsCheckConnectionDriftInput = typeof FidePluginsCheckConnectionDriftInput.Type;

/** One MCP tool exposed to models, with its live description and JSON Schema. */
export const FidePluginMcpTool = Schema.Struct({
  name: Schema.String,
  modelName: Schema.String,
  description: Schema.optionalKey(Schema.String),
  originalDescription: Schema.optionalKey(Schema.String),
  inputSchema: Schema.optionalKey(Schema.Unknown),
});
export type FidePluginMcpTool = typeof FidePluginMcpTool.Type;

/** Live status of one MCP server declared by an installed plugin. */
export const FidePluginMcpServerStatus = Schema.Union([
  Schema.Struct({
    name: Schema.String,
    status: Schema.Literal("off"),
    oauth: Schema.optionalKey(FidePluginOAuthState),
  }),
  Schema.Struct({
    name: Schema.String,
    status: Schema.Literal("connecting"),
    oauth: Schema.optionalKey(FidePluginOAuthState),
  }),
  Schema.Struct({
    name: Schema.String,
    status: Schema.Literal("connected"),
    toolCount: Schema.Number,
    tools: Schema.optionalKey(Schema.Array(FidePluginMcpTool)),
    oauth: Schema.optionalKey(FidePluginOAuthState),
  }),
  Schema.Struct({
    name: Schema.String,
    status: Schema.Literal("needs-auth"),
    problem: Schema.String,
    /** True when a grant existed before (reconnect) rather than first-time sign-in. */
    hasGrant: Schema.optionalKey(Schema.Boolean),
    oauth: Schema.optionalKey(FidePluginOAuthState),
  }),
  Schema.Struct({
    name: Schema.String,
    status: Schema.Literal("failed"),
    problem: Schema.String,
    oauth: Schema.optionalKey(FidePluginOAuthState),
  }),
]);
export type FidePluginMcpServerStatus = typeof FidePluginMcpServerStatus.Type;

export const FidePluginRuntime = Schema.Struct({
  mcpServers: Schema.Array(FidePluginMcpServerStatus),
  /** Non-connection runtime problems (e.g. missing picked tool, duplicate tool, view URI conflict). */
  problems: Schema.Array(Schema.String),
});
export type FidePluginRuntime = typeof FidePluginRuntime.Type;

export const FidePluginToolOverride = Schema.Struct({
  description: Schema.optionalKey(Schema.String),
});
export type FidePluginToolOverride = typeof FidePluginToolOverride.Type;
export const FidePluginServerSettings = Schema.Array(
  Schema.Struct({
    server: TrimmedNonEmptyString,
    projectId: Schema.NullOr(ProjectId),
    enabled: Schema.Boolean,
  }),
);

export function pluginServerEnabled(
  settings: typeof FidePluginServerSettings.Type | undefined,
  server: string,
  projectId: ProjectId | null,
) {
  return (
    settings?.find((s) => s.server === server && s.projectId === projectId)?.enabled ??
    settings?.find((s) => s.server === server && s.projectId === null)?.enabled ??
    true
  );
}

export const FidePluginToolOverrides = Schema.Record(Schema.String, FidePluginToolOverride);

/** Fide events a plugin hook can subscribe to; each has a payload schema below. */
export const FIDE_PLUGIN_HOOK_EVENTS = [
  "turn.completed",
  "thread.created",
  "thread.settled",
  "pull-request.changed",
  "prompt.submit",
] as const;
export const FidePluginHookEvent = Schema.Literals(FIDE_PLUGIN_HOOK_EVENTS);
export type FidePluginHookEvent = typeof FidePluginHookEvent.Type;

/** Terminal run statuses a `turn.completed` hook can list; an unlisted hook gets `completed` only. */
export const FIDE_PLUGIN_HOOK_TURN_STATUSES = [
  "completed",
  "failed",
  "interrupted",
  "cancelled",
] as const;
export const FidePluginHookTurnStatus = Schema.Literals(FIDE_PLUGIN_HOOK_TURN_STATUSES);
export type FidePluginHookTurnStatus = typeof FidePluginHookTurnStatus.Type;

/**
 * What Fide does with a `prompt.submit` hook that cannot answer (the call failed, timed out, or
 * returned malformed output, or its server is not connected): `continue` sends the prompt anyway,
 * `block` refuses it.
 */
export const FIDE_PLUGIN_HOOK_ON_FAILURE = ["continue", "block"] as const;
export const FidePluginHookOnFailure = Schema.Literals(FIDE_PLUGIN_HOOK_ON_FAILURE);
export type FidePluginHookOnFailure = typeof FidePluginHookOnFailure.Type;

/**
 * One `extensions["work.fide"].hooks` entry: when `event` happens, Fide calls `tool` on the
 * plugin's MCP `server` with `input`, whose strings may hold `${path}` placeholders resolved
 * against the event's payload. `tool` need not be among the server's picked `tools`.
 */
export const FidePluginHook = Schema.Struct({
  event: FidePluginHookEvent,
  server: Schema.String.check(Schema.isMinLength(1)),
  tool: Schema.String.check(Schema.isMinLength(1)),
  input: Schema.Record(Schema.String, Schema.Json),
  /** `turn.completed` only; default `["completed"]`. */
  statuses: Schema.optionalKey(Schema.Array(FidePluginHookTurnStatus)),
  /** `turn.completed` only; default false. */
  includeSubagents: Schema.optionalKey(Schema.Boolean),
  /** `prompt.submit` only; default `"continue"`. */
  onFailure: Schema.optionalKey(FidePluginHookOnFailure),
});
export type FidePluginHook = typeof FidePluginHook.Type;

// Hook payloads change only by adding fields; a breaking change ships as a new event name.
// Only `prompt.submit` carries message text from a user or guest, because gating needs it; the
// other events carry what the agent replied.

const HookIssue = Schema.Struct({
  tracker: Schema.String,
  host: Schema.String,
  scope: Schema.String,
  key: Schema.String,
  displayKey: Schema.String,
  title: Schema.String,
  url: Schema.String,
});

const HookPullRequest = Schema.Struct({
  url: Schema.String,
  repository: Schema.String,
  number: Schema.Int,
  /** Null until the first sync reads the pull request. */
  state: Schema.NullOr(Schema.Literals(["open", "closed", "merged"])),
});

const HookReply = Schema.Struct({
  /** The agent's last message of the turn; null when it sent none. */
  text: Schema.NullOr(Schema.String),
  /** The text was cut to the hook reply limit. */
  truncated: Schema.Boolean,
});

const hookPayloadFields = {
  /** The orchestration event this payload came from; a receiver can dedupe on it. */
  eventId: Schema.String,
  occurredAt: Schema.String,
  thread: Schema.Struct({
    id: Schema.String,
    title: Schema.String,
    parentThreadId: Schema.NullOr(Schema.String),
    isSubagent: Schema.Boolean,
    branch: Schema.NullOr(Schema.String),
  }),
  project: Schema.Struct({ id: Schema.String, title: Schema.String }),
  provider: Schema.Struct({
    /** The provider driver (such as `claude` or `codex`); null where Fide could not resolve it. */
    driver: Schema.NullOr(Schema.String),
    instanceId: Schema.String,
    model: Schema.String,
  }),
  /** Linked issues, in link order, keyed by tracker (`github`, `jira`, `linear`). */
  issues: Schema.Record(Schema.String, Schema.Array(HookIssue)),
  pullRequests: Schema.Array(HookPullRequest),
};

export const FidePluginHookTurnCompletedPayload = Schema.Struct({
  type: Schema.Literal("turn.completed"),
  ...hookPayloadFields,
  turn: Schema.Struct({
    id: Schema.String,
    status: FidePluginHookTurnStatus,
    completedAt: Schema.NullOr(Schema.String),
  }),
  reply: HookReply,
});

export const FidePluginHookThreadCreatedPayload = Schema.Struct({
  type: Schema.Literal("thread.created"),
  ...hookPayloadFields,
});

export const FidePluginHookThreadSettledPayload = Schema.Struct({
  type: Schema.Literal("thread.settled"),
  ...hookPayloadFields,
  settledAt: Schema.NullOr(Schema.String),
  /** The reply of the thread's latest completed turn. */
  reply: HookReply,
});

export const FidePluginHookPullRequestChangedPayload = Schema.Struct({
  type: Schema.Literal("pull-request.changed"),
  ...hookPayloadFields,
  pullRequest: Schema.Struct({
    url: Schema.String,
    repository: Schema.String,
    number: Schema.Int,
    title: Schema.String,
    state: Schema.Literals(["open", "closed", "merged"]),
    /** Null when this is the first state Fide read for the pull request. */
    previousState: Schema.NullOr(Schema.Literals(["open", "closed", "merged"])),
    isDraft: Schema.Boolean,
  }),
});

export const FidePluginHookPromptSubmitPayload = Schema.Struct({
  type: Schema.Literal("prompt.submit"),
  ...hookPayloadFields,
  prompt: Schema.Struct({
    /** What the person sent; a guest's own words for a guest's message. */
    text: Schema.String,
    /** The text was cut to the hook prompt limit. */
    truncated: Schema.Boolean,
  }),
  /** The message came from a guest of a shared thread, not from the owner. */
  guest: Schema.Boolean,
});

export const FidePluginHookPayloadSchemas = {
  "turn.completed": FidePluginHookTurnCompletedPayload,
  "thread.created": FidePluginHookThreadCreatedPayload,
  "thread.settled": FidePluginHookThreadSettledPayload,
  "pull-request.changed": FidePluginHookPullRequestChangedPayload,
  "prompt.submit": FidePluginHookPromptSubmitPayload,
} as const satisfies Record<FidePluginHookEvent, Schema.Top>;

export type FidePluginHookPayloads = {
  readonly [E in FidePluginHookEvent]: (typeof FidePluginHookPayloadSchemas)[E]["Type"];
};
export type FidePluginHookPayload<E extends FidePluginHookEvent = FidePluginHookEvent> =
  FidePluginHookPayloads[E];

/** A hook as shown for review: when it fires, what it calls, and which event fields it sends. */
export const FidePluginHookSummary = Schema.Struct({
  event: FidePluginHookEvent,
  server: Schema.String,
  tool: Schema.String,
  /** Event payload fields the hook's `input` reads; `event` stands for the whole payload. */
  payloadFields: Schema.Array(Schema.String),
  /** `turn.completed` only; `["completed"]` when the manifest lists none. */
  statuses: Schema.optionalKey(Schema.Array(FidePluginHookTurnStatus)),
  /** `turn.completed` only. */
  includeSubagents: Schema.optionalKey(Schema.Boolean),
  /** `prompt.submit` only; `"continue"` when the manifest says nothing. */
  onFailure: Schema.optionalKey(FidePluginHookOnFailure),
});
export type FidePluginHookSummary = typeof FidePluginHookSummary.Type;

export const FidePluginSummary = Schema.Struct({
  status: Schema.Literal("ok"),
  version: Schema.optionalKey(Schema.String),
  description: Schema.optionalKey(Schema.String),
  format: Schema.Literals(["agent-plugins", "claude"]),
  executionTier: Schema.optionalKey(FidePluginExecutionTier),
  skills: Schema.Array(Schema.Struct({ name: Schema.String, description: Schema.String })),
  mcpServers: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      transport: Schema.Literals(["stdio", "streamable-http", "sse"]),
      /**
       * What it runs: the command line of a stdio server, the URL of a remote one. Optional so a
       * newer client can still list plugins on an environment that predates it.
       */
      runs: Schema.optionalKey(Schema.String),
    }),
  ),
  inputs: Schema.Record(Schema.String, FidePluginInputSpec),
  skipped: Schema.optionalKey(Schema.Array(FidePluginSkippedItem)),
  connections: Schema.optionalKey(Schema.Array(FidePluginConnectionDependency)),
  views: Schema.optionalKey(Schema.Array(FidePluginView)),
  /** What each hook sends and where; absent from servers that predate hooks. */
  hooks: Schema.optionalKey(Schema.Array(FidePluginHookSummary)),
  warnings: Schema.Array(Schema.String),
});

export const FidePluginEntry = Schema.Struct({
  viewFingerprint: Schema.optionalKey(Schema.String),
  viewsPendingReview: Schema.optionalKey(Schema.Array(ProjectId)),
  name: Schema.String,
  root: Schema.String,
  /** The version when installed; the folder may have changed since. */
  version: Schema.optionalKey(Schema.String),
  /** Absent for a plugin installed from a folder on the environment. */
  source: Schema.optionalKey(FidePluginSource),
  /** Canonical `sha256:<hex>` digest of the plugin folder recorded at install time. */
  digest: Schema.optionalKey(Schema.String),
  /** Fingerprint of the hooks the manifest declares now; absent when it declares none. */
  hooksFingerprint: Schema.optionalKey(Schema.String),
  /** The hooks fingerprint the user approved; absent until they approve. */
  approvedHooksFingerprint: Schema.optionalKey(Schema.String),
  /** The manifest declares hooks the user has not approved, so none of its hooks run. */
  hooksPendingReview: Schema.optionalKey(Schema.Boolean),
  inputs: FidePluginInputValues,
  /** Keys of sensitive inputs stored on this environment; values are never sent to clients. */
  redactedInputs: Schema.optionalKey(Schema.Array(Schema.String)),
  enabledProjectIds: Schema.Array(ProjectId),
  serverSettings: Schema.optionalKey(FidePluginServerSettings),
  disabledTools: Schema.optionalKey(Schema.Array(Schema.String)),
  toolOverrides: Schema.optionalKey(FidePluginToolOverrides),
  installedAt: Schema.String,
  definition: Schema.Union([FidePluginSummary, FidePluginUnavailable]),
  /** Live MCP server state on this environment; absent from servers that predate it. */
  runtime: Schema.optionalKey(FidePluginRuntime),
});
export type FidePluginEntry = typeof FidePluginEntry.Type;

export const FidePluginOverlap = Schema.Struct({
  plugin: Schema.String,
  pluginServer: Schema.String,
  standaloneServer: Schema.String,
});
export type FidePluginOverlap = typeof FidePluginOverlap.Type;

export const FidePluginsListResult = Schema.Struct({ plugins: Schema.Array(FidePluginEntry) });
export type FidePluginsListResult = typeof FidePluginsListResult.Type;

export const FidePluginsOverlapsInput = Schema.Struct({ projectId: ProjectId });
export type FidePluginsOverlapsInput = typeof FidePluginsOverlapsInput.Type;

export const FidePluginsOverlapsResult = Schema.Struct({
  overlaps: Schema.Array(FidePluginOverlap),
});
export type FidePluginsOverlapsResult = typeof FidePluginsOverlapsResult.Type;

/** What to install: a folder on the environment, or a checkout `prepare` fetched. */
export const FidePluginsInstallSource = Schema.Union([
  Schema.Struct({ root: TrimmedNonEmptyString }),
  Schema.Struct({ staged: TrimmedNonEmptyString }),
]);
export type FidePluginsInstallSource = typeof FidePluginsInstallSource.Type;

const installOptions = {
  approveViews: Schema.optionalKey(Schema.Boolean),
  inputs: Schema.optionalKey(FidePluginInputValues),
  /** Projects to turn the plugin on for, saved with the install. */
  enabledProjectIds: Schema.optionalKey(Schema.Array(ProjectId)),
  /** Expected `sha256:<hex>` digest from `prepare`; install fails if the folder changed since. */
  expectedDigest: Schema.optionalKey(TrimmedNonEmptyString),
};

export const FidePluginsInstallInput = Schema.Union([
  Schema.Struct({ root: TrimmedNonEmptyString, ...installOptions }),
  Schema.Struct({ staged: TrimmedNonEmptyString, ...installOptions }),
]);
export type FidePluginsInstallInput = typeof FidePluginsInstallInput.Type;

/** `source` is an absolute folder path on the environment or a github.com folder URL. */
export const FidePluginsPrepareInput = Schema.Struct({ source: TrimmedNonEmptyString });
export type FidePluginsPrepareInput = typeof FidePluginsPrepareInput.Type;

/** What `install` would record, for review. Nothing is recorded until `install` runs. */
export const FidePluginsPrepareResult = Schema.Struct({
  name: Schema.String,
  /** Pass to `install`. A fetched checkout is deleted by `discard` or after it expires. */
  install: FidePluginsInstallSource,
  source: Schema.optionalKey(FidePluginSource),
  /** Canonical `sha256:<hex>` digest of the prepared plugin folder. */
  digest: Schema.optionalKey(Schema.String),
  definition: FidePluginSummary,
});
export type FidePluginsPrepareResult = typeof FidePluginsPrepareResult.Type;

/** One installable entry parsed from a `marketplace.json` catalog. */
export const FidePluginMarketplaceEntry = Schema.Struct({
  name: Schema.String,
  /** GitHub URL or local folder path ready to pass to `fide.plugins.prepare`. */
  source: Schema.String,
  description: Schema.optionalKey(Schema.String),
  version: Schema.optionalKey(Schema.String),
  category: Schema.optionalKey(Schema.String),
  tags: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type FidePluginMarketplaceEntry = typeof FidePluginMarketplaceEntry.Type;

/**
 * Returned by `fide.plugins.prepare` when a GitHub repository or folder has no root plugin
 * manifest but contains a `marketplace.json` catalog; the client lets the user pick a plugin and
 * prepares its resolved `source`.
 */
export const FidePluginMarketplace = Schema.Struct({
  kind: Schema.Literal("marketplace"),
  name: Schema.String,
  description: Schema.optionalKey(Schema.String),
  /** Relative path to the marketplace manifest that was read. */
  manifestPath: Schema.String,
  source: Schema.optionalKey(FidePluginSource),
  plugins: Schema.Array(FidePluginMarketplaceEntry),
  /** Entries skipped because their source type is unsupported or invalid. */
  skippedCount: Schema.Number,
});
export type FidePluginMarketplace = typeof FidePluginMarketplace.Type;

export const FidePluginsPrepareResponse = Schema.Union([
  FidePluginsPrepareResult,
  FidePluginMarketplace,
]);
export type FidePluginsPrepareResponse = typeof FidePluginsPrepareResponse.Type;

export const isFidePluginMarketplace = (
  value: FidePluginsPrepareResponse,
): value is FidePluginMarketplace => "kind" in value && value.kind === "marketplace";

export const FidePluginsDiscardInput = Schema.Struct({ staged: TrimmedNonEmptyString });
export type FidePluginsDiscardInput = typeof FidePluginsDiscardInput.Type;

export const FidePluginsUninstallInput = Schema.Struct({ name: TrimmedNonEmptyString });
export type FidePluginsUninstallInput = typeof FidePluginsUninstallInput.Type;

export const FidePluginsSetProjectEnabledInput = Schema.Struct({
  viewFingerprint: Schema.optionalKey(TrimmedNonEmptyString),
  reviewOnly: Schema.optionalKey(Schema.Boolean),
  name: TrimmedNonEmptyString,
  projectId: ProjectId,
  enabled: Schema.Boolean,
});
export type FidePluginsSetProjectEnabledInput = typeof FidePluginsSetProjectEnabledInput.Type;

/** Approves the hooks as `fingerprint` names them; fails when the manifest's hooks changed since. */
export const FidePluginsApproveHooksInput = Schema.Struct({
  name: TrimmedNonEmptyString,
  fingerprint: TrimmedNonEmptyString,
});
export type FidePluginsApproveHooksInput = typeof FidePluginsApproveHooksInput.Type;

export const FidePluginsRetryInput = Schema.Struct({ name: TrimmedNonEmptyString });
export type FidePluginsRetryInput = typeof FidePluginsRetryInput.Type;

export const FidePluginOAuthServerStatus = Schema.Struct({
  server: Schema.String,
  status: FidePluginOAuthState,
  url: Schema.optionalKey(Schema.String),
  problem: Schema.optionalKey(Schema.String),
  hasGrant: Schema.optionalKey(Schema.Boolean),
});
export type FidePluginOAuthServerStatus = typeof FidePluginOAuthServerStatus.Type;

export const FidePluginsOAuthStartInput = Schema.Struct({
  name: TrimmedNonEmptyString,
  server: TrimmedNonEmptyString,
  /** Origin the user's browser reaches this environment on, for the redirect callback. */
  callbackOrigin: Schema.optionalKey(TrimmedNonEmptyString),
});
export type FidePluginsOAuthStartInput = typeof FidePluginsOAuthStartInput.Type;

export const FidePluginsOAuthStartResult = Schema.Struct({
  flowId: Schema.String,
  authorizationUrl: Schema.String,
  redirectUri: Schema.String,
});
export type FidePluginsOAuthStartResult = typeof FidePluginsOAuthStartResult.Type;

export const FidePluginsOAuthCompleteInput = Schema.Struct({
  flowId: TrimmedNonEmptyString,
  redirectUrl: TrimmedNonEmptyString,
});
export type FidePluginsOAuthCompleteInput = typeof FidePluginsOAuthCompleteInput.Type;

export const FidePluginsOAuthWaitInput = Schema.Struct({
  flowId: TrimmedNonEmptyString,
});
export type FidePluginsOAuthWaitInput = typeof FidePluginsOAuthWaitInput.Type;

export const FidePluginsOAuthSignOutInput = Schema.Struct({
  name: TrimmedNonEmptyString,
  server: TrimmedNonEmptyString,
});
export type FidePluginsOAuthSignOutInput = typeof FidePluginsOAuthSignOutInput.Type;

/** Changes only the inputs given; omitted inputs, and blank sensitive strings, keep their value. */
export const FidePluginsUpdateInputsInput = Schema.Struct({
  name: TrimmedNonEmptyString,
  inputs: FidePluginInputValues,
  /** Inputs to reset to their manifest default, or to no value when they have none. */
  clearInputs: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type FidePluginsUpdateInputsInput = typeof FidePluginsUpdateInputsInput.Type;

export const FidePluginInspectFileEntry = Schema.Struct({
  path: Schema.String,
  size: Schema.Number,
});
export type FidePluginInspectFileEntry = typeof FidePluginInspectFileEntry.Type;

export const FidePluginsListFilesInput = Schema.Struct({
  name: TrimmedNonEmptyString,
});
export type FidePluginsListFilesInput = typeof FidePluginsListFilesInput.Type;

export const FidePluginsListFilesResult = Schema.Struct({
  root: Schema.String,
  files: Schema.Array(FidePluginInspectFileEntry),
});
export type FidePluginsListFilesResult = typeof FidePluginsListFilesResult.Type;

export const FidePluginsReadFileInput = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("plugin"),
    name: TrimmedNonEmptyString,
    relativePath: TrimmedNonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("skill"),
    skillPath: TrimmedNonEmptyString,
    relativePath: Schema.optionalKey(TrimmedNonEmptyString),
  }),
  Schema.Struct({
    kind: Schema.Literal("mcp-script"),
    serverName: TrimmedNonEmptyString,
    projectId: Schema.optionalKey(ProjectId),
    filePath: TrimmedNonEmptyString,
  }),
]);
export type FidePluginsReadFileInput = typeof FidePluginsReadFileInput.Type;

export const FidePluginsReadFileResult = Schema.Struct({
  path: Schema.String,
  content: Schema.String,
  size: Schema.Number,
  truncated: Schema.Boolean,
  writable: Schema.optionalKey(Schema.Boolean),
  files: Schema.optionalKey(Schema.Array(FidePluginInspectFileEntry)),
  /** Skills: the folder `files` lists, which deleting the skill removes. */
  root: Schema.optionalKey(Schema.String),
  /** Skills: the folder also holds entries `files` leaves out (hidden, skipped or past the caps). */
  filesUnlisted: Schema.optionalKey(Schema.Boolean),
});
export type FidePluginsReadFileResult = typeof FidePluginsReadFileResult.Type;

export const FidePluginsInspectMcpServerInput = Schema.Struct({
  name: TrimmedNonEmptyString,
  projectId: Schema.optionalKey(ProjectId),
});
export type FidePluginsInspectMcpServerInput = typeof FidePluginsInspectMcpServerInput.Type;

export const FidePluginsInspectMcpServerResult = Schema.Struct({
  tools: Schema.Array(FidePluginMcpTool),
  scriptFiles: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      label: Schema.String,
    }),
  ),
  problem: Schema.optionalKey(Schema.String),
});
export type FidePluginsInspectMcpServerResult = typeof FidePluginsInspectMcpServerResult.Type;

export const FidePluginsSetServerEnabledInput = Schema.Struct({
  name: TrimmedNonEmptyString,
  server: TrimmedNonEmptyString,
  projectId: Schema.NullOr(ProjectId),
  enabled: Schema.Boolean,
});
export type FidePluginsSetServerEnabledInput = typeof FidePluginsSetServerEnabledInput.Type;

export const FidePluginsSetToolEnabledInput = Schema.Struct({
  name: TrimmedNonEmptyString,
  toolName: TrimmedNonEmptyString,
  enabled: Schema.Boolean,
});
export type FidePluginsSetToolEnabledInput = typeof FidePluginsSetToolEnabledInput.Type;

export const FidePluginsCallToolInput = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("plugin"),
    plugin: TrimmedNonEmptyString,
    toolName: TrimmedNonEmptyString,
    arguments: Schema.Record(Schema.String, Schema.Unknown),
  }),
  Schema.Struct({
    kind: Schema.Literal("standalone"),
    serverName: TrimmedNonEmptyString,
    projectId: Schema.optionalKey(ProjectId),
    toolName: TrimmedNonEmptyString,
    arguments: Schema.Record(Schema.String, Schema.Unknown),
  }),
]);
export type FidePluginsCallToolInput = typeof FidePluginsCallToolInput.Type;

export const FidePluginsCallToolResult = Schema.Struct({
  isError: Schema.Boolean,
  content: Schema.Array(Schema.Unknown),
  structuredContent: Schema.optionalKey(Schema.Unknown),
  durationMs: Schema.Number,
});
export type FidePluginsCallToolResult = typeof FidePluginsCallToolResult.Type;

export const FideNativeMcpProvider = Schema.Literals([
  "claude",
  "codex",
  "opencode",
  "cursor",
  "kiro",
  "pi",
  "antigravity",
  "fx",
]);
export type FideNativeMcpProvider = typeof FideNativeMcpProvider.Type;
const FideNativeMcpFormat = Schema.Literals(["json", "toml"]);
export const FideNativeMcpServer = Schema.Struct({
  id: Schema.String,
  provider: FideNativeMcpProvider,
  name: Schema.String,
  scope: Schema.Literals(["user", "project"]),
  filePath: Schema.String,
  format: FideNativeMcpFormat,
  keyPath: Schema.Array(Schema.String),
  transportType: Schema.Literals(["stdio", "http"]),
  summary: Schema.String,
  hasSecrets: Schema.Boolean,
  disabled: Schema.optionalKey(Schema.Boolean),
  fingerprint: Schema.String,
  icon: Schema.optionalKey(Schema.String),
  addedAs: Schema.optionalKey(Schema.String),
  pluginMatches: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        plugin: Schema.String,
        server: Schema.String,
        enabledHere: Schema.optionalKey(Schema.Boolean),
      }),
    ),
  ),
  droppedKeys: Schema.optionalKey(Schema.Array(Schema.String)),
  unsupported: Schema.optionalKey(Schema.Literals(["sse"])),
});
export type FideNativeMcpServer = typeof FideNativeMcpServer.Type;
export const FideNativeMcpConfigIssue = Schema.Struct({
  provider: FideNativeMcpProvider,
  filePath: Schema.String,
  message: Schema.String,
});
export type FideNativeMcpConfigIssue = typeof FideNativeMcpConfigIssue.Type;

const nativeMcpProject = { projectId: Schema.optionalKey(ProjectId) };
const nativeMcpSource = {
  ...nativeMcpProject,
  filePath: TrimmedNonEmptyString,
  keyPath: Schema.Array(Schema.String),
  format: FideNativeMcpFormat,
};
const nativeMcpMutation = {
  ...nativeMcpSource,
  provider: FideNativeMcpProvider,
  fingerprint: TrimmedNonEmptyString,
};
export const FidePluginsListNativeMcpInput = Schema.Struct(nativeMcpProject);
export type FidePluginsListNativeMcpInput = typeof FidePluginsListNativeMcpInput.Type;
export const FidePluginsListNativeMcpResult = Schema.Struct({
  hasIconLookups: Schema.optionalKey(Schema.Boolean),
  servers: Schema.Array(FideNativeMcpServer),
  issues: Schema.Array(FideNativeMcpConfigIssue),
});
export type FidePluginsListNativeMcpResult = typeof FidePluginsListNativeMcpResult.Type;

export const FidePluginsInspectNativeMcpInput = Schema.Struct(nativeMcpSource);
export type FidePluginsInspectNativeMcpInput = typeof FidePluginsInspectNativeMcpInput.Type;

export const FidePluginsCallNativeMcpToolInput = Schema.Struct({
  ...nativeMcpSource,
  toolName: TrimmedNonEmptyString,
  arguments: Schema.Record(Schema.String, Schema.Unknown),
});
export type FidePluginsCallNativeMcpToolInput = typeof FidePluginsCallNativeMcpToolInput.Type;

export const FidePluginsRemoveNativeMcpInput = Schema.Struct(nativeMcpMutation);
export type FidePluginsRemoveNativeMcpInput = typeof FidePluginsRemoveNativeMcpInput.Type;
export const FidePluginsRemoveNativeMcpResult = Schema.Struct({
  removedFrom: Schema.String,
});
export type FidePluginsRemoveNativeMcpResult = typeof FidePluginsRemoveNativeMcpResult.Type;

export const FidePluginsSetNativeMcpEnabledInput = Schema.Struct({
  ...nativeMcpMutation,
  enabled: Schema.Boolean,
});
export type FidePluginsSetNativeMcpEnabledInput = typeof FidePluginsSetNativeMcpEnabledInput.Type;
export const FidePluginsSetNativeMcpEnabledResult = Schema.Struct({
  updatedIn: Schema.String,
  enabled: Schema.Boolean,
});
export type FidePluginsSetNativeMcpEnabledResult = typeof FidePluginsSetNativeMcpEnabledResult.Type;

export const FidePluginsMoveNativeMcpToFideInput = Schema.Struct({
  ...nativeMcpMutation,
  targetScope: Schema.Literals(["environment", "project"]),
  serverName: Schema.optionalKey(TrimmedNonEmptyString),
  removeFromProvider: Schema.Boolean,
});
export type FidePluginsMoveNativeMcpToFideInput = typeof FidePluginsMoveNativeMcpToFideInput.Type;
export const FidePluginsMoveNativeMcpToFideResult = Schema.Struct({
  savedName: Schema.String,
  removedFrom: Schema.optionalKey(Schema.String),
});
export type FidePluginsMoveNativeMcpToFideResult = typeof FidePluginsMoveNativeMcpToFideResult.Type;

export const FidePluginsSetToolOverrideInput = Schema.Struct({
  name: TrimmedNonEmptyString,
  toolName: TrimmedNonEmptyString,
  description: Schema.Union([Schema.String, Schema.Null]),
});
export type FidePluginsSetToolOverrideInput = typeof FidePluginsSetToolOverrideInput.Type;

export const FidePluginsWriteSkillFileInput = Schema.Struct({
  skillPath: TrimmedNonEmptyString,
  relativePath: Schema.optionalKey(TrimmedNonEmptyString),
  content: Schema.String,
});
export type FidePluginsWriteSkillFileInput = typeof FidePluginsWriteSkillFileInput.Type;

export const FidePluginsWriteSkillFileResult = Schema.Struct({
  path: Schema.String,
  size: Schema.Number,
});
export type FidePluginsWriteSkillFileResult = typeof FidePluginsWriteSkillFileResult.Type;

export const FidePluginsCreateSkillInput = Schema.Struct({
  scope: Schema.Literals(["personal", "project"]),
  cwd: Schema.optionalKey(TrimmedNonEmptyString),
  name: TrimmedNonEmptyString,
  description: Schema.String,
  instructions: Schema.String,
});
export type FidePluginsCreateSkillInput = typeof FidePluginsCreateSkillInput.Type;

export const FidePluginsCreateSkillResult = Schema.Struct({
  path: Schema.String,
  directory: Schema.String,
});
export type FidePluginsCreateSkillResult = typeof FidePluginsCreateSkillResult.Type;

export const FidePluginsDeleteSkillInput = Schema.Struct({ skillPath: TrimmedNonEmptyString });
export type FidePluginsDeleteSkillInput = typeof FidePluginsDeleteSkillInput.Type;

export const FidePluginBundleFile = Schema.Struct({
  /** Normalized POSIX relative path inside the plugin folder. */
  path: TrimmedNonEmptyString,
  /** Base64-encoded file bytes. */
  contentBase64: Schema.String,
  /** Preserves executable permission bit for scripts on POSIX hosts. */
  executable: Schema.optionalKey(Schema.Boolean),
});
export type FidePluginBundleFile = typeof FidePluginBundleFile.Type;

export const FidePluginsExportBundleInput = Schema.Union([
  Schema.Struct({ name: TrimmedNonEmptyString }),
  Schema.Struct({ root: TrimmedNonEmptyString }),
]);
export type FidePluginsExportBundleInput = typeof FidePluginsExportBundleInput.Type;

export const FidePluginsExportBundleResult = Schema.Struct({
  name: Schema.String,
  files: Schema.Array(FidePluginBundleFile),
  source: Schema.optionalKey(FidePluginSource),
  inputs: FidePluginInputValues,
  disabledTools: Schema.optionalKey(Schema.Array(Schema.String)),
  toolOverrides: Schema.optionalKey(FidePluginToolOverrides),
});
export type FidePluginsExportBundleResult = typeof FidePluginsExportBundleResult.Type;

export const FidePluginsPrepareBundleInput = Schema.Struct({
  files: Schema.Array(FidePluginBundleFile),
  source: Schema.optionalKey(FidePluginSource),
});
export type FidePluginsPrepareBundleInput = typeof FidePluginsPrepareBundleInput.Type;

export class FidePluginError extends Schema.TaggedError<FidePluginError>()("FidePluginError", {
  message: Schema.String,
}) {}

const viewTarget = { threadId: ThreadId, plugin: TrimmedNonEmptyString, viewId: ViewKey };
export const FidePluginWatchView = Schema.Struct(viewTarget);
export const FidePluginOpenView = Schema.Struct({
  ...viewTarget,
  knownContentHash: Schema.optionalKey(TrimmedNonEmptyString),
});
export const FidePluginViewCall = Schema.Struct({
  viewFingerprint: TrimmedNonEmptyString,
  ...viewTarget,
  projectId: ProjectId,
  owner: TrimmedNonEmptyString,
  connection: ViewKey,
  tool: TrimmedNonEmptyString,
  arguments: Schema.Record(Schema.String, Schema.Unknown),
});
export const FidePluginViewAccess = Schema.Struct({
  viewFingerprint: TrimmedNonEmptyString,
  ...viewTarget,
  projectId: ProjectId,
  action: FidePluginViewAction,
  targetThreadId: Schema.optionalKey(ThreadId),
});
export const FidePluginViewDocument = Schema.Struct({
  review: Schema.optionalKey(Schema.Array(FidePluginView)),
  viewFingerprint: TrimmedNonEmptyString,
  contentHash: Schema.optionalKey(TrimmedNonEmptyString),
  unchanged: Schema.optionalKey(Schema.Boolean),
  view: FidePluginView,
  html: Schema.String,
  projectId: ProjectId,
});
export type FidePluginViewDocument = typeof FidePluginViewDocument.Type;

export const FidePluginViewUpdate = Schema.Struct({
  contentHash: TrimmedNonEmptyString,
  viewFingerprint: TrimmedNonEmptyString,
  requiresReview: Schema.Boolean,
});
export type FidePluginViewUpdate = typeof FidePluginViewUpdate.Type;

export const FidePluginGrantEditAccess = Schema.Struct({
  threadId: ThreadId,
  plugin: TrimmedNonEmptyString,
});
export const FidePluginEditAccessResult = Schema.Struct({
  plugin: TrimmedNonEmptyString,
  root: TrimmedNonEmptyString,
  localFolder: Schema.Boolean,
});
export type FidePluginEditAccessResult = typeof FidePluginEditAccessResult.Type;

export const FIDE_PLUGINS_WS_METHODS = {
  fidePluginViewAccess: "fide.plugins.viewAccess",
  fidePluginOpenView: "fide.plugins.openView",
  fidePluginWatchView: "fide.plugins.watchView",
  fidePluginViewCall: "fide.plugins.viewCall",
  fidePluginGrantEditAccess: "fide.plugins.grantEditAccess",
  fidePluginsListConnections: "fide.plugins.listConnections",
  fidePluginsBindConnection: "fide.plugins.bindConnection",
  fidePluginsUnbindConnection: "fide.plugins.unbindConnection",
  fidePluginsCheckConnectionDrift: "fide.plugins.checkConnectionDrift",
  fidePluginsNativeMcpIcons: "fide.plugins.nativeMcpIcons",
  fidePluginsListNativeMcp: "fide.plugins.listNativeMcp",
  fidePluginsInspectNativeMcp: "fide.plugins.inspectNativeMcp",
  fidePluginsCallNativeMcpTool: "fide.plugins.callNativeMcpTool",
  fidePluginsRemoveNativeMcp: "fide.plugins.removeNativeMcp",
  fidePluginsSetNativeMcpEnabled: "fide.plugins.setNativeMcpEnabled",
  fidePluginsMoveNativeMcpToFide: "fide.plugins.moveNativeMcpToFide",
  fidePluginsSetToolOverride: "fide.plugins.setToolOverride",
  fidePluginsList: "fide.plugins.list",
  fidePluginsOverlaps: "fide.plugins.overlaps",
  fidePluginsPrepare: "fide.plugins.prepare",
  fidePluginsExportBundle: "fide.plugins.exportBundle",
  fidePluginsPrepareBundle: "fide.plugins.prepareBundle",
  fidePluginsDiscard: "fide.plugins.discard",
  fidePluginsInstall: "fide.plugins.install",
  fidePluginsUninstall: "fide.plugins.uninstall",
  fidePluginsSetProjectEnabled: "fide.plugins.setProjectEnabled",
  fidePluginsUpdateInputs: "fide.plugins.updateInputs",
  fidePluginsApproveHooks: "fide.plugins.approveHooks",
  fidePluginsRetry: "fide.plugins.retry",
  fidePluginsOAuthStart: "fide.plugins.oauth.start",
  fidePluginsOAuthComplete: "fide.plugins.oauth.complete",
  fidePluginsOAuthWait: "fide.plugins.oauth.wait",
  fidePluginsOAuthSignOut: "fide.plugins.oauth.signOut",
  fidePluginsListFiles: "fide.plugins.listFiles",
  fidePluginsSetServerEnabled: "fide.plugins.setServerEnabled",

  fidePluginsSetToolEnabled: "fide.plugins.setToolEnabled",
  fidePluginsCallTool: "fide.plugins.callTool",
  fidePluginsWriteSkillFile: "fide.plugins.writeSkillFile",
  fidePluginsCreateSkill: "fide.plugins.createSkill",
  fidePluginsDeleteSkill: "fide.plugins.deleteSkill",
  fidePluginsReadFile: "fide.plugins.readFile",
  fidePluginsInspectMcpServer: "fide.plugins.inspectMcpServer",
} as const;

const rpcError = Schema.Union([FidePluginError, EnvironmentAuthorizationError]);

export const FidePluginsRpcs = [
  Rpc.make(FIDE_PLUGINS_WS_METHODS.fidePluginsNativeMcpIcons, {
    payload: FidePluginsListNativeMcpInput,
    success: Schema.Record(Schema.String, Schema.String),
    error: rpcError,
  }),
  Rpc.make(FIDE_PLUGINS_WS_METHODS.fidePluginsListNativeMcp, {
    payload: FidePluginsListNativeMcpInput,
    success: FidePluginsListNativeMcpResult,
    error: rpcError,
  }),
  Rpc.make(FIDE_PLUGINS_WS_METHODS.fidePluginsInspectNativeMcp, {
    payload: FidePluginsInspectNativeMcpInput,
    success: FidePluginsInspectMcpServerResult,
    error: rpcError,
  }),
  Rpc.make(FIDE_PLUGINS_WS_METHODS.fidePluginsCallNativeMcpTool, {
    payload: FidePluginsCallNativeMcpToolInput,
    success: FidePluginsCallToolResult,
    error: rpcError,
  }),
  Rpc.make(FIDE_PLUGINS_WS_METHODS.fidePluginsRemoveNativeMcp, {
    payload: FidePluginsRemoveNativeMcpInput,
    success: FidePluginsRemoveNativeMcpResult,
    error: rpcError,
  }),
  Rpc.make(FIDE_PLUGINS_WS_METHODS.fidePluginsSetNativeMcpEnabled, {
    payload: FidePluginsSetNativeMcpEnabledInput,
    success: FidePluginsSetNativeMcpEnabledResult,
    error: rpcError,
  }),
  Rpc.make(FIDE_PLUGINS_WS_METHODS.fidePluginsMoveNativeMcpToFide, {
    payload: FidePluginsMoveNativeMcpToFideInput,
    success: FidePluginsMoveNativeMcpToFideResult,
    error: rpcError,
  }),
  Rpc.make(FIDE_PLUGINS_WS_METHODS.fidePluginsSetToolOverride, {
    payload: FidePluginsSetToolOverrideInput,
    success: FidePluginEntry,
    error: rpcError,
  }),
  Rpc.make(FIDE_PLUGINS_WS_METHODS.fidePluginsList, {
    payload: Schema.Struct({}),
    success: FidePluginsListResult,
    error: rpcError,
  }),
  Rpc.make(FIDE_PLUGINS_WS_METHODS.fidePluginsOverlaps, {
    payload: FidePluginsOverlapsInput,
    success: FidePluginsOverlapsResult,
    error: rpcError,
  }),
  Rpc.make(FIDE_PLUGINS_WS_METHODS.fidePluginsPrepare, {
    payload: FidePluginsPrepareInput,
    success: FidePluginsPrepareResponse,
    error: rpcError,
  }),
  Rpc.make(FIDE_PLUGINS_WS_METHODS.fidePluginsExportBundle, {
    payload: FidePluginsExportBundleInput,
    success: FidePluginsExportBundleResult,
    error: rpcError,
  }),
  Rpc.make(FIDE_PLUGINS_WS_METHODS.fidePluginsPrepareBundle, {
    payload: FidePluginsPrepareBundleInput,
    success: FidePluginsPrepareResult,
    error: rpcError,
  }),
  Rpc.make(FIDE_PLUGINS_WS_METHODS.fidePluginsDiscard, {
    payload: FidePluginsDiscardInput,
    error: rpcError,
  }),
  Rpc.make(FIDE_PLUGINS_WS_METHODS.fidePluginsInstall, {
    payload: FidePluginsInstallInput,
    success: FidePluginEntry,
    error: rpcError,
  }),
  Rpc.make(FIDE_PLUGINS_WS_METHODS.fidePluginsUninstall, {
    payload: FidePluginsUninstallInput,
    error: rpcError,
  }),
  Rpc.make(FIDE_PLUGINS_WS_METHODS.fidePluginsSetProjectEnabled, {
    payload: FidePluginsSetProjectEnabledInput,
    success: FidePluginEntry,
    error: rpcError,
  }),
  Rpc.make(FIDE_PLUGINS_WS_METHODS.fidePluginsUpdateInputs, {
    payload: FidePluginsUpdateInputsInput,
    success: FidePluginEntry,
    error: rpcError,
  }),
  Rpc.make(FIDE_PLUGINS_WS_METHODS.fidePluginsApproveHooks, {
    payload: FidePluginsApproveHooksInput,
    success: FidePluginEntry,
    error: rpcError,
  }),
  Rpc.make(FIDE_PLUGINS_WS_METHODS.fidePluginsRetry, {
    payload: FidePluginsRetryInput,
    success: FidePluginEntry,
    error: rpcError,
  }),
  Rpc.make(FIDE_PLUGINS_WS_METHODS.fidePluginsOAuthStart, {
    payload: FidePluginsOAuthStartInput,
    success: FidePluginsOAuthStartResult,
    error: rpcError,
  }),
  Rpc.make(FIDE_PLUGINS_WS_METHODS.fidePluginsOAuthComplete, {
    payload: FidePluginsOAuthCompleteInput,
    success: FidePluginEntry,
    error: rpcError,
  }),
  Rpc.make(FIDE_PLUGINS_WS_METHODS.fidePluginsOAuthWait, {
    payload: FidePluginsOAuthWaitInput,
    success: FidePluginEntry,
    error: rpcError,
  }),
  Rpc.make(FIDE_PLUGINS_WS_METHODS.fidePluginsOAuthSignOut, {
    payload: FidePluginsOAuthSignOutInput,
    success: FidePluginEntry,
    error: rpcError,
  }),
  Rpc.make(FIDE_PLUGINS_WS_METHODS.fidePluginsListFiles, {
    payload: FidePluginsListFilesInput,
    success: FidePluginsListFilesResult,
    error: rpcError,
  }),
  Rpc.make(FIDE_PLUGINS_WS_METHODS.fidePluginsSetServerEnabled, {
    payload: FidePluginsSetServerEnabledInput,
    success: FidePluginEntry,
    error: rpcError,
  }),
  Rpc.make(FIDE_PLUGINS_WS_METHODS.fidePluginsSetToolEnabled, {
    payload: FidePluginsSetToolEnabledInput,
    success: FidePluginEntry,
    error: rpcError,
  }),
  Rpc.make(FIDE_PLUGINS_WS_METHODS.fidePluginViewAccess, {
    payload: FidePluginViewAccess,
    error: rpcError,
  }),
  Rpc.make(FIDE_PLUGINS_WS_METHODS.fidePluginOpenView, {
    payload: FidePluginOpenView,
    success: FidePluginViewDocument,
    error: rpcError,
  }),
  Rpc.make(FIDE_PLUGINS_WS_METHODS.fidePluginWatchView, {
    payload: FidePluginWatchView,
    success: FidePluginViewUpdate,
    error: rpcError,
    stream: true,
  }),
  Rpc.make(FIDE_PLUGINS_WS_METHODS.fidePluginViewCall, {
    payload: FidePluginViewCall,
    success: FidePluginsCallToolResult,
    error: rpcError,
  }),
  Rpc.make(FIDE_PLUGINS_WS_METHODS.fidePluginGrantEditAccess, {
    payload: FidePluginGrantEditAccess,
    success: FidePluginEditAccessResult,
    error: rpcError,
  }),
  Rpc.make(FIDE_PLUGINS_WS_METHODS.fidePluginsListConnections, {
    payload: Schema.Struct({}),
    success: FidePluginsListConnectionsResult,
    error: rpcError,
  }),
  Rpc.make(FIDE_PLUGINS_WS_METHODS.fidePluginsBindConnection, {
    payload: FidePluginsBindConnectionInput,
    success: FidePluginConnectionBinding,
    error: rpcError,
  }),
  Rpc.make(FIDE_PLUGINS_WS_METHODS.fidePluginsUnbindConnection, {
    payload: FidePluginsUnbindConnectionInput,
    error: rpcError,
  }),
  Rpc.make(FIDE_PLUGINS_WS_METHODS.fidePluginsCheckConnectionDrift, {
    payload: FidePluginsCheckConnectionDriftInput,
    success: FideConnectionDriftStatus,
    error: rpcError,
  }),
  Rpc.make(FIDE_PLUGINS_WS_METHODS.fidePluginsCallTool, {
    payload: FidePluginsCallToolInput,
    success: FidePluginsCallToolResult,
    error: rpcError,
  }),
  Rpc.make(FIDE_PLUGINS_WS_METHODS.fidePluginsWriteSkillFile, {
    payload: FidePluginsWriteSkillFileInput,
    success: FidePluginsWriteSkillFileResult,
    error: rpcError,
  }),
  Rpc.make(FIDE_PLUGINS_WS_METHODS.fidePluginsCreateSkill, {
    payload: FidePluginsCreateSkillInput,
    success: FidePluginsCreateSkillResult,
    error: rpcError,
  }),
  Rpc.make(FIDE_PLUGINS_WS_METHODS.fidePluginsDeleteSkill, {
    payload: FidePluginsDeleteSkillInput,
    error: rpcError,
  }),
  Rpc.make(FIDE_PLUGINS_WS_METHODS.fidePluginsReadFile, {
    payload: FidePluginsReadFileInput,
    success: FidePluginsReadFileResult,
    error: rpcError,
  }),
  Rpc.make(FIDE_PLUGINS_WS_METHODS.fidePluginsInspectMcpServer, {
    payload: FidePluginsInspectMcpServerInput,
    success: FidePluginsInspectMcpServerResult,
    error: rpcError,
  }),
] as const;
