import {
  type OrchestrationV2ThreadShell,
  type ProjectId,
  OrchestratorMcpFailure,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { McpInvocationScope } from "../../mcp/McpInvocationContext.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import {
  resolveEffectiveBuiltinPolicy,
  resolveEffectiveBuiltinPolicyForProjects,
} from "./BuiltinToolPolicy.ts";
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

  // A fork, side chat, or subagent of an external thread inherits external status, owner, and scope.
  const resolveExternalLineage = Effect.fn("ProjectBoundaryGuard.resolveExternalLineage")(
    function* (shell: OrchestrationV2ThreadShell) {
      const ids = new Set(
        [shell.id, shell.lineage.parentThreadId, shell.lineage.rootThreadId].filter(
          (id): id is ThreadId => id !== null,
        ),
      );
      let externallyScoped = false;
      let ownerCredentialId: string | undefined;
      let scopedProjects: ReadonlyArray<ProjectId> | undefined;
      let refusesDetachedWork = false;
      for (const id of ids) {
        if (!refusesDetachedWork && (yield* externalStore.refusesDetachedWork(id))) {
          refusesDetachedWork = true;
        }
        if (!externallyScoped && (yield* externalStore.isExternal(id))) {
          externallyScoped = true;
        }
        if (ownerCredentialId === undefined) {
          const owner = yield* externalStore.getOwner(id);
          if (Option.isSome(owner)) ownerCredentialId = owner.value;
        }
        if (scopedProjects === undefined) {
          const projects = yield* externalStore.getScopedProjects(id);
          if (Option.isSome(projects)) scopedProjects = projects.value;
        }
      }
      return { externallyScoped, ownerCredentialId, scopedProjects, refusesDetachedWork };
    },
  );

  const inheritFrom =
    (input: {
      readonly externallyScoped: boolean;
      readonly ownerCredentialId?: string | undefined;
      readonly projectScope: ReadonlySet<ProjectId> | null;
      readonly refusesDetachedWork: boolean;
    }) =>
    (childThreadId: ThreadId): Effect.Effect<void, OrchestratorMcpFailure> =>
      Effect.gen(function* () {
        if (input.externallyScoped) {
          yield* externalStore.markExternal(childThreadId, input.ownerCredentialId);
        }
        if (input.projectScope !== null) {
          yield* externalStore.markScopedProjects(childThreadId, [...input.projectScope]);
        }
        // Kept apart from external status, which follows `own-threads` visibility.
        if (input.refusesDetachedWork) {
          yield* externalStore.markDetachedWorkRefused(childThreadId);
        }
      }).pipe(
        Effect.mapError(
          (error) =>
            new OrchestratorMcpFailure({
              code: "orchestration_error",
              message: error.problem,
            }),
        ),
      );

  return Effect.fn("ProjectBoundaryGuard.resolve")(function* (
    scope: McpInvocationScope,
  ): Effect.fn.Return<ProjectBoundary, ProjectBoundaryUnresolved> {
    const config = yield* policyStore
      .get()
      .pipe(Effect.mapError((error) => unresolved(error.problem)));
    if (scope.thread === undefined) {
      const projectScope = scope.projectScope ?? null;
      const ownThreadsOnly = scope.ownThreadsOnly === true;
      const credentialId =
        scope.keyId !== undefined
          ? `key:${scope.keyId}`
          : scope.client !== undefined
            ? `session:${scope.client.sessionId}`
            : undefined;
      // A whole-environment OAuth session acts as the owner, as on upstream T3 Code.
      const refusesDetachedWork = scope.keyId !== undefined || projectScope !== null;
      return {
        projectScope,
        externallyScoped: ownThreadsOnly,
        refusesDetachedWork,
        // Settings → Tools governs agents in a project; an outside client without a project
        // grant, such as the CLI, is not one.
        policy:
          projectScope === null
            ? unrestrictedPolicy
            : resolveEffectiveBuiltinPolicyForProjects(config, projectScope),
        ...(projectScope === null
          ? {}
          : {
              policyForProject: (projectId: ProjectId) =>
                resolveEffectiveBuiltinPolicy(config, projectId),
            }),
        callerProjectId: null,
        credentialId,
        inheritExternalScope: inheritFrom({
          externallyScoped: ownThreadsOnly,
          ownerCredentialId: credentialId,
          projectScope,
          refusesDetachedWork,
        }),
        ownThreadsOnly,
        isThreadVisible: ownThreadsOnly
          ? (threadId) =>
              credentialId === undefined
                ? Effect.succeed(false)
                : externalStore
                    .isOwnedBy(threadId, credentialId)
                    .pipe(Effect.orElseSucceed(() => false))
          : undefined,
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
    if (scope.projectScope !== undefined && !scope.projectScope.has(shell.projectId)) {
      return yield* unresolved(
        `Thread ${threadId} is no longer in the projects its credential was granted for.`,
      );
    }
    const lineage = yield* resolveExternalLineage(shell).pipe(
      Effect.mapError((error) => unresolved(error.problem)),
    );
    const policy = resolveEffectiveBuiltinPolicy(config, shell.projectId);
    const threadProjectSet = new Set([shell.projectId]);
    const inheritedScope =
      lineage.scopedProjects !== undefined ? new Set(lineage.scopedProjects) : undefined;
    const effectiveScope: ReadonlySet<ProjectId> | null =
      lineage.externallyScoped || policy.restrictToProject
        ? threadProjectSet
        : inheritedScope !== undefined
          ? scope.projectScope !== undefined
            ? new Set([...inheritedScope].filter((id) => scope.projectScope!.has(id)))
            : inheritedScope
          : (scope.projectScope ?? null);
    if (effectiveScope !== null && !effectiveScope.has(shell.projectId)) {
      return yield* unresolved(
        `Thread ${threadId} is outside the projects its launching credential was granted for.`,
      );
    }
    return {
      projectScope: effectiveScope,
      externallyScoped: lineage.externallyScoped,
      refusesDetachedWork: lineage.externallyScoped || lineage.refusesDetachedWork,
      policy,
      policyForProject: (projectId) => resolveEffectiveBuiltinPolicy(config, projectId),
      callerProjectId: shell.projectId,
      credentialId: lineage.ownerCredentialId,
      inheritExternalScope: inheritFrom({
        externallyScoped: lineage.externallyScoped,
        ownerCredentialId: lineage.ownerCredentialId,
        projectScope: effectiveScope,
        refusesDetachedWork: lineage.externallyScoped || lineage.refusesDetachedWork,
      }),
    };
  });
});
