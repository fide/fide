import type { ProjectId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type * as McpOAuth from "../../auth/McpOAuth.ts";
import { ProjectStoreV2 } from "../../orchestration-v2/ProjectStore.ts";

type ProjectShell = { readonly id: ProjectId; readonly title: string };

/**
 * Fide's fields on the agent approval page: the project an A2A grant is locked to, and the
 * projects a person can limit an MCP client to. Peer links always cover the whole environment.
 */
export const approvalFields = Effect.fn("FideMcpOAuth.approvalFields")(function* (
  resolved: McpOAuth.AuthorizationRequest,
) {
  const projectStore = yield* Effect.serviceOption(ProjectStoreV2);
  const projects: ReadonlyArray<ProjectShell> = Option.isSome(projectStore)
    ? yield* projectStore.value
        .listShells()
        .pipe(Effect.orElseSucceed((): ReadonlyArray<ProjectShell> => []))
    : [];
  const a2aProjectId = resolved.audience.kind === "a2a" ? resolved.audience.projectId : undefined;
  const lockedProject =
    a2aProjectId !== undefined
      ? {
          id: a2aProjectId,
          title: projects.find((p) => p.id === a2aProjectId)?.title ?? a2aProjectId,
        }
      : undefined;
  const availableProjects =
    resolved.audience.kind === "mcp" && !resolved.client.peerLink && projects.length > 0
      ? projects.map((p) => ({ id: p.id, title: p.title }))
      : undefined;
  return {
    ...(resolved.audience.kind === "a2a" ? { protocol: "a2a" as const } : {}),
    ...(lockedProject === undefined ? {} : { lockedProject }),
    ...(availableProjects === undefined ? {} : { availableProjects }),
  };
});
