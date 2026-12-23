import * as Schema from "effect/Schema";

const text = Schema.String;
const optional = Schema.optionalKey(text);
const json = Schema.Record(text, Schema.Unknown);
export const sourceFile = Schema.Struct({
  path: text,
  size: Schema.Number,
  content: optional,
  binary: Schema.optionalKey(Schema.Boolean),
});
export const versionSource = Schema.Struct({
  id: text,
  createdAt: text,
  sourceCommit: Schema.NullOr(text),
  files: Schema.NonEmptyArray(sourceFile),
});
export const skillDocument = Schema.Struct({
  name: text,
  version: text,
  file: text,
  files: Schema.Array(text),
  content: text,
});
export const toolDefinition = Schema.Struct({
  name: text,
  inputSchema: json,
  outputSchema: Schema.optionalKey(json),
});
export const sourceEntry = Schema.Union([
  Schema.Struct({ path: text, object: text, size: Schema.Number }),
  Schema.Struct({
    path: text,
    content: text,
    encoding: Schema.optionalKey(Schema.Literal("base64")),
  }),
]);
export type SourceEntry = typeof sourceEntry.Type;
export const revision = Schema.Struct({ revision: Schema.Struct({ commit: text }) });
export const workflowRun = Schema.Struct({
  id: text,
  workflow: text,
  status: text,
  createdAt: text,
  output: Schema.optionalKey(Schema.Json),
  error: optional,
  failure: Schema.optionalKey(Schema.Json),
});
const timing = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("cron"),
    calendar: Schema.Struct({ expression: text, timezone: text }),
  }),
  Schema.Struct({ kind: Schema.Literal("interval"), milliseconds: Schema.Number }),
]);
export const schedule = Schema.Struct({
  id: text,
  name: text,
  enabled: Schema.Boolean,
  actor: Schema.NullOr(text),
  approvalMode: Schema.Literals(["automatic", "browser"]),
  activeRun: Schema.NullOr(text),
  nextAt: Schema.NullOr(text),
  timing,
  reconnectAccount: optional,
  accountRequired: optional,
});
export const hook = Schema.Struct({ id: text, name: text, status: text, createdAt: text });
export const sections = {
  workspace: Schema.Struct({
    ...revision.fields,
    canEdit: Schema.Boolean,
    files: Schema.NonEmptyArray(sourceEntry),
  }),
  runs: Schema.Struct({
    next: Schema.NullOr(text),
    runs: Schema.Array(
      Schema.Struct({
        run: text,
        name: text,
        status: text,
        startedAt: text,
      }),
    ),
  }),
  "records/calls": Schema.Struct({
    next: Schema.NullOr(text),
    calls: Schema.Array(
      Schema.Struct({
        id: text,
        name: Schema.NullOr(text),
        kind: text,
        caller: Schema.NullOr(text),
        startedAt: text,
        trace: Schema.NullOr(text),
        durationMs: Schema.Number,
        outcome: text,
      }),
    ),
  }),
  "webhook-sources": Schema.Array(
    Schema.Struct({
      id: text,
      account: text,
      label: text,
      status: text,
      config: Schema.Record(text, Schema.Json),
    }),
  ),

  skills: Schema.Struct({
    version: text,
    skills: Schema.Array(Schema.Struct({ name: text, description: text })),
  }),
  versions: Schema.Array(Schema.Struct({ id: text, createdAt: text, fileCount: Schema.Number })),
  workflows: Schema.Array(
    Schema.Struct({
      name: text,
      description: optional,
      inputSchema: json,
      outputSchema: Schema.optionalKey(json),
    }),
  ),
  "workflow-runs": Schema.Struct({
    items: Schema.Array(workflowRun),
    next: optional,
  }),
  "schedules/definitions": Schema.Array(
    Schema.Struct({
      name: text,
      tool: text,
      timing,
      scope: Schema.optionalKey(Schema.Literal("app")),
      settings: Schema.NullOr(schedule),
    }),
  ),
  schedules: Schema.Array(schedule),
  "webhook-definitions": Schema.Array(
    Schema.Struct({ name: text, account: text, configSchema: json }),
  ),
  webhooks: Schema.Array(hook),
};
