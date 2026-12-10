import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { CommandId, ProviderDriverKind, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { describe, expect, it } from "@effect/vitest";

import * as ServerConfig from "../../config.ts";
import * as FideDatabase from "../persistence/FideDatabase.ts";
import {
  FideProviderCredentials,
  makeProviderTurnGuard,
  turnGateFor,
} from "../providerTurnGuard.ts";
import type { ProviderEligibilityContext } from "../providerEligibility.ts";
import {
  formatSuggestedMessagePrompt,
  makeThreadSuggestionRpcHandlers,
} from "./ThreadSuggestionRpc.ts";
import { sanitizeSuggestionAuthorName, ThreadSuggestionStore } from "./ThreadSuggestionStore.ts";

const THREAD_ID = ThreadId.make("thread-1");
const MISSING_THREAD_ID = ThreadId.make("thread-missing");
const INSTANCE_ID = ProviderInstanceId.make("antigravity");

const makeStoreLayer = (baseDir: string) =>
  ThreadSuggestionStore.layer.pipe(
    Layer.provideMerge(FideDatabase.layer),
    Layer.provideMerge(ServerConfig.ServerConfig.layerTest(process.cwd(), baseDir)),
    Layer.provide(NodeServices.layer),
  );

const makeGuardForContext = (
  context: ProviderEligibilityContext,
  authMethod: "oauth-personal" | "gemini-api-key" = "oauth-personal",
) =>
  Effect.gen(function* () {
    const credentials = yield* FideProviderCredentials;
    const guard = makeProviderTurnGuard({
      readContext: Effect.succeed(context),
      listInstances: Effect.succeed([
        { instanceId: INSTANCE_ID, driver: ProviderDriverKind.make("antigravity") },
      ]),
      resolveAuthTarget: () =>
        Effect.succeed({
          provider: "antigravity",
          input: {
            provider: "antigravity",
            environment: authMethod === "gemini-api-key" ? { GEMINI_API_KEY: "test-key" } : {},
            configuredAuthMethod: authMethod,
            homeDirectory: "/home/fide-test",
          },
        }),
      threadState: () =>
        Effect.succeed({
          instanceId: INSTANCE_ID,
          liveSessions: () => Effect.succeed([]),
        }),
      releaseIdle: () => Effect.succeed(true),
      credentials,
    });
    return { guard, gate: turnGateFor(guard) };
  }).pipe(Effect.provide(FideProviderCredentials.layer));

describe("ThreadSuggestionStore", () => {
  it.effect("sanitizes author names and falls back to Teammate", () =>
    Effect.sync(() => {
      expect(sanitizeSuggestionAuthorName("  Alice\n\u202eBob  ")).toBe("Alice Bob");
      expect(sanitizeSuggestionAuthorName("   ")).toBe("Teammate");
      expect(sanitizeSuggestionAuthorName(undefined)).toBe("Teammate");
    }),
  );

  it.effect(
    "persists suggestions across store instances, streams live updates, and clears on delete",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "fide-suggestions-" });
        const layer = makeStoreLayer(baseDir);

        yield* Effect.gen(function* () {
          const store = yield* ThreadSuggestionStore;
          const collected: Array<number> = [];
          const ready = yield* Deferred.make<void>();
          const fiber = yield* store.changes(THREAD_ID).pipe(
            Stream.take(3),
            Stream.tap((list) =>
              Effect.sync(() => {
                collected.push(list.length);
              }).pipe(Effect.andThen(Deferred.succeed(ready, undefined).pipe(Effect.ignore))),
            ),
            Stream.runDrain,
            Effect.forkChild,
          );
          yield* Deferred.await(ready);

          const first = yield* store.add({
            threadId: THREAD_ID,
            authorUserId: "workspace_1:user_alice",
            authorName: "Alice",
            text: "Check the retry logic",
          });
          yield* store.add({
            threadId: THREAD_ID,
            authorUserId: "workspace_1:user_bob",
            authorName: "Bob",
            text: "And add a unit test",
          });

          yield* Fiber.join(fiber);
          expect(collected).toEqual([0, 1, 2]);
          expect(first.authorName).toBe("Alice");
        }).pipe(Effect.provide(layer));

        // Reload from disk with a fresh store instance, then verify clearThread removes them.
        yield* Effect.gen(function* () {
          const store = yield* ThreadSuggestionStore;
          const reloaded = yield* store.list(THREAD_ID);
          expect(reloaded.map((item) => item.text)).toEqual([
            "Check the retry logic",
            "And add a unit test",
          ]);
          yield* store.clearThread(THREAD_ID);
          expect(yield* store.list(THREAD_ID)).toEqual([]);
        }).pipe(Effect.provide(makeStoreLayer(baseDir)));
      }).pipe(Effect.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect("keeps insertion order for tied timestamps across a restart", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "fide-suggestions-" });
      // The test clock stands still, so every suggestion shares one created_at.
      yield* Effect.gen(function* () {
        const store = yield* ThreadSuggestionStore;
        for (const text of ["first", "second", "third"]) {
          yield* store.add({ threadId: THREAD_ID, authorUserId: null, text });
        }
      }).pipe(Effect.provide(makeStoreLayer(baseDir)));

      yield* Effect.gen(function* () {
        const store = yield* ThreadSuggestionStore;
        const listed = yield* store.list(THREAD_ID);
        expect(listed.map((item) => item.text)).toEqual(["first", "second", "third"]);
        expect(new Set(listed.map((item) => item.createdAt)).size).toBe(1);
        const [summary] = yield* store.summaryChanges().pipe(Stream.take(1), Stream.runCollect);
        expect(summary).toMatchObject([
          { threadId: THREAD_ID, count: 3, latestText: "third", latestSuggestionId: listed[2]?.id },
        ]);

        yield* store.remove({ threadId: THREAD_ID, suggestionId: listed[2]!.id });
        yield* store.add({ threadId: THREAD_ID, authorUserId: null, text: "fourth" });
        expect((yield* store.list(THREAD_ID)).map((item) => item.text)).toEqual([
          "first",
          "second",
          "fourth",
        ]);
      }).pipe(Effect.provide(makeStoreLayer(baseDir)));
    }).pipe(Effect.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect("fails loudly on a malformed suggestion row", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "fide-suggestions-" });
      yield* Effect.gen(function* () {
        const store = yield* ThreadSuggestionStore;
        const { sql } = yield* FideDatabase.FideDatabase;
        yield* sql`
          INSERT INTO thread_suggestions (
            suggestion_id, thread_id, author_name, text, model_selection_json, created_at
          ) VALUES ('s1', ${THREAD_ID}, 'Alice', 'hi', '{ nope', '2026-01-01T00:00:00.000Z')
        `;
        const error = yield* Effect.flip(store.list(THREAD_ID));
        expect(error.problem).toContain("thread_suggestions row");
      }).pipe(Effect.provide(makeStoreLayer(baseDir)));
    }).pipe(Effect.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer))),
  );
});

describe("makeThreadSuggestionRpcHandlers", () => {
  const ownerContext: ProviderEligibilityContext = {
    accessScope: "shared",
    ownerUserId: "workspace_1:user_owner",
    callerUserId: "workspace_1:user_owner",
    isLoopback: false,
  };
  const aliceContext: ProviderEligibilityContext = {
    accessScope: "shared",
    ownerUserId: "workspace_1:user_owner",
    callerUserId: "workspace_1:user_alice",
    isLoopback: false,
  };
  const bobContext: ProviderEligibilityContext = {
    accessScope: "shared",
    ownerUserId: "workspace_1:user_owner",
    callerUserId: "workspace_1:user_bob",
    isLoopback: false,
  };

  it.effect(
    "enforces owner-only send even with commercial credentials and rejects missing threads",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "fide-suggestions-rpc-" });
        const dispatched: Array<{
          readonly commandId: string;
          readonly text: string;
          readonly modelSelection?: unknown;
          readonly fideSender?: unknown;
        }> = [];

        const makeHandlers = (
          context: ProviderEligibilityContext,
          authMethod: "oauth-personal" | "gemini-api-key" = "oauth-personal",
        ) =>
          Effect.gen(function* () {
            const store = yield* ThreadSuggestionStore;
            const { guard, gate } = yield* makeGuardForContext(context, authMethod);
            return makeThreadSuggestionRpcHandlers(store, {
              turnGuard: guard,
              turnGate: gate,
              threadManagement: {
                getThreadShell: (threadId) =>
                  Effect.succeed(
                    threadId === THREAD_ID
                      ? ({ id: THREAD_ID, archivedAt: null, deletedAt: null } as never)
                      : null,
                  ),
                dispatch: (command) => {
                  if (command.type === "message.dispatch") {
                    dispatched.push({
                      commandId: command.commandId,
                      text: command.text,
                      modelSelection: command.modelSelection,
                      fideSender: command.context?.fideSender,
                    });
                  }
                  return Effect.succeed({
                    commandId: CommandId.make("cmd-1"),
                  } as never);
                },
              },
            });
          });

        yield* Effect.gen(function* () {
          const alice = yield* makeHandlers(aliceContext);
          const bobCommercial = yield* makeHandlers(bobContext, "gemini-api-key");
          const owner = yield* makeHandlers(ownerContext);
          const store = yield* ThreadSuggestionStore;

          // Subscribing to a missing thread fails loudly.
          const missingSub = yield* Effect.exit(
            Stream.runCollect(owner["fide.suggestions.subscribe"]({ threadId: MISSING_THREAD_ID })),
          );
          expect(Exit.isFailure(missingSub)).toBe(true);

          // Alice submits a suggestion targeting an OAuth model.
          const requestedModel = {
            instanceId: INSTANCE_ID,
            model: "gemini-2.5-pro",
          };
          const submitted = yield* alice["fide.suggestions.submit"]({
            threadId: THREAD_ID,
            text: "Please run the test suite",
            authorName: "Alice",
            modelSelection: requestedModel,
          });

          // Owner sees pending count and latest suggestion in summary stream; non-owner sees empty.
          const ownerSummary = yield* owner["fide.suggestions.subscribeSummary"]().pipe(
            Stream.take(1),
            Stream.runCollect,
          );
          expect(ownerSummary).toEqual([
            {
              canSend: true,
              threads: [
                {
                  threadId: THREAD_ID,
                  count: 1,
                  latestSuggestionId: submitted.suggestion.id,
                  latestAuthorName: "Alice",
                  latestText: "Please run the test suite",
                  latestCreatedAt: submitted.suggestion.createdAt,
                },
              ],
            },
          ]);
          const aliceSummary = yield* alice["fide.suggestions.subscribeSummary"]().pipe(
            Stream.take(1),
            Stream.runCollect,
          );
          expect(aliceSummary).toEqual([{ canSend: false, threads: [] }]);

          // Bob cannot dismiss Alice's suggestion.
          const bobDismiss = yield* Effect.exit(
            bobCommercial["fide.suggestions.resolve"]({
              threadId: THREAD_ID,
              suggestionId: submitted.suggestion.id,
              decision: "dismiss",
            }),
          );
          expect(Exit.isFailure(bobDismiss)).toBe(true);

          // Bob cannot send Alice's suggestion even when a paid commercial credential is configured.
          const bobSend = yield* Effect.exit(
            bobCommercial["fide.suggestions.resolve"]({
              threadId: THREAD_ID,
              suggestionId: submitted.suggestion.id,
              decision: "send",
            }),
          );
          expect(Exit.isFailure(bobSend)).toBe(true);
          expect(dispatched).toEqual([]);
          expect((yield* store.list(THREAD_ID)).length).toBe(1);

          // Owner sends Alice's suggestion with deterministic commandId and removes pending item.
          const ownerSend = yield* owner["fide.suggestions.resolve"]({
            threadId: THREAD_ID,
            suggestionId: submitted.suggestion.id,
            decision: "send",
          });
          expect(ownerSend).toEqual({ status: "sent" });
          expect(dispatched).toEqual([
            {
              commandId: `fide:suggestion:${submitted.suggestion.id}`,
              text: formatSuggestedMessagePrompt({
                authorName: "Alice",
                text: "Please run the test suite",
              }),
              modelSelection: requestedModel,
              fideSender: {
                userId: "workspace_1:user_alice",
                name: "Alice",
              },
            },
          ]);
          expect(yield* store.list(THREAD_ID)).toEqual([]);

          // Alice submits another suggestion and withdraws it herself.
          const second = yield* alice["fide.suggestions.submit"]({
            threadId: THREAD_ID,
            text: "Never mind",
            authorName: "Alice",
          });
          const withdrawn = yield* alice["fide.suggestions.resolve"]({
            threadId: THREAD_ID,
            suggestionId: second.suggestion.id,
            decision: "dismiss",
          });
          expect(withdrawn).toEqual({ status: "dismissed" });
          expect(yield* store.list(THREAD_ID)).toEqual([]);
        }).pipe(Effect.provide(makeStoreLayer(stateDir)));
      }).pipe(Effect.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect(
    "releases the send lock on interruption so a retry succeeds with the same commandId",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const stateDir = yield* fs.makeTempDirectoryScoped({
          prefix: "fide-suggestions-interrupt-",
        });
        const started = yield* Deferred.make<void>();
        const dispatchedIds: Array<string> = [];
        let attempt = 0;

        yield* Effect.gen(function* () {
          const store = yield* ThreadSuggestionStore;
          const { guard, gate } = yield* makeGuardForContext(ownerContext, "oauth-personal");
          const handlers = makeThreadSuggestionRpcHandlers(store, {
            turnGuard: guard,
            turnGate: gate,
            threadManagement: {
              getThreadShell: () =>
                Effect.succeed({ id: THREAD_ID, archivedAt: null, deletedAt: null } as never),
              dispatch: (command) => {
                attempt += 1;
                if (command.type === "message.dispatch") dispatchedIds.push(command.commandId);
                if (attempt === 1) {
                  return Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never));
                }
                return Effect.succeed({ commandId: CommandId.make("cmd-2") } as never);
              },
            },
          });

          const submitted = yield* handlers["fide.suggestions.submit"]({
            threadId: THREAD_ID,
            text: "Retry me cleanly",
            authorName: "Alice",
          });

          // Start sending and interrupt mid-dispatch (simulating a dropped client socket).
          const fiber = yield* handlers["fide.suggestions.resolve"]({
            threadId: THREAD_ID,
            suggestionId: submitted.suggestion.id,
            decision: "send",
          }).pipe(Effect.forkChild);
          yield* Deferred.await(started);
          yield* Fiber.interrupt(fiber);

          // Lock was released cleanly: retrying succeeds and uses the exact same deterministic commandId.
          const retried = yield* handlers["fide.suggestions.resolve"]({
            threadId: THREAD_ID,
            suggestionId: submitted.suggestion.id,
            decision: "send",
          });
          expect(retried).toEqual({ status: "sent" });
          expect(dispatchedIds).toEqual([
            `fide:suggestion:${submitted.suggestion.id}`,
            `fide:suggestion:${submitted.suggestion.id}`,
          ]);
          expect(yield* store.list(THREAD_ID)).toEqual([]);
        }).pipe(Effect.provide(makeStoreLayer(stateDir)));
      }).pipe(Effect.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer))),
  );
});
