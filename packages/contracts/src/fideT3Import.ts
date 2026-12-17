import * as Rpc from "effect/rpc/Rpc";
import { EnvironmentAuthorizationError } from "./auth.ts";
import * as Schema from "effect/Schema";

import {
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { FIDE_T3_THREAD_ORIGIN_METHOD, FideT3ThreadOriginInput } from "./fideT3ThreadOrigin.ts";
import { ThreadGroup } from "./orchestrationV2.ts";

const skippedCounts = {
  active: NonNegativeInt,
  alreadyImported: NonNegativeInt,
  ambiguous: NonNegativeInt,
  unavailable: NonNegativeInt,
};

export const FideT3ImportContentOptions = Schema.Struct({
  attachments: Schema.Boolean,
  plans: Schema.Boolean,
  toolHistory: Schema.Boolean,
  fileChanges: Schema.Boolean,
});
export type FideT3ImportContentOptions = typeof FideT3ImportContentOptions.Type;

export const DEFAULT_FIDE_T3_IMPORT_CONTENT_OPTIONS: FideT3ImportContentOptions = {
  attachments: true,
  plans: true,
  toolHistory: true,
  fileChanges: true,
};

const FideT3ImportProviderEntry = Schema.Struct({
  id: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  driver: TrimmedNonEmptyString,
});
export type FideT3ImportProviderEntry = typeof FideT3ImportProviderEntry.Type;

const FideT3ImportMcpServerEntry = Schema.Struct({
  id: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
});
export type FideT3ImportMcpServerEntry = typeof FideT3ImportMcpServerEntry.Type;

export const FideT3ImportSkippedSetting = Schema.Struct({
  id: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  kind: Schema.Literals(["provider", "mcp"]),
  reason: TrimmedNonEmptyString,
});
export type FideT3ImportSkippedSetting = typeof FideT3ImportSkippedSetting.Type;

export const FideT3ImportSettingsPreview = Schema.Struct({
  revision: TrimmedNonEmptyString,
  providers: Schema.Array(FideT3ImportProviderEntry),
  servers: Schema.Array(FideT3ImportMcpServerEntry),
  skipped: Schema.Array(FideT3ImportSkippedSetting),
});
export type FideT3ImportSettingsPreview = typeof FideT3ImportSettingsPreview.Type;

export const FideT3ImportThreadStatus = Schema.Literals([
  "new",
  "updated",
  "restorable",
  "continued",
  "deleted",
]);
export type FideT3ImportThreadStatus = typeof FideT3ImportThreadStatus.Type;

export const FideT3ImportThreadItem = Schema.Struct({
  sourceThreadId: ThreadId,
  title: TrimmedNonEmptyString,
  createdAt: Schema.NullOr(TrimmedNonEmptyString),
  updatedAt: Schema.NullOr(TrimmedNonEmptyString),
  groupName: Schema.NullOr(TrimmedNonEmptyString),
  status: FideT3ImportThreadStatus,
});
export type FideT3ImportThreadItem = typeof FideT3ImportThreadItem.Type;

const FideT3ImportProject = Schema.Struct({
  sourceProjectId: ProjectId,
  revision: TrimmedNonEmptyString,
  title: TrimmedNonEmptyString,
  workspaceRoot: TrimmedNonEmptyString,
  groups: Schema.Array(ThreadGroup),
  eligible: NonNegativeInt,
  updated: NonNegativeInt,
  restorable: NonNegativeInt,
  continued: NonNegativeInt,
  deleted: NonNegativeInt,
  worktrees: NonNegativeInt,
  missingFolder: Schema.optionalKey(
    Schema.Struct({
      threads: Schema.NonEmptyArray(FideT3ImportThreadItem),
      previousProjectId: Schema.NullOr(ProjectId),
    }),
  ),
  missingPaths: Schema.Array(TrimmedNonEmptyString),
  ...skippedCounts,
});

// A missing T3 home and an existing database with no projects have different UI states.
export const FideT3ImportScanResult = Schema.NullOr(
  Schema.Struct({
    projects: Schema.Array(FideT3ImportProject),
    threadIndex: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          sourceProjectId: ProjectId,
          sourceThreadId: ThreadId,
          title: TrimmedNonEmptyString,
          groupName: Schema.NullOr(TrimmedNonEmptyString),
          status: FideT3ImportThreadStatus,
        }),
      ),
    ),
    settings: Schema.NullOr(FideT3ImportSettingsPreview),
    settingsError: Schema.NullOr(TrimmedNonEmptyString),
  }),
);
export type FideT3ImportScanResult = typeof FideT3ImportScanResult.Type;

const reviewOptions = {
  includeDeleted: Schema.optionalKey(Schema.Boolean),
  copyContinued: Schema.optionalKey(Schema.Boolean),
  content: Schema.optionalKey(FideT3ImportContentOptions),
};

export const FideT3ImportSourceInput = Schema.Struct({
  ...reviewOptions,
  t3Home: Schema.optionalKey(TrimmedNonEmptyString),
});
export type FideT3ImportSourceInput = typeof FideT3ImportSourceInput.Type;

export const FideT3ImportScanInput = Schema.Struct({
  ...FideT3ImportSourceInput.fields,
  includeThreadIndex: Schema.optionalKey(Schema.Literal(true)),
});
export type FideT3ImportScanInput = typeof FideT3ImportScanInput.Type;

export const FideT3ImportListThreadsInput = Schema.Struct({
  ...reviewOptions,
  t3Home: Schema.optionalKey(TrimmedNonEmptyString),
  sourceProjectId: ProjectId,
  upToDateOnly: Schema.optionalKey(Schema.Literal(true)),
  query: Schema.optionalKey(Schema.String),
  date: Schema.optionalKey(
    Schema.Struct({
      field: Schema.Literals(["createdAt", "updatedAt"]),
      from: Schema.optionalKey(Schema.Int),
      before: Schema.optionalKey(Schema.Int),
    }),
  ),
  offset: Schema.optionalKey(NonNegativeInt),
  limit: Schema.optionalKey(PositiveInt),
});
export type FideT3ImportListThreadsInput = typeof FideT3ImportListThreadsInput.Type;

export function matchesT3ThreadText(
  thread: Pick<FideT3ImportThreadItem, "sourceThreadId" | "title" | "groupName">,
  text?: string,
) {
  const query = text?.trim().toLowerCase();
  return (
    !query ||
    thread.title.toLowerCase().includes(query) ||
    thread.sourceThreadId.toLowerCase().includes(query) ||
    Boolean(thread.groupName?.toLowerCase().includes(query))
  );
}

export function matchesT3Thread(
  thread: FideT3ImportThreadItem,
  filter: Pick<FideT3ImportListThreadsInput, "query" | "date">,
) {
  if (!matchesT3ThreadText(thread, filter.query)) return false;
  const date = filter.date;
  if (!date) return true;
  const stamp = thread[date.field];
  if (!stamp) return false;
  const time = Date.parse(stamp);
  return (
    Number.isFinite(time) &&
    (date.from === undefined || time >= date.from) &&
    (date.before === undefined || time < date.before)
  );
}

export const FideT3ImportListThreadsResult = Schema.Struct({
  // Filtered first pages include just the identities needed to select beyond the loaded rows.
  remainingMatches: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        sourceThreadId: ThreadId,
        status: FideT3ImportThreadStatus,
      }),
    ),
  ),
  threads: Schema.Array(FideT3ImportThreadItem),
  upToDate: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        sourceThreadId: ThreadId,
        title: TrimmedNonEmptyString,
      }),
    ),
  ),
  total: NonNegativeInt,
  hasMore: Schema.Boolean,
});
export type FideT3ImportListThreadsResult = typeof FideT3ImportListThreadsResult.Type;

export const FideT3ImportSettingsSelection = Schema.Struct({
  revision: TrimmedNonEmptyString,
  providerIds: Schema.Array(TrimmedNonEmptyString).check(Schema.isUnique()),
  serverIds: Schema.Array(TrimmedNonEmptyString).check(Schema.isUnique()),
}).check(
  Schema.makeFilter(
    (selection) => selection.providerIds.length > 0 || selection.serverIds.length > 0,
  ),
);
export type FideT3ImportSettingsSelection = typeof FideT3ImportSettingsSelection.Type;

export const FideT3ImportProjectSelection = Schema.Struct({
  sourceProjectId: ProjectId,
  revision: TrimmedNonEmptyString,
  recovery: Schema.optionalKey(
    Schema.Struct({
      projectId: ProjectId,
      threadIds: Schema.NonEmptyArray(ThreadId).check(Schema.isUnique()),
    }),
  ),
  includeThreadIds: Schema.optionalKey(Schema.NonEmptyArray(ThreadId).check(Schema.isUnique())),
  excludeThreadIds: Schema.optionalKey(Schema.NonEmptyArray(ThreadId).check(Schema.isUnique())),
}).check(
  Schema.makeFilter((selection) => !(selection.includeThreadIds && selection.excludeThreadIds)),
);
export type FideT3ImportProjectSelection = typeof FideT3ImportProjectSelection.Type;

export const FideT3ImportCountInput = Schema.Struct({
  threadCount: PositiveInt,
  ...FideT3ImportSourceInput.fields,
  projects: Schema.NonEmptyArray(FideT3ImportProjectSelection).check(
    Schema.makeFilter(
      (projects) => new Set(projects.map((p) => p.sourceProjectId)).size === projects.length,
    ),
  ),
});
export type FideT3ImportCountInput = typeof FideT3ImportCountInput.Type;
export const FideT3ImportCounts = Schema.Struct({
  partial: Schema.Boolean,
  messages: NonNegativeInt,
  attachments: NonNegativeInt,
  plans: NonNegativeInt,
  toolHistory: NonNegativeInt,
  fileChanges: NonNegativeInt,
});
export type FideT3ImportCounts = typeof FideT3ImportCounts.Type;

// Even "Import all" selects explicit IDs so a later scan cannot add another project.
export const FideT3ImportRunInput = Schema.Struct({
  t3Home: Schema.optionalKey(TrimmedNonEmptyString),
  settings: Schema.optionalKey(FideT3ImportSettingsSelection),
  projects: Schema.Array(FideT3ImportProjectSelection).check(
    Schema.makeFilter(
      (projects) => new Set(projects.map((p) => p.sourceProjectId)).size === projects.length,
    ),
  ),
  ...reviewOptions,
  continuing: Schema.optionalKey(Schema.Literal(true)),
}).check(
  Schema.makeFilter(
    (input) =>
      (input.projects.length > 0 || input.settings !== undefined) &&
      (!input.continuing ||
        (input.projects.length > 0 &&
          input.projects.every((project) => project.includeThreadIds !== undefined))),
  ),
);
export type FideT3ImportRunInput = typeof FideT3ImportRunInput.Type;

export const FideT3ImportMissingAttachment = Schema.Struct({
  threadTitle: TrimmedNonEmptyString,
  fileName: TrimmedNonEmptyString,
});
export type FideT3ImportMissingAttachment = typeof FideT3ImportMissingAttachment.Type;

export const FideT3ImportRemainingProject = Schema.Struct({
  sourceProjectId: ProjectId,
  threadIds: Schema.NonEmptyArray(ThreadId),
});
export type FideT3ImportRemainingProject = typeof FideT3ImportRemainingProject.Type;

export const FideT3ImportRunResult = Schema.Struct({
  importedProviders: NonNegativeInt,
  importedServers: NonNegativeInt,
  projects: Schema.Array(
    Schema.Struct({
      sourceProjectId: ProjectId,
      imported: NonNegativeInt,
      settled: NonNegativeInt,
      upToDate: NonNegativeInt,
      unreadable: NonNegativeInt,
      ...skippedCounts,
    }),
  ),
  remainingThreads: Schema.Array(FideT3ImportRemainingProject),
  missingAttachments: Schema.Array(FideT3ImportMissingAttachment),
  skippedSettings: Schema.Array(FideT3ImportSkippedSetting),
});
export type FideT3ImportRunResult = typeof FideT3ImportRunResult.Type;

export const FideT3ImportProgress = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("selected"),
    queue: Schema.Array(FideT3ImportRemainingProject),
  }),
  Schema.Struct({
    type: Schema.Literals(["progress", "complete"]),
    processed: NonNegativeInt,
    result: FideT3ImportRunResult,
  }),
]);
export type FideT3ImportProgress = typeof FideT3ImportProgress.Type;

export class FideT3ImportError extends Schema.TaggedError<FideT3ImportError>()(
  "FideT3ImportError",
  {
    message: Schema.String,
  },
) {}

export const FIDE_T3_IMPORT_WS_METHODS = {
  fideT3ImportAvailable: "fide.t3Import.available",
  fideT3ImportScan: "fide.t3Import.scan",
  fideT3ImportCounts: "fide.t3Import.counts",
  fideT3ImportListThreads: "fide.t3Import.listThreads",
  fideT3ImportRun: "fide.t3Import.runWithProgress",
  fideT3ImportThreadOrigin: FIDE_T3_THREAD_ORIGIN_METHOD,
} as const;

const error = Schema.Union([FideT3ImportError, EnvironmentAuthorizationError]);
export const FideT3ImportRpcs = [
  Rpc.make(FIDE_T3_IMPORT_WS_METHODS.fideT3ImportAvailable, {
    payload: FideT3ImportSourceInput,
    success: Schema.Boolean,
    error,
  }),
  Rpc.make(FIDE_T3_IMPORT_WS_METHODS.fideT3ImportScan, {
    payload: FideT3ImportScanInput,
    success: FideT3ImportScanResult,
    error,
  }),
  Rpc.make(FIDE_T3_IMPORT_WS_METHODS.fideT3ImportCounts, {
    payload: FideT3ImportCountInput,
    success: FideT3ImportCounts,
    error,
  }),
  Rpc.make(FIDE_T3_IMPORT_WS_METHODS.fideT3ImportListThreads, {
    payload: FideT3ImportListThreadsInput,
    success: FideT3ImportListThreadsResult,
    error,
  }),
  Rpc.make(FIDE_T3_IMPORT_WS_METHODS.fideT3ImportRun, {
    payload: FideT3ImportRunInput,
    success: FideT3ImportProgress,
    stream: true,
    error,
  }),
  Rpc.make(FIDE_T3_IMPORT_WS_METHODS.fideT3ImportThreadOrigin, {
    payload: FideT3ThreadOriginInput,
    success: Schema.Boolean,
    error,
  }),
] as const;
