import { type EnvironmentId, type ProjectId } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { HttpServerRequest } from "effect/http";

import { type EnvironmentAuth, isServerAuthCredentialError } from "../../auth/EnvironmentAuth.ts";
import type * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import type { ProjectStoreV2 } from "../../orchestration-v2/ProjectStore.ts";
// oxlint-disable-next-line no-restricted-imports -- Server-side Fide ClientAccessStore, not a forge UI client entry.
import type { ClientAccessStore } from "../client/ClientAccessStore.ts";
// oxlint-disable-next-line no-restricted-imports -- Server-side Fide McpKeyAuth, not a forge UI client entry.
import { authenticateMcpKeyRequest } from "../client/McpKeyAuth.ts";
import type { OAuthAudienceStore } from "./OAuthAudienceStore.ts";

/**
 * The Fide stores `/mcp` authentication reads. They come as one set: with only some of them, a
 * scoped or A2A-bound token would be read as covering the whole environment.
 */
export interface FideMcpAuthStores {
  readonly clientAccessStore: ClientAccessStore["Service"];
  readonly audienceStore: OAuthAudienceStore["Service"];
  readonly projectStore: ProjectStoreV2["Service"];
}

/** `undefined` when none of the stores is provided, as in upstream tests; dies on a partial set. */
export const fideMcpAuthStores = (stores: {
  readonly clientAccessStore: Option.Option<ClientAccessStore["Service"]>;
  readonly audienceStore: Option.Option<OAuthAudienceStore["Service"]>;
  readonly projectStore: Option.Option<ProjectStoreV2["Service"]>;
}): Effect.Effect<FideMcpAuthStores | undefined> => {
  const { clientAccessStore, audienceStore, projectStore } = stores;
  if (Option.isNone(clientAccessStore) && Option.isNone(audienceStore)) {
    return Effect.undefined;
  }
  if (
    Option.isNone(clientAccessStore) ||
    Option.isNone(audienceStore) ||
    Option.isNone(projectStore)
  ) {
    return Effect.die(
      "Provide ClientAccessStore, OAuthAudienceStore, and ProjectStoreV2 to the MCP client authenticator, or neither Fide store.",
    );
  }
  return Effect.succeed({
    clientAccessStore: clientAccessStore.value,
    audienceStore: audienceStore.value,
    projectStore: projectStore.value,
  });
};

/** The granted projects that still exist; `undefined` when none do, so the caller is refused. */
const liveGrantedProjects = (
  projectStore: ProjectStoreV2["Service"],
  projectIds: Iterable<ProjectId>,
) =>
  projectStore.listShells().pipe(
    Effect.tapError((cause) =>
      Effect.logError("Failed to list active projects for MCP scope check.", { cause }),
    ),
    Effect.map((projects): ReadonlySet<ProjectId> | undefined => {
      const active = new Set(projects.map((project) => project.id));
      const live = new Set([...projectIds].filter((id) => active.has(id)));
      return live.size === 0 ? undefined : live;
    }),
    Effect.orElseSucceed(() => undefined),
  );

/**
 * Fide authentication hook for `/mcp`: handles Environment API keys (`fide_proj_` / `fide_env_`)
 * and OAuth Bearer tokens bound via `OAuthAudienceStore`, failing closed on store errors.
 */
export const authenticateFideMcpRequest = Effect.fn("FideMcpOAuthAuth.authenticate")(
  function* (input: {
    readonly request: HttpServerRequest.HttpServerRequest;
    readonly environmentId: EnvironmentId;
    readonly environmentAuth: EnvironmentAuth["Service"];
    readonly fide: FideMcpAuthStores | undefined;
    readonly hostedAppUrl: string | undefined;
  }): Effect.fn.Return<McpInvocationContext.McpInvocationScope | undefined> {
    const fide = input.fide;
    if (fide !== undefined) {
      const keyResult = yield* authenticateMcpKeyRequest({
        request: input.request,
        environmentId: input.environmentId,
        store: fide.clientAccessStore,
        hostedAppUrl: input.hostedAppUrl,
      }).pipe(
        Effect.tapError((cause) =>
          Effect.logError("Failed to authenticate Environment API key on /mcp; denying request.", {
            cause,
          }),
        ),
        Effect.option,
      );
      if (Option.isNone(keyResult)) return undefined;
      if (keyResult.value !== undefined) {
        const scope = keyResult.value;
        if (scope.projectScope === undefined) return scope;
        const projectScope = yield* liveGrantedProjects(fide.projectStore, scope.projectScope);
        return projectScope === undefined ? undefined : { ...scope, projectScope };
      }
    }

    return yield* input.environmentAuth.authenticateMcpClient(input.request).pipe(
      Effect.flatMap((client) =>
        Effect.gen(function* () {
          let projectScope: ReadonlySet<ProjectId> | undefined;
          if (fide !== undefined) {
            const grantResult = yield* fide.audienceStore.get(client.sessionId).pipe(
              Effect.tapError((cause) =>
                Effect.logError("Failed to read OAuth audience store; denying MCP request.", {
                  cause,
                  sessionId: client.sessionId,
                }),
              ),
              Effect.option,
            );
            // Fail closed on sidecar read/decode error: never widen a scoped or A2A token.
            if (Option.isNone(grantResult)) return undefined;
            const grant = grantResult.value;
            // Sign-in records every session it marks; a marked session without a record has lost
            // its scope, which must not read as the whole environment.
            if (Option.isNone(grant) && client.scopeBound === true) {
              yield* Effect.logWarning(
                "OAuth session has no audience record; denying MCP request. Sign in again.",
                { sessionId: client.sessionId },
              );
              return undefined;
            }
            if (Option.isSome(grant)) {
              if (grant.value.audience.kind !== "mcp") return undefined;
              if (grant.value.projectIds !== null) {
                projectScope = yield* liveGrantedProjects(
                  fide.projectStore,
                  grant.value.projectIds,
                );
                if (projectScope === undefined) return undefined;
              }
            }
          }
          const issuedAt = yield* Clock.currentTimeMillis;
          return {
            environmentId: input.environmentId,
            requestNamespace: `client:${client.sessionId}`,
            thread: undefined,
            client: {
              sessionId: client.sessionId,
              label: client.label,
              access: client.access,
              linked: client.peerLink,
              linkExpiresAt: client.linkExpiresAt,
              ...(client.peerLink ? {} : { hostedAppUrl: input.hostedAppUrl }),
            },
            capabilities: new Set<McpInvocationContext.McpCapability>([
              "orchestration",
              "worktree",
              "pull-requests",
            ]),
            issuedAt,
            ...(projectScope === undefined ? {} : { projectScope }),
          } satisfies McpInvocationContext.McpInvocationScope;
        }),
      ),
      Effect.catch((error) =>
        (isServerAuthCredentialError(error)
          ? Effect.void
          : Effect.logWarning("MCP client authentication failed.", { cause: error })
        ).pipe(Effect.as(undefined)),
      ),
    );
  },
);
