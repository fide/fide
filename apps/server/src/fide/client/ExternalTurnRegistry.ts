import {
  CommandId,
  type ProjectId,
  type ProviderInstanceId,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import { SessionStore } from "../../auth/SessionStore.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProviderInstanceRegistry from "../../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { readCallerContext } from "../linkIdentity.ts";
import { evaluateProviderEligibility } from "../providerEligibility.ts";
import {
  FideProviderCredentials,
  REMOTE_MCP_CALLER,
  resolveProviderAuthTarget,
} from "../providerTurnGuard.ts";
import { ClientAccessStore } from "./ClientAccessStore.ts";

export const PERSONAL_OAUTH_CONCURRENCY_MESSAGE =
  "Personal OAuth subscriptions allow 1 active external turn at a time on Only me environments. Wait for the current turn to finish, or configure a commercial API key, Bedrock, or Vertex credential for concurrent runs.";

export class PersonalOAuthConcurrencyError extends Schema.TaggedError<PersonalOAuthConcurrencyError>()(
  "PersonalOAuthConcurrencyError",
  {
    message: Schema.String,
  },
) {}

/** How long one wait for a tracked run lasts before it waits again. */
const RUN_WAIT_SLICE_MS = 60 * 60 * 1000;

interface TrackedExternalRun {
  readonly credentialId: string;
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
  readonly runId: RunId;
}

/**
 * Tracks active runs started by external credentials (keys and OAuth grants) so:
 * 1. Revoking a key/grant or disabling a project immediately interrupts active runs it started.
 * 2. Key-authenticated external turns on `Only me` environments running on personal OAuth share
 *    a 1-active-turn concurrency cap (commercial credentials run uncapped automatically).
 */
export class ExternalTurnRegistry extends Context.Service<
  ExternalTurnRegistry,
  {
    readonly trackRun: (run: TrackedExternalRun) => Effect.Effect<void>;
    /**
     * Tracks `run` until it ends, then runs `release`. For `/mcp` runs, which have no turn-limit
     * watchdog of their own.
     */
    readonly trackRunUntilEnded: (
      run: TrackedExternalRun,
      release: Effect.Effect<void>,
    ) => Effect.Effect<void>;
    readonly releaseRun: (runId: RunId) => Effect.Effect<void>;
    readonly interruptForCredential: (credentialId: string) => Effect.Effect<void>;
    readonly interruptForProject: (projectId: ProjectId) => Effect.Effect<void>;
    /**
     * Acquires the single personal-OAuth external turn slot when the environment is `Only me`
     * and `instanceId` resolves to personal OAuth. Returns a release effect (no-op for commercial
     * credentials) and fails with `PersonalOAuthConcurrencyError` if a slot is already held.
     */
    readonly acquirePersonalOAuthSlot: (input: {
      readonly instanceId: ProviderInstanceId;
      readonly leaseId: string;
    }) => Effect.Effect<Effect.Effect<void>, PersonalOAuthConcurrencyError>;
    /** Test-only / diagnostic count of active personal-OAuth slots. */
    readonly activePersonalOAuthCount: () => number;
  }
>()("t3/fide/client/ExternalTurnRegistry") {
  static readonly layer = Layer.effect(
    ExternalTurnRegistry,
    Effect.gen(function* () {
      const accessStore = yield* ClientAccessStore;
      const threadManagement = yield* ThreadManagement.ThreadManagementService;
      const secrets = yield* ServerSecretStore.ServerSecretStore;
      const serverSettings = yield* ServerSettings.ServerSettingsService;
      const providerInstances = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
      const credentials = yield* FideProviderCredentials;
      const sessionStore = yield* SessionStore;
      const pathContext = yield* Effect.context<Path.Path>();

      const layerScope = yield* Effect.scope;
      const activeRuns = new Map<RunId, TrackedExternalRun>();
      const personalOAuthLeases = new Set<string>();

      const interruptRun = (run: TrackedExternalRun) =>
        randomUuidV4.pipe(
          Effect.flatMap((id) =>
            threadManagement.interruptThread({
              projectId: run.projectId,
              threadId: run.threadId,
              runId: run.runId,
              commandId: CommandId.make(id),
            }),
          ),
          Effect.ignore,
        );

      const interruptMatching = Effect.fn("ExternalTurnRegistry.interruptMatching")(function* (
        predicate: (run: TrackedExternalRun) => boolean,
      ) {
        const targets = [...activeRuns.values()].filter(predicate);
        for (const target of targets) {
          activeRuns.delete(target.runId);
          yield* interruptRun(target);
        }
      });

      /**
       * Whether a turn on `instanceId` takes the single personal-OAuth slot. Shared environments
       * already refuse personal OAuth to outside callers (`FideRemoteMcpTurnGate`), so this applies
       * on `Only me` and local environments. Every lookup that fails counts as personal OAuth.
       */
      const needsPersonalOAuthSlot = Effect.fn("ExternalTurnRegistry.needsPersonalOAuthSlot")(
        function* (instanceId: ProviderInstanceId): Effect.fn.Return<boolean> {
          const callerContext = yield* readCallerContext(secrets, REMOTE_MCP_CALLER).pipe(
            Effect.option,
          );
          if (
            Option.isSome(callerContext) &&
            callerContext.value.accessScope === "workspace_members"
          ) {
            return false;
          }
          const instance = yield* providerInstances
            .getInstance(instanceId)
            .pipe(Effect.orElseSucceed(() => undefined));
          if (instance === undefined) return true;
          const settings = yield* serverSettings.getSettings.pipe(
            Effect.orElseSucceed(() => undefined),
          );
          if (settings === undefined) return true;
          const entry = Object.hasOwn(settings.providerInstances, instanceId)
            ? settings.providerInstances[instanceId]
            : undefined;
          const target = yield* resolveProviderAuthTarget({
            instanceId,
            driver: instance.driverKind,
            instanceEnvironment: entry?.environment,
            config: entry?.config,
          }).pipe(
            Effect.provide(pathContext),
            Effect.orElseSucceed(() => undefined),
          );
          if (target === undefined) return true;
          const snapshot = yield* Effect.tryPromise({
            try: () => credentials.inspector.inspect(target.input),
            catch: () => "uninspectable credential",
          }).pipe(Effect.orElseSucceed(() => undefined));
          if (snapshot === undefined) return true;
          // The test a shared environment applies to an outside caller: only a commercial
          // credential (API key, Bedrock, Vertex) passes it.
          return !evaluateProviderEligibility({
            accessScope: "workspace_members",
            ownerUserId: null,
            callerUserId: null,
            isLoopback: false,
            provider: target.provider,
            authStatus: snapshot.status,
          }).allowed;
        },
      );

      const runFork = Effect.runForkWith(yield* Effect.context<never>());
      const unsubscribe = accessStore.onAccessRevoked((event) => {
        if (event.kind === "key-revoked") {
          const credentialId = `key:${event.keyId}`;
          runFork(interruptMatching((run) => run.credentialId === credentialId));
        } else if (event.kind === "project-disabled") {
          runFork(interruptMatching((run) => run.projectId === event.projectId));
        }
      });
      yield* Effect.addFinalizer(() => Effect.sync(unsubscribe));

      // Revoking an OAuth session immediately interrupts active runs it started across A2A and /mcp.
      yield* sessionStore.streamChanges.pipe(
        Stream.runForEach((change) =>
          change.type === "clientRemoved"
            ? interruptMatching((run) => run.credentialId === `session:${change.sessionId}`)
            : Effect.void,
        ),
        Effect.forkScoped,
      );

      return ExternalTurnRegistry.of({
        trackRun: Effect.fn("ExternalTurnRegistry.trackRun")(function* (run) {
          yield* Effect.sync(() => activeRuns.set(run.runId, run));
        }),
        trackRunUntilEnded: Effect.fn("ExternalTurnRegistry.trackRunUntilEnded")(
          function* (run, release) {
            activeRuns.set(run.runId, run);
            // `/mcp` runs have no turn-limit watchdog, so tracking and the slot last until the run
            // ends, however long that takes; a wait that times out waits again.
            yield* threadManagement
              .waitForThread({
                projectId: run.projectId,
                threadId: run.threadId,
                runId: run.runId,
                timeoutMs: RUN_WAIT_SLICE_MS,
              })
              .pipe(
                Effect.repeat({ until: (waited) => !waited.timedOut }),
                Effect.ignore,
                Effect.ensuring(
                  Effect.sync(() => activeRuns.delete(run.runId)).pipe(Effect.andThen(release)),
                ),
                Effect.forkIn(layerScope),
              );
          },
        ),
        releaseRun: Effect.fn("ExternalTurnRegistry.releaseRun")(function* (runId) {
          yield* Effect.sync(() => activeRuns.delete(runId));
        }),
        interruptForCredential: Effect.fn("ExternalTurnRegistry.interruptForCredential")(
          function* (credentialId) {
            yield* interruptMatching((run) => run.credentialId === credentialId);
          },
        ),
        interruptForProject: Effect.fn("ExternalTurnRegistry.interruptForProject")(
          function* (projectId) {
            yield* interruptMatching((run) => run.projectId === projectId);
          },
        ),
        acquirePersonalOAuthSlot: Effect.fn("ExternalTurnRegistry.acquirePersonalOAuthSlot")(
          function* ({ instanceId, leaseId }) {
            const limited = yield* needsPersonalOAuthSlot(instanceId);
            if (!limited) return Effect.void;
            if (personalOAuthLeases.size >= 1 && !personalOAuthLeases.has(leaseId)) {
              return yield* new PersonalOAuthConcurrencyError({
                message: PERSONAL_OAUTH_CONCURRENCY_MESSAGE,
              });
            }
            personalOAuthLeases.add(leaseId);
            return Effect.sync(() => {
              personalOAuthLeases.delete(leaseId);
            });
          },
        ),
        activePersonalOAuthCount: () => personalOAuthLeases.size,
      });
    }),
  );
}
