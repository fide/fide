import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { AuthSessionId, ProjectId, ProviderInstanceId, RunId, ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import { SessionStore, type SessionCredentialChange } from "../../auth/SessionStore.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProviderInstanceRegistry from "../../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../../serverSettings.ts";
import type { ProviderAuthStatus } from "../providerEligibility.ts";
import { createWarmSessionCredentials, FideProviderCredentials } from "../providerTurnGuard.ts";
import { ClientAccessStore } from "./ClientAccessStore.ts";
import { ExternalTurnRegistry, PersonalOAuthConcurrencyError } from "./ExternalTurnRegistry.ts";

const projectId = ProjectId.make("proj-1");
const threadId = ThreadId.make("thread-1");
const runId = RunId.make("run-1");
const sessionId = AuthSessionId.make("sess-1");
const claude = ProviderInstanceId.make("claudeAgent");

type RevokeListener = Parameters<ClientAccessStore["Service"]["onAccessRevoked"]>[0];

/** Builds the registry on an unlinked (`Personal`) environment whose Claude login is `auth`. */
const buildRegistry = (input: {
  readonly auth: ProviderAuthStatus;
  readonly changes?: Queue.Queue<SessionCredentialChange>;
  readonly onRevokeListener?: (listener: RevokeListener) => void;
  readonly onInterrupt?: (runId: RunId) => void;
  readonly waitForThread?: ThreadManagement.ThreadManagementService["Service"]["waitForThread"];
}) =>
  Layer.build(
    ExternalTurnRegistry.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          NodeServices.layer,
          Layer.mock(ClientAccessStore)({
            onAccessRevoked: (listener) => {
              input.onRevokeListener?.(listener);
              return () => {};
            },
          }),
          Layer.mock(ThreadManagement.ThreadManagementService)({
            interruptThread: (interrupt) =>
              Effect.sync(() => {
                if (interrupt.runId !== undefined) input.onInterrupt?.(interrupt.runId);
                return { interrupted: true } as never;
              }),
            ...(input.waitForThread === undefined ? {} : { waitForThread: input.waitForThread }),
          }),
          Layer.mock(SessionStore)({
            cookieName: "t3_session",
            legacyCookieName: undefined,
            streamChanges:
              input.changes === undefined ? Stream.never : Stream.fromQueue(input.changes),
          }),
          Layer.mock(ServerSecretStore.ServerSecretStore)({
            get: () => Effect.succeedNone,
          }),
          Layer.mock(ServerSettings.ServerSettingsService)({
            getSettings: Effect.succeed({ providerInstances: {} } as never),
          }),
          Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
            getInstance: () => Effect.succeed({ driverKind: "claudeAgent" } as never),
          }),
          Layer.succeed(FideProviderCredentials, {
            inspector: {
              inspect: async () => ({ status: input.auth, fingerprint: "test" }),
            } as never,
            sessions: createWarmSessionCredentials(),
          }),
        ),
      ),
    ),
  ).pipe(Effect.map((ctx) => Context.get(ctx, ExternalTurnRegistry)));

const personalLogin: ProviderAuthStatus = { provider: "claudeAgent", method: "oauth", plan: "max" };
const apiKey: ProviderAuthStatus = { provider: "claudeAgent", method: "apiKey" };

it.effect("interrupts tracked OAuth runs immediately when SessionStore emits clientRemoved", () =>
  Effect.gen(function* () {
    const interrupted = yield* Deferred.make<RunId>();
    const changes = yield* Queue.unbounded<SessionCredentialChange>();
    const registry = yield* buildRegistry({
      auth: apiKey,
      changes,
      onInterrupt: (id) => Deferred.doneUnsafe(interrupted, Effect.succeed(id)),
    });

    yield* registry.trackRun({ credentialId: `session:${sessionId}`, projectId, threadId, runId });
    yield* Queue.offer(changes, { type: "clientRemoved", sessionId });
    assert.strictEqual(yield* Deferred.await(interrupted), runId);
  }).pipe(Effect.scoped),
);

it.effect("interrupts tracked key runs on ClientAccessStore key-revoked event", () =>
  Effect.gen(function* () {
    const interrupted = yield* Deferred.make<RunId>();
    let revoke: RevokeListener | undefined;
    const registry = yield* buildRegistry({
      auth: apiKey,
      onRevokeListener: (listener) => {
        revoke = listener;
      },
      onInterrupt: (id) => Deferred.doneUnsafe(interrupted, Effect.succeed(id)),
    });

    yield* registry.trackRun({ credentialId: "key:k1", projectId, threadId, runId });
    revoke?.({ kind: "key-revoked", keyId: "k1" } as never);
    assert.strictEqual(yield* Deferred.await(interrupted), runId);
  }).pipe(Effect.scoped),
);

it.effect("allows one personal-OAuth external turn at a time until the slot is released", () =>
  Effect.gen(function* () {
    const registry = yield* buildRegistry({ auth: personalLogin });

    const release = yield* registry.acquirePersonalOAuthSlot({ instanceId: claude, leaseId: "a" });
    const second = yield* registry
      .acquirePersonalOAuthSlot({ instanceId: claude, leaseId: "b" })
      .pipe(Effect.asVoid, Effect.flip);
    assert.instanceOf(second, PersonalOAuthConcurrencyError);

    yield* release;
    const again = yield* registry.acquirePersonalOAuthSlot({ instanceId: claude, leaseId: "b" });
    assert.strictEqual(registry.activePersonalOAuthCount(), 1);
    yield* again;
  }).pipe(Effect.scoped),
);

it.effect("runs commercial-credential external turns without the personal-OAuth cap", () =>
  Effect.gen(function* () {
    const registry = yield* buildRegistry({ auth: apiKey });

    const releaseA = yield* registry.acquirePersonalOAuthSlot({ instanceId: claude, leaseId: "a" });
    const releaseB = yield* registry.acquirePersonalOAuthSlot({ instanceId: claude, leaseId: "b" });
    assert.strictEqual(registry.activePersonalOAuthCount(), 0);
    yield* releaseA;
    yield* releaseB;
  }).pipe(Effect.scoped),
);

it.effect("treats an uninspectable credential as personal OAuth", () =>
  Effect.gen(function* () {
    const registry = yield* buildRegistry({
      auth: { provider: "claudeAgent", method: "unknown" },
    });

    const release = yield* registry.acquirePersonalOAuthSlot({ instanceId: claude, leaseId: "a" });
    const second = yield* registry
      .acquirePersonalOAuthSlot({ instanceId: claude, leaseId: "b" })
      .pipe(Effect.asVoid, Effect.flip);
    assert.instanceOf(second, PersonalOAuthConcurrencyError);
    yield* release;
  }).pipe(Effect.scoped),
);

it.effect("holds a tracked run's slot across timed-out waits until the run ends", () =>
  Effect.gen(function* () {
    const ended = yield* Deferred.make<void>();
    const released = yield* Deferred.make<void>();
    let waits = 0;
    const registry = yield* buildRegistry({
      auth: personalLogin,
      // The first wait times out; the second lasts until the run ends.
      waitForThread: () =>
        Effect.suspend(() => {
          waits += 1;
          return waits === 1
            ? Effect.succeed({ threadId, run: null, timedOut: true } as never)
            : Deferred.await(ended).pipe(
                Effect.as({ threadId, run: null, timedOut: false } as never),
              );
        }),
    });

    const release = yield* registry.acquirePersonalOAuthSlot({ instanceId: claude, leaseId: "a" });
    yield* registry.trackRunUntilEnded(
      { credentialId: "key:k1", projectId, threadId, runId },
      release.pipe(Effect.andThen(Deferred.succeed(released, undefined))),
    );

    // After the first wait times out, the slot is still held.
    yield* Effect.yieldNow;
    yield* Effect.yieldNow;
    assert.strictEqual(registry.activePersonalOAuthCount(), 1);
    assert.isFalse(yield* Deferred.isDone(released));

    yield* Deferred.succeed(ended, undefined);
    yield* Deferred.await(released);
    assert.strictEqual(registry.activePersonalOAuthCount(), 0);
    assert.isAtLeast(waits, 2);
  }).pipe(Effect.scoped),
);
