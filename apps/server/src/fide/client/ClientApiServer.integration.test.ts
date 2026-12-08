import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnItemId,
  type FideClientProjectSettings,
  type OrchestrationProjectShell,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  type OrchestrationV2StoredEvent,
  type OrchestrationV2TurnItem,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { HttpRouter } from "effect/http";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import { OrchestratorDomainEventStreamError } from "../../orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as ThreadLaunchService from "../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { FideProviderTurnRejectedError, FideRemoteMcpTurnGate } from "../providerTurnGuard.ts";
import { ExternalThreadScopeStore } from "../mcp/ExternalThreadScopeStore.ts";
import type { FideTurnGateShape } from "../turnGate.ts";
import { ClientAccessStore } from "./ClientAccessStore.ts";
import * as ClientApiServer from "./ClientApiServer.ts";
import { ClientTokenService } from "./ClientTokenService.ts";
import { HeadlessTurnRunner } from "./HeadlessTurnRunner.ts";

const projectId = ProjectId.make("project-int");
const threadId = ThreadId.make("thread-int-1");
const providerInstanceId = ProviderInstanceId.make("replay");

const projectShell: OrchestrationProjectShell = {
  id: projectId,
  title: "Catalina Taylor",
  workspaceRoot: "/tmp/catalina-taylor",
  defaultModelSelection: { instanceId: providerInstanceId, model: "replay-1" },
  defaultThreadEnvMode: "local",
  scripts: [],
  createdAt: "2026-12-03T20:00:00.000Z",
  updatedAt: "2026-12-03T20:00:00.000Z",
} as unknown as OrchestrationProjectShell;

const replayProvider: ServerProvider = {
  instanceId: providerInstanceId,
  displayName: "Replay",
  supportedRuntimeModes: ["approval-required", "full-access"],
} as unknown as ServerProvider;

const enabledSettings: FideClientProjectSettings = {
  enabled: true,
  runtimeMode: "full-access",
  turnLimitSeconds: 600,
  allowedOrigins: ["https://catalina.example.com"],
};

/** The run fields the Client API reads, so a renamed field fails to typecheck here. */
const makeRun = (
  id: RunId,
  userMessageId: MessageId,
  ordinal: number,
  status: OrchestrationV2Run["status"],
): OrchestrationV2Run => {
  const fields: Pick<
    OrchestrationV2Run,
    "id" | "threadId" | "ordinal" | "userMessageId" | "status" | "requestedAt" | "completedAt"
  > = {
    id,
    threadId,
    ordinal,
    userMessageId,
    status,
    requestedAt: DateTime.makeUnsafe("2026-12-03T20:00:00.000Z"),
    completedAt: status === "completed" ? DateTime.makeUnsafe("2026-12-03T20:00:01.000Z") : null,
  };
  return fields as OrchestrationV2Run;
};

const storedEvent = (
  sequence: number,
  type: "turn-item.updated" | "run.updated",
  runId: RunId,
  payload: unknown,
): OrchestrationV2StoredEvent => ({
  sequence,
  commandId: null,
  event: {
    id: `evt-${sequence}`,
    threadId,
    runId,
    occurredAt: "2026-12-03T20:00:00.000Z",
    type,
    payload,
  } as unknown as OrchestrationV2StoredEvent["event"],
});

interface FakeRuntimeState {
  runs: OrchestrationV2Run[];
  messages: OrchestrationV2ConversationMessage[];
  turnItems: OrchestrationV2TurnItem[];
  events: OrchestrationV2StoredEvent[];
  interruptCalls: number;
  mode: "complete" | "waiting" | "busy" | "stream-error";
}

const makeIntegrationHarness = (
  initialMode: FakeRuntimeState["mode"] = "complete",
  turnGate?: FideTurnGateShape,
  options: { readonly externalThreads?: boolean } = {},
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const base = yield* fs.makeTempDirectoryScoped();
    const state: FakeRuntimeState = {
      runs: [],
      messages: [],
      turnItems: [],
      events: [],
      interruptCalls: 0,
      mode: initialMode,
    };

    const fakeThreadManagement = Layer.mock(ThreadManagement.ThreadManagementService)({
      getProjectThreadRecords: (input) => {
        if (input.projectId !== projectId || input.threadId !== threadId) {
          return Effect.fail(
            new ThreadManagement.ThreadManagementThreadNotFoundError({
              projectId: input.projectId,
              threadId: input.threadId,
            }),
          );
        }
        return Effect.succeed({
          thread: {
            id: threadId,
            deletedAt: null,
            archivedAt: null,
            runtimeMode: "approval-required",
          },
          runs: state.runs,
          messages: state.messages,
          turnItems: state.turnItems,
        } as never);
      },
      getThreadEventSequence: () => Effect.succeed(state.events.length),
      sendToThread: (input) =>
        Effect.sync(() => {
          const runId = RunId.make(`run-${state.runs.length + 1}`);
          const userMsg = {
            id: input.messageId,
            threadId,
            role: "user",
            text: input.text,
            createdAt: "2026-12-03T20:00:00.000Z",
          } as unknown as OrchestrationV2ConversationMessage;
          state.messages.push(userMsg);

          const status: OrchestrationV2Run["status"] =
            state.mode === "busy" ? "running" : state.mode === "waiting" ? "waiting" : "completed";
          const run = makeRun(runId, input.messageId, state.runs.length + 1, status);
          state.runs.push(run);

          const itemId = TurnItemId.make(`item-${state.turnItems.length + 1}`);
          const toolId = TurnItemId.make(`tool-${state.turnItems.length + 1}`);
          const assistantItem = {
            id: itemId,
            threadId,
            runId,
            ordinal: 1,
            status: "completed",
            createdAt: "2026-12-03T20:00:00.000Z",
            updatedAt: "2026-12-03T20:00:01.000Z",
            type: "assistant_message",
            messageId: MessageId.make(`amsg-${state.runs.length}`),
            text: `Reply to: ${input.text}`,
            streaming: false,
          } as unknown as OrchestrationV2TurnItem;
          const toolItem = {
            id: toolId,
            threadId,
            runId,
            ordinal: 2,
            status: "completed",
            createdAt: "2026-12-03T20:00:00.000Z",
            updatedAt: "2026-12-03T20:00:01.000Z",
            type: "dynamic_tool",
            toolName: "read_itinerary",
            input: { itinerary_id: "itin-1" },
            output: { stage: "Stops" },
          } as unknown as OrchestrationV2TurnItem;
          state.turnItems.push(assistantItem, toolItem);

          const seqBase = state.events.length;
          if (state.mode === "waiting") {
            state.events.push(
              storedEvent(seqBase + 1, "run.updated", runId, { id: runId, status: "waiting" }),
            );
          } else {
            state.events.push(
              storedEvent(seqBase + 1, "turn-item.updated", runId, assistantItem),
              storedEvent(seqBase + 2, "turn-item.updated", runId, toolItem),
              storedEvent(seqBase + 3, "run.updated", runId, { id: runId, status: "completed" }),
            );
          }
          return { run } as never;
        }),
      streamStoredEventsFrom: (input) =>
        state.mode === "stream-error"
          ? Stream.fail(new OrchestratorDomainEventStreamError({}))
          : Stream.fromIterable(
              state.events.filter((e) => e.sequence > (input?.afterSequence ?? 0)),
            ),
      interruptThread: () =>
        Effect.sync(() => {
          state.interruptCalls += 1;
          const active = [...state.runs]
            .reverse()
            .find((r) => r.status === "running" || r.status === "waiting");
          if (!active) return { type: "no_active_run" } as never;
          const updated = { ...active, status: "interrupted" as const };
          state.runs = state.runs.map((r) => (r.id === active.id ? updated : r));
          return { type: "interrupt_requested", run: updated } as never;
        }),
      waitForThread: () =>
        Effect.succeed({
          threadId,
          run: state.runs[state.runs.length - 1] ?? null,
          timedOut: false,
        } as never),
      getTurnItem: () => Effect.succeed({ item: null } as never),
    });

    const baseLayer = ServerConfig.ServerConfig.layerTest(process.cwd(), base).pipe(
      Layer.provideMerge(NodeServices.layer),
    );
    const depsLayer = Layer.mergeAll(
      baseLayer,
      Layer.succeed(ProjectStore.ProjectStoreV2, {
        getShell: (id: ProjectId) =>
          Effect.succeed(id === projectId ? Option.some(projectShell) : Option.none()),
      } as unknown as ProjectStore.ProjectStoreV2["Service"]),
      Layer.succeed(ProviderRegistry.ProviderRegistry, {
        getProviders: Effect.succeed([replayProvider]),
      } as unknown as ProviderRegistry.ProviderRegistry["Service"]),
      Layer.succeed(ServerSettings.ServerSettingsService, {
        getSettings: Effect.succeed({
          ...DEFAULT_SERVER_SETTINGS,
          defaultModelSelection: projectShell.defaultModelSelection,
        }),
        managedPolicy: undefined,
      } as unknown as ServerSettings.ServerSettingsService["Service"]),
      Layer.mock(ThreadLaunchService.ThreadLaunchService)({
        launch: () => Effect.succeed({ threadId } as ThreadLaunchService.ThreadLaunchResult),
      }),
      fakeThreadManagement,
    );
    const storeLayer = ClientAccessStore.layer.pipe(Layer.provideMerge(depsLayer));
    const tokenLayer = ClientTokenService.layer.pipe(
      Layer.provide(ServerSecretStore.layer.pipe(Layer.provide(NodeCrypto.layer))),
      Layer.provideMerge(storeLayer),
    );
    const baseRunnerLayer =
      turnGate === undefined
        ? HeadlessTurnRunner.layer
        : HeadlessTurnRunner.layer.pipe(
            Layer.provide(Layer.succeed(FideRemoteMcpTurnGate, turnGate)),
          );
    const runnerLayer = (
      options.externalThreads === true
        ? baseRunnerLayer.pipe(Layer.provideMerge(ExternalThreadScopeStore.layer))
        : baseRunnerLayer
    ).pipe(Layer.provideMerge(tokenLayer));

    const ctx = yield* Layer.build(runnerLayer);
    const store = Context.get(ctx, ClientAccessStore);
    const { handler, dispose } = HttpRouter.toWebHandler(
      ClientApiServer.routeLayer.pipe(Layer.provide(Layer.succeedContext(ctx))),
    );
    yield* Effect.addFinalizer(() => Effect.promise(() => dispose()));
    return {
      store,
      handler,
      state,
      runner: Context.get(ctx, HeadlessTurnRunner),
      externalThreads: Context.getOption(ctx, ExternalThreadScopeStore),
    };
  });

const run = <A, E>(
  effect: Effect.Effect<A, E, FileSystem.FileSystem | import("effect/Scope").Scope>,
) => effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer));

it.effect(
  "runs full token-mint, multi-turn SSE streaming, idempotency, metadata header, and history reload",
  () =>
    run(
      Effect.gen(function* () {
        const { store, handler, state } = yield* makeIntegrationHarness("complete");
        yield* store.configure({ ...enabledSettings, projectId });
        const { secret } = yield* store.createKey({
          name: "Catalina",
          scope: { kind: "projects", projectIds: [projectId] },
          threadVisibility: "own-threads",
          accessLevel: "auto",
        });

        // Mint thread token with server-signed metadata
        const mintRes = yield* Effect.promise(() =>
          handler(
            new Request(`http://localhost/api/client/${projectId}/tokens`, {
              method: "POST",
              headers: { "x-api-key": secret, "content-type": "application/json" },
              body: JSON.stringify({ metadata: { itinerary_id: "itin-1" } }),
            }),
          ),
        );
        assert.strictEqual(mintRes.status, 200);
        const { token } = (yield* Effect.promise(() => mintRes.json())) as {
          token: string;
          threadId: string;
        };

        // Turn 1 with explicit messageId
        const turn1Res = yield* Effect.promise(() =>
          handler(
            new Request(`http://localhost/api/client/${projectId}/threads/${threadId}/messages`, {
              method: "POST",
              headers: {
                origin: "https://catalina.example.com",
                authorization: `Bearer ${token}`,
                "content-type": "application/json",
              },
              body: JSON.stringify({ text: "Plan Sydney", messageId: "msg-1" }),
            }),
          ),
        );
        assert.strictEqual(turn1Res.status, 200);
        const turn1Sse = yield* Effect.promise(() => turn1Res.text());
        assert.include(turn1Sse, "itinerary_id=itin-1");
        assert.include(turn1Sse, "Plan Sydney");
        assert.include(turn1Sse, `"name":"read_itinerary"`);
        assert.include(turn1Sse, `"type":"run.completed"`);

        // Idempotent retry with same messageId does not create a second run
        const retryRes = yield* Effect.promise(() =>
          handler(
            new Request(`http://localhost/api/client/${projectId}/threads/${threadId}/messages`, {
              method: "POST",
              headers: {
                origin: "https://catalina.example.com",
                authorization: `Bearer ${token}`,
                "content-type": "application/json",
              },
              body: JSON.stringify({ text: "Plan Sydney", messageId: "msg-1" }),
            }),
          ),
        );
        assert.strictEqual(retryRes.status, 200);
        assert.strictEqual(state.runs.length, 1);

        // History reload returns the exact same text and tool call items
        const histRes = yield* Effect.promise(() =>
          handler(
            new Request(`http://localhost/api/client/${projectId}/threads/${threadId}/history`, {
              method: "GET",
              headers: {
                origin: "https://catalina.example.com",
                authorization: `Bearer ${token}`,
              },
            }),
          ),
        );
        assert.strictEqual(histRes.status, 200);
        const hist = (yield* Effect.promise(() => histRes.json())) as {
          turns: ReadonlyArray<{
            userText: string;
            requestedAt: string;
            completedAt: string | null;
            items: ReadonlyArray<{ kind: string }>;
          }>;
        };
        assert.strictEqual(hist.turns.length, 1);
        assert.strictEqual(hist.turns[0]?.userText, "Plan Sydney");
        assert.strictEqual(hist.turns[0]?.requestedAt, "2026-12-03T20:00:00.000Z");
        assert.strictEqual(hist.turns[0]?.completedAt, "2026-12-03T20:00:01.000Z");
        assert.deepStrictEqual(
          hist.turns[0]?.items.map((i) => i.kind),
          ["text", "tool_call"],
        );
      }),
    ),
);

it.effect("interrupts and fails waiting turns and rejects busy threads with 409 THREAD_BUSY", () =>
  run(
    Effect.gen(function* () {
      const { store, handler, state } = yield* makeIntegrationHarness("waiting");
      yield* store.configure({ ...enabledSettings, projectId });
      const { secret } = yield* store.createKey({
        name: "Catalina",
        scope: { kind: "projects", projectIds: [projectId] },
        threadVisibility: "own-threads",
        accessLevel: "auto",
      });

      const mintRes = yield* Effect.promise(() =>
        handler(
          new Request(`http://localhost/api/client/${projectId}/tokens`, {
            method: "POST",
            headers: { "x-api-key": secret },
          }),
        ),
      );
      const { token } = (yield* Effect.promise(() => mintRes.json())) as { token: string };

      // Waiting run is interrupted and emits WAITING_FOR_APPROVAL failure
      const waitRes = yield* Effect.promise(() =>
        handler(
          new Request(`http://localhost/api/client/${projectId}/threads/${threadId}/messages`, {
            method: "POST",
            headers: {
              origin: "https://catalina.example.com",
              authorization: `Bearer ${token}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({ text: "Needs approval" }),
          }),
        ),
      );
      assert.strictEqual(waitRes.status, 200);
      const waitSse = yield* Effect.promise(() => waitRes.text());
      assert.include(waitSse, `"code":"WAITING_FOR_APPROVAL"`);
      assert.strictEqual(state.interruptCalls, 1);

      // Active running thread rejects overlapping message with 409 THREAD_BUSY
      state.mode = "busy";
      state.runs.push(
        makeRun(RunId.make("run-active"), MessageId.make("msg-active"), 2, "running"),
      );

      const busyRes = yield* Effect.promise(() =>
        handler(
          new Request(`http://localhost/api/client/${projectId}/threads/${threadId}/messages`, {
            method: "POST",
            headers: {
              origin: "https://catalina.example.com",
              authorization: `Bearer ${token}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({ text: "Overlapping turn" }),
          }),
        ),
      );
      assert.strictEqual(busyRes.status, 409);
      const busyBody = (yield* Effect.promise(() => busyRes.json())) as {
        error: { code: string };
      };
      assert.strictEqual(busyBody.error.code, "THREAD_BUSY");
    }),
  ),
);

it.effect("ends the SSE stream with STREAM_FAILED when the run's events cannot be read", () =>
  run(
    Effect.gen(function* () {
      const { store, handler } = yield* makeIntegrationHarness("stream-error");
      yield* store.configure({ ...enabledSettings, projectId });
      const { secret } = yield* store.createKey({
        name: "Catalina",
        scope: { kind: "projects", projectIds: [projectId] },
        threadVisibility: "own-threads",
        accessLevel: "auto",
      });
      const mintRes = yield* Effect.promise(() =>
        handler(
          new Request(`http://localhost/api/client/${projectId}/tokens`, {
            method: "POST",
            headers: { "x-api-key": secret },
          }),
        ),
      );
      const { token } = (yield* Effect.promise(() => mintRes.json())) as { token: string };

      const res = yield* Effect.promise(() =>
        handler(
          new Request(`http://localhost/api/client/${projectId}/threads/${threadId}/messages`, {
            method: "POST",
            headers: {
              origin: "https://catalina.example.com",
              authorization: `Bearer ${token}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({ text: "Plan Sydney" }),
          }),
        ),
      );
      assert.strictEqual(res.status, 200);
      const types = (yield* Effect.promise(() => res.text()))
        .split("\n")
        .filter((line) => line.startsWith("data: "))
        .map((line) => JSON.parse(line.slice(6)) as { type: string; code?: string });
      assert.deepStrictEqual(
        types.map((event) => event.code ?? event.type),
        ["run.started", "STREAM_FAILED"],
      );
    }),
  ),
);

it.effect("enforces FideRemoteMcpTurnGate on shared environments", () =>
  run(
    Effect.gen(function* () {
      const rejectError = new FideProviderTurnRejectedError({
        reason: "seat-oauth",
        message: "Shared environments require a commercial API key for external callers.",
      });
      const { store, handler } = yield* makeIntegrationHarness("complete", {
        checkCommand: () => Effect.fail(rejectError),
        checkTarget: () => Effect.fail(rejectError),
      });
      yield* store.configure({ ...enabledSettings, projectId });
      const { secret } = yield* store.createKey({
        name: "Shared caller",
        scope: { kind: "projects", projectIds: [projectId] },
        threadVisibility: "own-threads",
        accessLevel: "auto",
      });

      const mintRes = yield* Effect.promise(() =>
        handler(
          new Request(`http://localhost/api/client/${projectId}/tokens`, {
            method: "POST",
            headers: { "x-api-key": secret },
          }),
        ),
      );
      assert.strictEqual(mintRes.status, 422);
      const body = (yield* Effect.promise(() => mintRes.json())) as {
        error: { code: string; message: string };
      };
      assert.strictEqual(body.error.code, "MODEL_NOT_CONFIGURED");
      assert.strictEqual(body.error.message, rejectError.message);
    }),
  ),
);

it.effect("marks threads it starts as external and refuses to continue interactive threads", () =>
  run(
    Effect.gen(function* () {
      const { store, handler, runner, externalThreads } = yield* makeIntegrationHarness(
        "complete",
        undefined,
        { externalThreads: true },
      );
      assert.isTrue(Option.isSome(externalThreads));
      if (Option.isNone(externalThreads)) return;
      yield* store.configure({ ...enabledSettings, projectId });
      const { secret } = yield* store.createKey({
        name: "Catalina",
        scope: { kind: "projects", projectIds: [projectId] },
        threadVisibility: "own-threads",
        accessLevel: "auto",
      });

      const mintRes = yield* Effect.promise(() =>
        handler(
          new Request(`http://localhost/api/client/${projectId}/tokens`, {
            method: "POST",
            headers: { "x-api-key": secret },
          }),
        ),
      );
      assert.strictEqual(mintRes.status, 200);
      assert.isTrue(yield* externalThreads.value.isExternal(threadId));
      const { token } = (yield* Effect.promise(() => mintRes.json())) as { token: string };
      const sendRes = yield* Effect.promise(() =>
        handler(
          new Request(`http://localhost/api/client/${projectId}/threads/${threadId}/messages`, {
            method: "POST",
            headers: {
              origin: "https://catalina.example.com",
              authorization: `Bearer ${token}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({ text: "Plan Sydney" }),
          }),
        ),
      );
      assert.strictEqual(sendRes.status, 200);

      const interactive = ThreadId.make("thread-interactive");
      for (const refused of [
        yield* runner.ensureThread({ projectId, threadId: interactive }).pipe(Effect.flip),
        yield* runner
          .dispatchTurn({ projectId, threadId: interactive, text: "Take over" })
          .pipe(Effect.flip),
      ]) {
        assert.strictEqual(refused.code, "THREAD_NOT_FOUND");
        assert.strictEqual(
          refused.message,
          "External clients with own-threads visibility can only access threads they created.",
        );
      }
      assert.isFalse(yield* externalThreads.value.isExternal(interactive));
    }),
  ),
);
