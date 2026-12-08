import {
  type AuthMcpClientAccess,
  type EnvironmentId,
  type FideEnvironmentApiKey,
  type RuntimeMode,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { HttpServerRequest } from "effect/http";

import type { McpCapability, McpInvocationScope } from "../../mcp/McpInvocationContext.ts";
import {
  ClientAccessStore,
  type ClientAccessStoreError,
  isFideEnvironmentApiKey,
} from "./ClientAccessStore.ts";

const RUNTIME_MODE_RANK: Record<RuntimeMode, number> = {
  "approval-required": 0,
  "auto-accept-edits": 1,
  auto: 2,
  "full-access": 3,
};

/**
 * Clamps `callerAccess` against a `ceiling` runtime mode.
 * Returns `null` when `callerAccess === "read-only"` (writes are not permitted).
 */
export const clampAccessToRuntimeMode = (
  callerAccess: AuthMcpClientAccess | undefined,
  ceiling: RuntimeMode,
): RuntimeMode | null => {
  if (callerAccess === undefined) return ceiling;
  if (callerAccess === "read-only") return null;
  return RUNTIME_MODE_RANK[callerAccess] < RUNTIME_MODE_RANK[ceiling] ? callerAccess : ceiling;
};

/** True when `threadMode` does not exceed `effectiveCap`. */
export const runtimeModeWithinCap = (threadMode: RuntimeMode, effectiveCap: RuntimeMode): boolean =>
  RUNTIME_MODE_RANK[threadMode] <= RUNTIME_MODE_RANK[effectiveCap];

export const extractMcpPresentedSecret = (
  request: HttpServerRequest.HttpServerRequest,
): string | null => {
  const apiKey = request.headers["x-api-key"]?.trim();
  if (apiKey) return apiKey;
  const auth = request.headers.authorization?.trim();
  if (auth && auth.toLowerCase().startsWith("bearer ")) {
    const token = auth.slice(7).trim();
    return token.length > 0 ? token : null;
  }
  return null;
};

export const mcpKeyCredentialId = (keyId: string): string => `key:${keyId}`;

export const toMcpKeyInvocationScope = (input: {
  readonly environmentId: EnvironmentId;
  readonly key: FideEnvironmentApiKey;
  readonly hostedAppUrl?: string | undefined;
  readonly issuedAt: number;
}): McpInvocationScope => ({
  environmentId: input.environmentId,
  requestNamespace: mcpKeyCredentialId(input.key.id),
  thread: undefined,
  client: {
    sessionId: mcpKeyCredentialId(input.key.id),
    label: input.key.name,
    access: input.key.accessLevel,
    ...(input.hostedAppUrl === undefined ? {} : { hostedAppUrl: input.hostedAppUrl }),
  },
  capabilities: new Set<McpCapability>(["orchestration", "worktree", "pull-requests"]),
  issuedAt: input.issuedAt,
  ...(input.key.scope.kind === "environment"
    ? {}
    : { projectScope: new Set(input.key.scope.projectIds) }),
  keyId: input.key.id,
  ownThreadsOnly: input.key.threadVisibility === "own-threads",
});

/**
 * Authenticates a Fide Environment API key (`fide_proj_...` or `fide_env_...`) on `/mcp`.
 * Returns `undefined` when the request did not present a Fide Environment API key or when it is invalid.
 */
export const authenticateMcpKeyRequest = Effect.fn("McpKeyAuth.authenticate")(function* (input: {
  readonly request: HttpServerRequest.HttpServerRequest;
  readonly environmentId: EnvironmentId;
  readonly store: ClientAccessStore["Service"];
  readonly hostedAppUrl?: string | undefined;
}): Effect.fn.Return<McpInvocationScope | undefined, ClientAccessStoreError> {
  const secret = extractMcpPresentedSecret(input.request);
  if (secret === null || !isFideEnvironmentApiKey(secret)) return undefined;
  const key = yield* input.store.authenticateAny(secret);
  if (Option.isNone(key)) return undefined;
  const issuedAt = yield* Clock.currentTimeMillis;
  return toMcpKeyInvocationScope({
    environmentId: input.environmentId,
    key: key.value,
    hostedAppUrl: input.hostedAppUrl,
    issuedAt,
  });
});

/** Resolves as soon as `keyId` is revoked or becomes inactive (e.g. all its projects deleted). */
export const awaitKeyRevocation = Effect.fn("McpKeyAuth.awaitKeyRevocation")(function* (
  store: ClientAccessStore["Service"],
  keyId: string,
): Effect.fn.Return<void> {
  const revoked = yield* Deferred.make<void>();
  const unsubscribe = store.onAccessRevoked((event) => {
    if (event.kind === "key-revoked" && event.keyId === keyId) {
      Deferred.doneUnsafe(revoked, Effect.void);
    }
  });
  const active = yield* store.isKeyActiveAny(keyId).pipe(Effect.orElseSucceed(() => false));
  if (!active) {
    unsubscribe();
    return;
  }
  yield* Deferred.await(revoked).pipe(Effect.ensuring(Effect.sync(unsubscribe)));
});
