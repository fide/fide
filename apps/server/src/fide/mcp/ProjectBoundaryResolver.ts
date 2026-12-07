import {
  type OrchestrationV2ThreadShell,
  OrchestratorMcpFailure,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { McpInvocationScope } from "../../mcp/McpInvocationContext.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import { resolveEffectiveBuiltinPolicy } from "./BuiltinToolPolicy.ts";
import { BuiltinToolPolicyStore } from "./BuiltinToolPolicyStore.ts";
import { ExternalThreadScopeStore } from "./ExternalThreadScopeStore.ts";
import { type ProjectBoundary, unrestrictedPolicy } from "./ProjectBoundaryGuard.ts";

// Kept apart from `ProjectBoundaryGuard`, which the MCP tool modules import: the projection
// store's imports lead back to them.

export class ProjectBoundaryUnresolved extends Schema.TaggedError<ProjectBoundaryUnresolved>()(
  "ProjectBoundaryUnresolved",
  {
    /** What is wrong and what to change. */
    problem: Schema.String,
  },
) {
  override get message(): string {
    return this.problem;
  }
}

export const isProjectBoundaryUnresolved = Schema.is(ProjectBoundaryUnresolved);

/**
 * Builds the per-request resolver `/mcp` runs before every request. `undefined` when neither
 * Fide store is provided, as in upstream unit tests; the server provides both.
 */
export const makeProjectBoundaryResolver = Effect.gen(function* () {
  const policies = yield* Effect.serviceOption(BuiltinToolPolicyStore);
  const external = yield* Effect.serviceOption(ExternalThreadScopeStore);
  if (Option.isNone(policies) && Option.isNone(external)) return undefined;
  if (Option.isNone(policies) || Option.isNone(external)) {
    return yield* Effect.die(
      "Provide both BuiltinToolPolicyStore and ExternalThreadScopeStore to the MCP server, or neither.",
    );
  }
  const projections = yield* Effect.serviceOption(ProjectionStore.ProjectionStoreV2);
  if (Option.isNone(projections)) {
    return yield* Effect.die(
      "The project boundary needs ProjectionStoreV2 to read each calling thread's project.",
    );
  }
  const policyStore = policies.value;
  const externalStore = external.value;
  const threads = projections.value;

  const unresolved = (problem: string) => new ProjectBoundaryUnresolved({ problem });

  // A fork, side chat, or subagent of an external thread is external too.
  const isExternalLineage = Effect.fn("ProjectBoundaryGuard.isExternalLineage")(function* (
    shell: OrchestrationV2ThreadShell,
  ) {
    const ids = new Set(
      [shell.id, shell.lineage.parentThreadId, shell.lineage.rootThreadId].filter(
        (id): id is ThreadId => id !== null,
      ),
    );
    for (const id of ids) {
      if (yield* externalStore.isExternal(id)) return true;
    }
    return false;
  });

  const inheritFrom =
    (externallyScoped: boolean) =>
    (childThreadId: ThreadId): Effect.Effect<void, OrchestratorMcpFailure> =>
      externallyScoped
        ? externalStore.markExternal(childThreadId).pipe(
            Effect.mapError(
              (error) =>
                new OrchestratorMcpFailure({
                  code: "orchestration_error",
                  message: error.problem,
                }),
            ),
          )
        : Effect.void;

  return Effect.fn("ProjectBoundaryGuard.resolve")(function* (
    scope: McpInvocationScope,
  ): Effect.fn.Return<ProjectBoundary, ProjectBoundaryUnresolved> {
    const config = yield* policyStore
      .get()
      .pipe(Effect.mapError((error) => unresolved(error.problem)));
    if (scope.thread === undefined) {
      const projectScope = scope.projectScope ?? null;
      return {
        projectScope,
        externallyScoped: false,
        // Settings → Tools governs agents in a project; an outside client without a project
        // grant, such as the CLI, is not one.
        policy:
          projectScope === null
            ? unrestrictedPolicy
            : resolveEffectiveBuiltinPolicy(config, projectScope),
        callerProjectId: null,
        inheritExternalScope: inheritFrom(false),
      };
    }
    const threadId = scope.thread.threadId;
    const shell = yield* threads
      .getThreadShell(threadId)
      .pipe(
        Effect.mapError(() =>
          unresolved(`Thread ${threadId}'s project could not be read, so its tools are refused.`),
        ),
      );
    if (shell === null || shell.deletedAt !== null) {
      return yield* unresolved(
        `Thread ${threadId} was not found, so its project, and the tools it may use, are unknown.`,
      );
    }
    if (scope.projectScope !== undefined && scope.projectScope !== shell.projectId) {
      return yield* unresolved(
        `Thread ${threadId} is no longer in the project its credential was granted for.`,
      );
    }
    const externallyScoped = yield* isExternalLineage(shell).pipe(
      Effect.mapError((error) => unresolved(error.problem)),
    );
    const policy = resolveEffectiveBuiltinPolicy(config, shell.projectId);
    return {
      projectScope:
        scope.projectScope ??
        (externallyScoped || policy.restrictToProject ? shell.projectId : null),
      externallyScoped,
      policy,
      callerProjectId: shell.projectId,
      inheritExternalScope: inheritFrom(externallyScoped),
    };
  });
});
