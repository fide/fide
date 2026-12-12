import * as Rpc from "effect/rpc/Rpc";
import { EnvironmentAuthorizationError } from "./auth.ts";
import * as Schema from "effect/Schema";

import { NonNegativeInt, ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ThreadGroup } from "./orchestrationV2.ts";

const skippedCounts = {
  active: NonNegativeInt,
  alreadyImported: NonNegativeInt,
  ambiguous: NonNegativeInt,
  unavailable: NonNegativeInt,
};

const FideT3ImportProject = Schema.Struct({
  sourceProjectId: ProjectId,
  revision: TrimmedNonEmptyString,
  title: TrimmedNonEmptyString,
  workspaceRoot: TrimmedNonEmptyString,
  groups: Schema.Array(ThreadGroup),
  eligible: NonNegativeInt,
  worktrees: NonNegativeInt,
  missingPaths: Schema.Array(TrimmedNonEmptyString),
  providerIds: Schema.Array(TrimmedNonEmptyString),
  ...skippedCounts,
});

// A missing T3 home and an existing database with no projects have different UI states.
export const FideT3ImportScanResult = Schema.NullOr(
  Schema.Struct({ projects: Schema.Array(FideT3ImportProject) }),
);
export type FideT3ImportScanResult = typeof FideT3ImportScanResult.Type;

export const FideT3ImportSourceInput = Schema.Struct({
  t3Home: Schema.optionalKey(TrimmedNonEmptyString),
});
export type FideT3ImportSourceInput = typeof FideT3ImportSourceInput.Type;

// Even "Import all" selects explicit IDs so a later scan cannot add another project.
export const FideT3ImportRunInput = Schema.Struct({
  t3Home: Schema.optionalKey(TrimmedNonEmptyString),
  projects: Schema.NonEmptyArray(
    Schema.Struct({ sourceProjectId: ProjectId, revision: TrimmedNonEmptyString }),
  ).check(Schema.isUnique()),
  enableThreadGroups: Schema.optionalKey(Schema.Literal(true)),
});
export type FideT3ImportRunInput = typeof FideT3ImportRunInput.Type;

export const FideT3ImportRunResult = Schema.Struct({
  projects: Schema.Array(
    Schema.Struct({
      sourceProjectId: ProjectId,
      imported: NonNegativeInt,
      settled: NonNegativeInt,
      unreadable: NonNegativeInt,
      ...skippedCounts,
    }),
  ),
});
export type FideT3ImportRunResult = typeof FideT3ImportRunResult.Type;

export class FideT3ImportError extends Schema.TaggedError<FideT3ImportError>()(
  "FideT3ImportError",
  {
    message: Schema.String,
  },
) {}

export const FIDE_T3_IMPORT_WS_METHODS = {
  fideT3ImportAvailable: "fide.t3Import.available",
  fideT3ImportScan: "fide.t3Import.scan",
  fideT3ImportRun: "fide.t3Import.run",
} as const;

const error = Schema.Union([FideT3ImportError, EnvironmentAuthorizationError]);
export const FideT3ImportRpcs = [
  Rpc.make(FIDE_T3_IMPORT_WS_METHODS.fideT3ImportAvailable, {
    payload: FideT3ImportSourceInput,
    success: Schema.Boolean,
    error,
  }),
  Rpc.make(FIDE_T3_IMPORT_WS_METHODS.fideT3ImportScan, {
    payload: FideT3ImportSourceInput,
    success: FideT3ImportScanResult,
    error,
  }),
  Rpc.make(FIDE_T3_IMPORT_WS_METHODS.fideT3ImportRun, {
    payload: FideT3ImportRunInput,
    success: FideT3ImportRunResult,
    error,
  }),
] as const;
