import {
  OrchestratorMcpFailure,
  type ProjectId,
  type ProviderInstanceId,
  type RunId,
  type RuntimeMode,
  type ThreadId,
} from "@t3tools/contracts";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";

import type { McpInvocationScope } from "../../mcp/McpInvocationContext.ts";
import { ClientAccessStore } from "./ClientAccessStore.ts";
import { ExternalTurnRegistry } from "./ExternalTurnRegistry.ts";
import { mcpKeyCredentialId, runtimeModeWithinCap } from "./McpKeyAuth.ts";

const externalCredentialId = (scope: McpInvocationScope): string | undefined => {
  if (scope.thread !== undefined || scope.client === undefined) return undefined;
  return scope.keyId !== undefined
    ? mcpKeyCredentialId(scope.keyId)
    : `session:${scope.client.sessionId}`;
};

/**
 * Enforces the destination project's Client Access `runtimeMode` ceiling, while Client Access is
 * on, for the credentials outside access hands out: Environment API keys and project-limited OAuth
 * grants. Other `/mcp` clients, such as a whole-environment session or a linked environment, act
 * as the owner and keep only their own level and managed policy.
 */
export const checkMcpProjectRuntimeCeiling = Effect.fn(
  "McpExternalRunGuard.checkProjectRuntimeCeiling",
)(function* (input: {
  readonly scope: McpInvocationScope;
  readonly projectId: ProjectId;
  readonly targetRuntimeMode: RuntimeMode;
}) {
  if (input.scope.thread !== undefined || input.scope.client === undefined) return;
  if (input.scope.keyId === undefined && input.scope.projectScope === undefined) return;
  const accessStore = yield* Effect.serviceOption(ClientAccessStore);
  if (Option.isNone(accessStore)) return;
  const entry = yield* accessStore.value.get(input.projectId).pipe(
    Effect.mapError(
      (cause) =>
        new OrchestratorMcpFailure({
          code: "orchestration_error",
          message: cause.problem,
        }),
    ),
  );
  if (Option.isNone(entry) || !entry.value.enabled) return;
  if (!runtimeModeWithinCap(input.targetRuntimeMode, entry.value.runtimeMode)) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: `Project ${input.projectId} caps external access at ${entry.value.runtimeMode}, which is below ${input.targetRuntimeMode}.`,
    });
  }
});

/**
 * Enforces the shared personal-OAuth 1-active-turn cap for key-authenticated `/mcp` runs and
 * registers external `/mcp` runs in `ExternalTurnRegistry` so revoking the key or OAuth session
 * interrupts them.
 */
export const withMcpExternalTurnTracking = Effect.fn(
  "McpExternalRunGuard.withExternalTurnTracking",
)(function* <
  A extends { readonly threadId: ThreadId; readonly runId?: RunId | undefined },
  E,
  R,
>(input: {
  readonly scope: McpInvocationScope;
  readonly projectId: ProjectId;
  readonly instanceId: ProviderInstanceId;
  readonly dispatch: Effect.Effect<A, E, R>;
}) {
  const credentialId = externalCredentialId(input.scope);
  if (credentialId === undefined) {
    return yield* input.dispatch;
  }
  // Absent only on a server without Fide's stores: McpHttpServer refuses to start a Fide server
  // without it.
  const registryOpt = yield* Effect.serviceOption(ExternalTurnRegistry);
  if (Option.isNone(registryOpt)) {
    return yield* input.dispatch;
  }
  const registry = registryOpt.value;
  const leaseId = yield* randomUuidV4;
  const releaseSlot =
    input.scope.keyId !== undefined
      ? yield* registry
          .acquirePersonalOAuthSlot({
            instanceId: input.instanceId,
            leaseId,
          })
          .pipe(
            Effect.mapError(
              (err) =>
                new OrchestratorMcpFailure({
                  code: "capability_denied",
                  message: err.message,
                }),
            ),
          )
      : Effect.void;

  const result = yield* input.dispatch.pipe(
    Effect.onExit((exit) => (Exit.isFailure(exit) ? releaseSlot : Effect.void)),
  );

  if (result.runId === undefined) {
    yield* releaseSlot;
    return result;
  }

  yield* registry.trackRunUntilEnded(
    {
      credentialId,
      projectId: input.projectId,
      threadId: result.threadId,
      runId: result.runId,
    },
    releaseSlot,
  );
  return result;
});
