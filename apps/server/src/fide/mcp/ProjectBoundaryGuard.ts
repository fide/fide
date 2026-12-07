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
  /** The project the caller is limited to, or null when it may reach other projects. */
  readonly projectScope: ProjectId | null;
  /** An A2A or Client SDK thread, or a thread one of them started. */
  readonly externallyScoped: boolean;
  readonly policy: EffectiveBuiltinPolicy;
  /** The calling thread's project as stored now, never a cached copy. */
  readonly callerProjectId: ProjectId | null;
  /** Marks a thread the caller is about to start, when the caller is externally scoped. */
  readonly inheritExternalScope: (
    childThreadId: ThreadId,
  ) => Effect.Effect<void, OrchestratorMcpFailure>;
}

export class ProjectBoundaryContext extends Context.Service<
  ProjectBoundaryContext,
  ProjectBoundary
>()("t3/fide/mcp/ProjectBoundaryGuard/ProjectBoundaryContext") {}

export const unrestrictedPolicy: EffectiveBuiltinPolicy = {
  restrictToProject: false,
  disabledGroups: new Set(),
};

/** In force only where no boundary was resolved: in-process calls and unit tests without the stores. */
const unrestricted: ProjectBoundary = {
  projectScope: null,
  externallyScoped: false,
  policy: unrestrictedPolicy,
  callerProjectId: null,
  inheritExternalScope: () => Effect.void,
};

// Work that runs later without the thread, so an external thread cannot pass its limits on.
const DETACHED_WORK_TOOLS: ReadonlySet<string> = new Set([
  "schedule_task",
  "run_scheduled_task_now",
]);

/**
 * Whether the request may list or call `toolName`. A `t3_*` alias resolves to its `fide_*`
 * tool, so a hidden alias cannot reach a turned-off tool. Plugin tools are governed by their
 * plugin's per-project settings instead.
 */
export const checkBuiltinToolCall = (
  toolName: string,
  boundary: Pick<ProjectBoundary, "policy" | "projectScope" | "externallyScoped">,
): BuiltinToolAccess => {
  if (isPluginToolName(toolName)) return { allowed: true };
  if (boundary.externallyScoped && DETACHED_WORK_TOOLS.has(toUpstreamToolName(toolName))) {
    return {
      allowed: false,
      reason: `${toolName} starts work that runs later on its own, which A2A and Client SDK threads cannot do.`,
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
  boundary.projectScope !== null && targetProjectId !== boundary.projectScope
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
  return scope !== null && targetProjectIds.some((projectId) => projectId !== scope)
    ? Effect.fail(
        new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "This thread can only turn plugins on or off for its own project.",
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
  Effect.map(
    currentBoundary,
    (boundary) => boundary.projectScope !== null && projectId !== boundary.projectScope,
  );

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

/** Fails for a thread outside the boundary exactly as for a missing one. */
export const requireThreadInScope = (projectId: ProjectId) =>
  Effect.flatMap(currentBoundary, (boundary) =>
    boundary.projectScope !== null && projectId !== boundary.projectScope
      ? Effect.fail(threadNotFound())
      : Effect.void,
  );

/**
 * The project a list or search covers: the boundary's when the caller is limited (refusing any
 * other it named), otherwise `projectId` as given (`null`/`undefined` for every project).
 */
export const narrowProjectFilter = <P extends ProjectId | null | undefined>(projectId: P) =>
  Effect.flatMap(
    currentBoundary,
    (boundary): Effect.Effect<P | ProjectId, OrchestratorMcpFailure> =>
      boundary.projectScope === null
        ? Effect.succeed(projectId)
        : projectId !== null && projectId !== undefined && projectId !== boundary.projectScope
          ? Effect.fail(projectNotFound())
          : Effect.succeed(boundary.projectScope),
  );

/** Marks a thread the caller is starting as external when the caller is; before it runs. */
export const inheritExternalScope = (childThreadId: ThreadId) =>
  Effect.flatMap(currentBoundary, (boundary) => boundary.inheritExternalScope(childThreadId));
