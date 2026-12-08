import {
  type EnvironmentId,
  OrchestratorMcpFailure,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import { toUpstreamToolName } from "@t3tools/shared/fide/agentNames";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
// oxlint-disable-next-line t3code/no-raw-mcp-registration -- A visibility gate only narrows the tools McpHttpServer registered.
import { McpSchema, McpServer } from "effect/ai";

import { isPluginToolName } from "../plugins/pluginToolNames.ts";
import {
  type BuiltinToolAccess,
  type EffectiveBuiltinPolicy,
  evaluateBuiltinToolAccess,
} from "./BuiltinToolPolicy.ts";

/** What one `/mcp` request may reach, resolved fresh for that request. */
export interface ProjectBoundary {
  /** The projects the caller is limited to, or null when it may reach any project. Empty set fails closed. */
  readonly projectScope: ReadonlySet<ProjectId> | null;
  /** An A2A or Client SDK thread, or a thread one of them started. */
  readonly externallyScoped: boolean;
  /** Whether the caller's limits would be lost on work that runs later on its own. */
  readonly refusesDetachedWork: boolean;
  readonly policy: EffectiveBuiltinPolicy;
  /** The calling thread's project as stored now, never a cached copy. */
  readonly callerProjectId: ProjectId | null;
  /** Marks a thread the caller is about to start, when the caller is externally scoped. */
  readonly inheritExternalScope: (
    childThreadId: ThreadId,
  ) => Effect.Effect<void, OrchestratorMcpFailure>;
  /** True for Environment API keys with `threadVisibility: "own-threads"`. */
  readonly ownThreadsOnly?: boolean | undefined;
  /** Checks whether `threadId` is visible to this caller (always true unless `ownThreadsOnly`). */
  readonly isThreadVisible?: ((threadId: ThreadId) => Effect.Effect<boolean>) | undefined;
  /** Resolves the destination project's built-in tool policy (for multi-project per-call checks). */
  readonly policyForProject?: ((projectId: ProjectId) => EffectiveBuiltinPolicy) | undefined;
  /** Owning credential ID (`key:<id>` or `session:<id>`) for external callers, if any. */
  readonly credentialId?: string | undefined;
}

/** True when `projectScope` allows `projectId` (`null` = whole environment; empty set = none). */
export const isProjectAllowed = (
  projectScope: ReadonlySet<ProjectId> | null,
  projectId: ProjectId,
): boolean => projectScope === null || projectScope.has(projectId);

export class ProjectBoundaryContext extends Context.Service<
  ProjectBoundaryContext,
  ProjectBoundary
>()("t3/fide/mcp/ProjectBoundaryGuard/ProjectBoundaryContext") {}

export const unrestrictedPolicy: EffectiveBuiltinPolicy = {
  enabled: true,
  restrictToProject: false,
  disabledGroups: new Set(),
  disabledTools: new Set(),
};

/** In force only where no boundary was resolved: in-process calls and unit tests without the stores. */
const unrestricted: ProjectBoundary = {
  projectScope: null,
  externallyScoped: false,
  refusesDetachedWork: false,
  policy: unrestrictedPolicy,
  callerProjectId: null,
  inheritExternalScope: () => Effect.void,
};

// Scheduled work runs later on its own, which cannot carry a credential's project ceiling, run
// tracking, or revocation. A caller that cannot create it owns none to list or delete.
const SCHEDULED_WORK_TOOLS: ReadonlySet<string> = new Set([
  "schedule_task",
  "run_scheduled_task_now",
  "list_scheduled_tasks",
  "delete_scheduled_task",
]);
const DETACHED_WORK_CALLERS =
  "A2A and Client SDK threads, Environment API keys, and project-limited OAuth clients";

/** Refuses a caller whose limits would not carry over to work that runs later on its own. */
export const refuseDetachedWork = (what: string): Effect.Effect<void, OrchestratorMcpFailure> =>
  Effect.flatMap(currentBoundary, (boundary) =>
    boundary.refusesDetachedWork
      ? Effect.fail(
          new OrchestratorMcpFailure({
            code: "capability_denied",
            message: `${DETACHED_WORK_CALLERS} cannot ${what}: that work runs later on its own.`,
          }),
        )
      : Effect.void,
  );

/**
 * Whether the request may list or call `toolName`. A `t3_*` alias resolves to its `fide_*`
 * tool, so a hidden alias cannot reach a turned-off tool. Plugin tools are governed by their
 * plugin's per-project settings instead.
 */
export const checkBuiltinToolCall = (
  toolName: string,
  boundary: Pick<
    ProjectBoundary,
    "policy" | "projectScope" | "externallyScoped" | "refusesDetachedWork"
  >,
): BuiltinToolAccess => {
  if (isPluginToolName(toolName)) return { allowed: true };
  if (boundary.refusesDetachedWork && SCHEDULED_WORK_TOOLS.has(toUpstreamToolName(toolName))) {
    return {
      allowed: false,
      reason: `${toolName} manages work that runs later on its own, which ${DETACHED_WORK_CALLERS} cannot do.`,
    };
  }
  return evaluateBuiltinToolAccess({
    toolName,
    policy: boundary.policy,
    projectScope: boundary.projectScope,
    externallyScoped: boundary.externallyScoped,
  });
};

/**
 * Gates every tool on `/mcp`, on `tools/list` and on `tools/call`, including calls `tool_call`
 * makes in-process and raw plugin tools. A refused call says why.
 */
export const layerToolVisibility = McpServer.visibility(
  // Untraced: it runs once per tool on every list request.
  Effect.fnUntraced(function* ({ method, target }: McpServer.MiddlewareOptions) {
    if (method !== "tools/list" && method !== "tools/call") return true;
    const boundary = yield* Effect.serviceOption(ProjectBoundaryContext);
    if (Option.isNone(boundary)) return true;
    const access = checkBuiltinToolCall(target, boundary.value);
    if (access.allowed) return true;
    if (method === "tools/list") return false;
    return yield* new McpSchema.Forbidden({ message: access.reason });
  }),
  { global: true },
);

/** For `McpToolExposure`'s synchronous `isEnabled`, which `tool_search` filters by. */
export const isToolAllowedForCurrentRequest = (toolName: string): boolean => {
  const fiber = Fiber.getCurrent();
  const boundary = fiber && Context.getOrUndefined(fiber.context, ProjectBoundaryContext);
  return boundary === undefined || checkBuiltinToolCall(toolName, boundary).allowed;
};

export const currentBoundary: Effect.Effect<ProjectBoundary> = Effect.serviceOption(
  ProjectBoundaryContext,
).pipe(Effect.map(Option.getOrElse(() => unrestricted)));

// Uniform answers, so a project-limited caller learns nothing about other projects.
const threadNotFound = () =>
  new OrchestratorMcpFailure({ code: "thread_not_found", message: "The thread was not found." });
const projectNotFound = () =>
  new OrchestratorMcpFailure({ code: "invalid_request", message: "The project was not found." });

export const assertProjectInScope = (
  targetProjectId: ProjectId,
  boundary: Pick<ProjectBoundary, "projectScope">,
): Effect.Effect<void, OrchestratorMcpFailure> =>
  !isProjectAllowed(boundary.projectScope, targetProjectId)
    ? Effect.fail(projectNotFound())
    : Effect.void;

export const assertNoEnvironmentForwarding = (
  environmentId: EnvironmentId | undefined,
  boundary: Pick<ProjectBoundary, "projectScope">,
): Effect.Effect<void, OrchestratorMcpFailure> =>
  boundary.projectScope !== null && environmentId !== undefined
    ? Effect.fail(
        new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Threads limited to their project cannot reach linked environments.",
        }),
      )
    : Effect.void;

export const assertPluginTargetAllowed = (
  targetProjectIds: ReadonlyArray<ProjectId>,
  boundary: Pick<ProjectBoundary, "projectScope" | "externallyScoped">,
): Effect.Effect<void, OrchestratorMcpFailure> => {
  if (boundary.externallyScoped) {
    return Effect.fail(
      new OrchestratorMcpFailure({
        code: "capability_denied",
        message: "A2A and Client SDK threads cannot change which plugins a project uses.",
      }),
    );
  }
  const scope = boundary.projectScope;
  return scope !== null && targetProjectIds.some((projectId) => !scope.has(projectId))
    ? Effect.fail(
        new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "This caller can only turn plugins on or off for projects in its scope.",
        }),
      )
    : Effect.void;
};

/** `assertProjectInScope` against the current request's boundary. */
export const requireProjectInScope = (projectId: ProjectId) =>
  Effect.flatMap(currentBoundary, (boundary) => assertProjectInScope(projectId, boundary));

/** `assertNoEnvironmentForwarding` against the current request's boundary. */
export const requireNoEnvironmentForwarding = (environmentId: EnvironmentId | undefined) =>
  Effect.flatMap(currentBoundary, (boundary) =>
    assertNoEnvironmentForwarding(environmentId, boundary),
  );

/** `assertPluginTargetAllowed` against the current request's boundary. */
export const requirePluginTargetsAllowed = (projectIds: ReadonlyArray<ProjectId>) =>
  Effect.flatMap(currentBoundary, (boundary) => assertPluginTargetAllowed(projectIds, boundary));

/** Scratch threads live in their own project, outside any project boundary. */
export const refuseScratchLaunch = Effect.flatMap(currentBoundary, (boundary) =>
  boundary.projectScope === null
    ? Effect.void
    : Effect.fail(
        new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Threads limited to their project cannot start scratch threads.",
        }),
      ),
);

/** Whether `projectId` lies outside the current request's boundary. */
export const isOutsideScope = (projectId: ProjectId) =>
  Effect.map(currentBoundary, (boundary) => !isProjectAllowed(boundary.projectScope, projectId));

/**
 * A missing thread: `notFound` explains it to an unlimited caller, while a project-limited one
 * gets the same answer for a missing thread and one in another project.
 */
export const threadMissing = <A, E, R>(
  notFound: Effect.Effect<A, E, R>,
): Effect.Effect<A, E | OrchestratorMcpFailure, R> =>
  Effect.flatMap(currentBoundary, (boundary): Effect.Effect<A, E | OrchestratorMcpFailure, R> =>
    boundary.projectScope === null ? notFound : Effect.fail(threadNotFound()),
  );

/** Fails for a thread outside the boundary (or hidden by `own-threads`) as for a missing one. */
export const requireThreadInScope = (projectId: ProjectId, threadId?: ThreadId) =>
  Effect.flatMap(currentBoundary, (boundary) =>
    !isProjectAllowed(boundary.projectScope, projectId)
      ? Effect.fail(threadNotFound())
      : threadId !== undefined &&
          boundary.ownThreadsOnly === true &&
          boundary.isThreadVisible !== undefined
        ? Effect.flatMap(boundary.isThreadVisible(threadId), (visible) =>
            visible ? Effect.void : Effect.fail(threadNotFound()),
          )
        : Effect.void,
  );

/** True when `threadId` in `projectId` is visible to the current request's boundary. */
export const isThreadInBoundary = (projectId: ProjectId, threadId: ThreadId) =>
  Effect.flatMap(currentBoundary, (boundary) =>
    !isProjectAllowed(boundary.projectScope, projectId)
      ? Effect.succeed(false)
      : boundary.ownThreadsOnly === true && boundary.isThreadVisible !== undefined
        ? boundary.isThreadVisible(threadId)
        : Effect.succeed(true),
  );

/** Whether a scheduled task's project, and the thread it is bound to if any, are in the boundary. */
export const isTaskInBoundary = (projectId: ProjectId, threadId: ThreadId | null) =>
  threadId === null
    ? Effect.map(isOutsideScope(projectId), (outside) => !outside)
    : isThreadInBoundary(projectId, threadId);

/**
 * Narrows a list/search `projectId` to the active `projectScope`: rejects out-of-scope IDs,
 * substitutes the sole allowed project when omitted and `size === 1`, or leaves unset for filtering.
 */
export const narrowProjectFilter = <P extends ProjectId | null | undefined>(projectId: P) =>
  Effect.flatMap(
    currentBoundary,
    (boundary): Effect.Effect<P | ProjectId, OrchestratorMcpFailure> => {
      const scope = boundary.projectScope;
      if (scope === null) return Effect.succeed(projectId);
      if (projectId !== null && projectId !== undefined) {
        return scope.has(projectId) ? Effect.succeed(projectId) : Effect.fail(projectNotFound());
      }
      if (scope.size === 1) {
        const [only] = scope;
        return Effect.succeed(only!);
      }
      return Effect.succeed(projectId);
    },
  );

/** Enforces the destination project's built-in tool policy on execution (for multi-project scopes). */
export const assertToolAllowedForProject = (toolName: string, targetProjectId: ProjectId) =>
  Effect.flatMap(currentBoundary, (boundary) => {
    if (boundary.policyForProject === undefined) return Effect.void;
    const access = checkBuiltinToolCall(toolName, {
      ...boundary,
      policy: boundary.policyForProject(targetProjectId),
    });
    return access.allowed
      ? Effect.void
      : Effect.fail(
          new OrchestratorMcpFailure({ code: "capability_denied", message: access.reason }),
        );
  });

/** Marks a thread the caller is starting as external when the caller is; before it runs. */
export const inheritExternalScope = (childThreadId: ThreadId) =>
  Effect.flatMap(currentBoundary, (boundary) => boundary.inheritExternalScope(childThreadId));
