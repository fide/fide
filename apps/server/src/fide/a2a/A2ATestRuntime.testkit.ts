/**
 * A real `HeadlessTurnRunner`, `ClientAccessStore`, and A2A router over a scriptable in-memory
 * orchestration runtime, for A2A tests.
 */
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  DEFAULT_SERVER_SETTINGS,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnItemId,
  type FideCreateEnvironmentApiKeyInput,
  type ModelSelection,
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
import * as Queue from "effect/Queue";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { HttpRouter } from "effect/http";

import * as ServerConfig from "../../config.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as ThreadLaunchService from "../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import * as ServerSettings from "../../serverSettings.ts";
// `../client/*` is reserved for forge UI entries by lint, so name the folder from `src/`.
import * as FideDatabase from "../../fide/persistence/FideDatabase.ts";
import { ClientAccessStore } from "../../fide/client/ClientAccessStore.ts";
import { makeKeyInput } from "../../fide/client/ClientAccessStore.testkit.ts";
import { HeadlessTurnRunner } from "../../fide/client/HeadlessTurnRunner.ts";
import { FideCommercialTurnGate, FideRemoteMcpTurnGate } from "../providerTurnGuard.ts";
import { SandboxActivity } from "../SandboxActivity.ts";
import { UNRESTRICTED_TURN_GATE, type FideTurnGateShape } from "../turnGate.ts";
import * as A2AServer from "./A2AServer.ts";

export const projectA = ProjectId.make("project-a");
export const projectB = ProjectId.make("project-b");
const providerInstanceId = ProviderInstanceId.make("replay");

const shellFor = (id: ProjectId): OrchestrationProjectShell =>
  ({
    id,
    title: "Catalina Taylor",
    workspaceRoot: "/tmp/catalina-taylor",
    defaultModelSelection: { instanceId: providerInstanceId, model: "replay-1" },
    defaultThreadEnvMode: "local",
    scripts: [],
    createdAt: "2026-12-03T20:00:00.000Z",
    updatedAt: "2026-12-03T20:00:00.000Z",
  }) as unknown as OrchestrationProjectShell;

const replayProvider = {
  instanceId: providerInstanceId,
  displayName: "Replay",
  supportedRuntimeModes: ["approval-required", "full-access"],
} as unknown as ServerProvider;

const TERMINAL: ReadonlyArray<OrchestrationV2Run["status"]> = [
  "completed",
  "failed",
  "interrupted",
  "cancelled",
  "rolled_back",
];

interface FakeThread {
  readonly id: ThreadId;
  readonly projectId: ProjectId;
  runs: OrchestrationV2Run[];
  messages: OrchestrationV2ConversationMessage[];
  turnItems: OrchestrationV2TurnItem[];
}

export interface SendContext {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly text: string;
}

/**
 * Thread state plus controls: `onSend` scripts what a dispatched turn does, and
 * `interruptSettles: false` leaves an interrupted run running until a test ends it.
 */
export interface FakeOrchestration {
  readonly threads: Map<ThreadId, FakeThread>;
  readonly interrupts: Array<{ readonly threadId: ThreadId; readonly runId: RunId | undefined }>;
  readonly launches: Array<string>;
  /** The model and runtime mode each new thread launched with. */
  readonly launchSettings: Array<{
    readonly modelSelection: ModelSelection;
    readonly runtimeMode: string;
  }>;
  readonly turnItemReads: Array<TurnItemId>;
  readonly fullItems: Map<TurnItemId, OrchestrationV2TurnItem>;
  sandboxActions: number;
  /** Called when a request starts following a thread's events. */
  onStreamOpen: () => void;
  onSend: (ctx: SendContext) => void;
  /** Fails the next dispatches with an internal error naming a host path. */
  failSend: boolean;
  interruptSettles: boolean;
  /** Clock for new runs and status changes, so ordering tests control timestamps. */
  now: () => string;
  setRunStatus: (threadId: ThreadId, runId: RunId, status: OrchestrationV2Run["status"]) => void;
  assistantText: (threadId: ThreadId, runId: RunId, itemId: string, text: string) => void;
  tool: (
    threadId: ThreadId,
    runId: RunId,
    itemId: string,
    status: OrchestrationV2TurnItem["status"],
    extra?: Record<string, unknown>,
  ) => void;
}

/** Streams a reply in two text chunks with one tool call, then completes. */
export const replyAndComplete =
  (fake: FakeOrchestration) =>
  ({ threadId, runId, text }: SendContext) => {
    fake.assistantText(threadId, runId, `${runId}-text`, "Reply ");
    fake.tool(threadId, runId, `${runId}-tool`, "running", { input: { q: text } });
    fake.assistantText(threadId, runId, `${runId}-text`, `Reply to: ${text}`);
    fake.tool(threadId, runId, `${runId}-tool`, "completed", {
      input: { q: text },
      output: { ok: true },
    });
    fake.setRunStatus(threadId, runId, "completed");
  };

/** Forwards to whichever gate a test has swapped in. */
const delegatingGate = (current: () => FideTurnGateShape): FideTurnGateShape => ({
  checkCommand: (command) => Effect.suspend(() => current().checkCommand(command)),
  checkTarget: (target) => Effect.suspend(() => current().checkTarget(target)),
});

export const makeA2ARuntime = Effect.gen(function* () {
  /** The commercial-only gate Environment API keys use, and the gate OAuth grants use. */
  const gates: { commercial: FideTurnGateShape; remote: FideTurnGateShape } = {
    commercial: UNRESTRICTED_TURN_GATE,
    remote: UNRESTRICTED_TURN_GATE,
  };
  const fs = yield* FileSystem.FileSystem;
  const base = yield* fs.makeTempDirectoryScoped();

  let sequence = 0;
  let runCounter = 0;
  let threadCounter = 0;
  const events: OrchestrationV2StoredEvent[] = [];
  const listeners = new Set<(event: OrchestrationV2StoredEvent) => void>();
  const launchedThreads = new Map<string, ThreadId>();

  const emit = (threadId: ThreadId, runId: RunId, type: string, payload: unknown) => {
    sequence += 1;
    const stored = {
      sequence,
      commandId: null,
      event: { id: `evt-${sequence}`, threadId, runId, occurredAt: fake.now(), type, payload },
    } as unknown as OrchestrationV2StoredEvent;
    events.push(stored);
    for (const listener of listeners) listener(stored);
  };

  const threadOf = (threadId: ThreadId): FakeThread => {
    const thread = fake.threads.get(threadId);
    if (thread === undefined) throw new Error(`Unknown fake thread ${threadId}`);
    return thread;
  };

  const upsertItem = (threadId: ThreadId, item: OrchestrationV2TurnItem) => {
    const thread = threadOf(threadId);
    const index = thread.turnItems.findIndex((existing) => existing.id === item.id);
    if (index === -1) thread.turnItems.push(item);
    else thread.turnItems[index] = item;
    emit(threadId, item.runId as RunId, "turn-item.updated", item);
  };

  const itemOrdinal = (threadId: ThreadId, itemId: string): number => {
    const thread = threadOf(threadId);
    const existing = thread.turnItems.find((item) => item.id === itemId);
    return existing?.ordinal ?? thread.turnItems.length + 1;
  };

  const fake: FakeOrchestration = {
    threads: new Map(),
    interrupts: [],
    launches: [],
    launchSettings: [],
    turnItemReads: [],
    fullItems: new Map(),
    sandboxActions: 0,
    onStreamOpen: () => {},
    onSend: () => {},
    failSend: false,
    interruptSettles: true,
    now: () => "2026-12-03T20:00:00.000Z",
    setRunStatus: (threadId, runId, status) => {
      const thread = threadOf(threadId);
      const run = thread.runs.find((candidate) => candidate.id === runId);
      if (run === undefined) throw new Error(`Unknown fake run ${runId}`);
      const updated = {
        ...run,
        status,
        completedAt: TERMINAL.includes(status) ? DateTime.makeUnsafe(fake.now()) : null,
      } as OrchestrationV2Run;
      thread.runs = thread.runs.map((candidate) => (candidate.id === runId ? updated : candidate));
      emit(threadId, runId, "run.updated", updated);
    },
    assistantText: (threadId, runId, itemId, text) =>
      upsertItem(threadId, {
        id: TurnItemId.make(itemId),
        threadId,
        runId,
        ordinal: itemOrdinal(threadId, itemId),
        status: "running",
        type: "assistant_message",
        messageId: MessageId.make(`${itemId}-msg`),
        text,
        streaming: true,
      } as unknown as OrchestrationV2TurnItem),
    tool: (threadId, runId, itemId, status, extra) =>
      upsertItem(threadId, {
        id: TurnItemId.make(itemId),
        threadId,
        runId,
        ordinal: itemOrdinal(threadId, itemId),
        status,
        type: "dynamic_tool",
        toolName: "read_itinerary",
        input: {},
        ...extra,
      } as unknown as OrchestrationV2TurnItem),
  };

  const addThread = (threadId: ThreadId, projectId: ProjectId) => {
    fake.threads.set(threadId, { id: threadId, projectId, runs: [], messages: [], turnItems: [] });
  };

  const notFound = (projectId: ProjectId, threadId: ThreadId) =>
    new ThreadManagement.ThreadManagementThreadNotFoundError({ projectId, threadId });

  const threadManagement = Layer.mock(ThreadManagement.ThreadManagementService)({
    getProjectThreadRecords: (input) => {
      const thread = fake.threads.get(input.threadId);
      if (thread === undefined || thread.projectId !== input.projectId) {
        return Effect.fail(notFound(input.projectId, input.threadId));
      }
      return Effect.succeed({
        thread: {
          id: thread.id,
          deletedAt: null,
          archivedAt: null,
          runtimeMode: "approval-required",
        },
        runs: thread.runs,
        messages: thread.messages,
        turnItems: thread.turnItems,
      } as never);
    },
    getThreadEventSequence: () => Effect.sync(() => sequence),
    sendToThread: (input) =>
      fake.failSend
        ? Effect.fail(
            new ThreadManagement.ThreadManagementProjectionLoadError({
              projectId: input.projectId,
              threadId: input.threadId,
              cause: new Error("EACCES: /home/operator/.t3/secret/state.sqlite"),
            }),
          )
        : Effect.sync(() => {
            const thread = threadOf(input.threadId);
            runCounter += 1;
            const runId = RunId.make(`run-${runCounter}`);
            thread.messages.push({
              id: input.messageId,
              threadId: input.threadId,
              role: "user",
              text: input.text,
            } as unknown as OrchestrationV2ConversationMessage);
            const run = {
              id: runId,
              threadId: input.threadId,
              ordinal: thread.runs.length + 1,
              userMessageId: input.messageId,
              status: "running",
              requestedAt: DateTime.makeUnsafe(fake.now()),
              completedAt: null,
            } as unknown as OrchestrationV2Run;
            thread.runs.push(run);
            emit(input.threadId, runId, "run.updated", run);
            fake.onSend({ threadId: input.threadId, runId, text: input.text });
            return { run: thread.runs.find((candidate) => candidate.id === runId) } as never;
          }),
    streamStoredEventsFrom: (input) =>
      Stream.callback<OrchestrationV2StoredEvent>(
        Effect.fnUntraced(function* (queue) {
          const forward = (event: OrchestrationV2StoredEvent) => {
            if (
              event.event.threadId === input?.threadId &&
              event.sequence > (input?.afterSequence ?? 0)
            ) {
              Queue.offerUnsafe(queue, event);
            }
          };
          yield* Effect.acquireRelease(
            Effect.sync(() => listeners.add(forward)),
            () => Effect.sync(() => listeners.delete(forward)),
          );
          for (const event of events) forward(event);
          fake.onStreamOpen();
        }),
      ) as never,
    interruptThread: (input) =>
      Effect.suspend(() => {
        fake.interrupts.push({ threadId: input.threadId, runId: input.runId });
        const thread = threadOf(input.threadId);
        const target =
          input.runId === undefined
            ? thread.runs.findLast((run) => !TERMINAL.includes(run.status))
            : thread.runs.find((run) => run.id === input.runId);
        if (input.runId !== undefined && target === undefined) {
          return Effect.fail(
            new ThreadManagement.ThreadManagementRunNotFoundError({
              threadId: input.threadId,
              runId: input.runId,
            }),
          );
        }
        if (target === undefined) return Effect.succeed({ type: "no_active_run" } as const);
        if (TERMINAL.includes(target.status)) {
          return Effect.succeed({ type: "already_terminal", run: target } as never);
        }
        if (fake.interruptSettles) fake.setRunStatus(input.threadId, target.id, "interrupted");
        return Effect.succeed({ type: "interrupt_requested", run: target } as never);
      }),
    waitForThread: (input) =>
      Effect.sync(() => {
        const run =
          threadOf(input.threadId).runs.find((candidate) => candidate.id === input.runId) ?? null;
        return {
          threadId: input.threadId,
          run,
          timedOut: run === null || !TERMINAL.includes(run.status),
        };
      }),
    getTurnItem: (input) =>
      Effect.sync(() => {
        fake.turnItemReads.push(input.itemId);
        return { item: fake.fullItems.get(input.itemId) ?? null } as never;
      }),
  });

  const deps = Layer.mergeAll(
    ServerConfig.ServerConfig.layerTest(process.cwd(), base).pipe(
      Layer.provideMerge(NodeServices.layer),
    ),
    Layer.succeed(ProjectStore.ProjectStoreV2, {
      getShell: (id: ProjectId) =>
        Effect.succeed(
          id === projectA || id === projectB ? Option.some(shellFor(id)) : Option.none(),
        ),
    } as unknown as ProjectStore.ProjectStoreV2["Service"]),
    Layer.succeed(ProviderRegistry.ProviderRegistry, {
      getProviders: Effect.succeed([replayProvider]),
    } as unknown as ProviderRegistry.ProviderRegistry["Service"]),
    Layer.succeed(ServerSettings.ServerSettingsService, {
      getSettings: Effect.succeed({
        ...DEFAULT_SERVER_SETTINGS,
        defaultModelSelection: { instanceId: providerInstanceId, model: "replay-1" },
      }),
      managedPolicy: undefined,
    } as unknown as ServerSettings.ServerSettingsService["Service"]),
    Layer.mock(ThreadLaunchService.ThreadLaunchService)({
      launch: (input) =>
        Effect.sync(() => {
          fake.launches.push(input.commandId);
          fake.launchSettings.push({
            modelSelection: input.modelSelection,
            runtimeMode: input.runtimeMode,
          });
          const existing = launchedThreads.get(input.commandId);
          if (existing !== undefined) {
            return { threadId: existing, resumed: true } as ThreadLaunchService.ThreadLaunchResult;
          }
          threadCounter += 1;
          const threadId = ThreadId.make(`thread-${threadCounter}`);
          addThread(threadId, input.projectId);
          launchedThreads.set(input.commandId, threadId);
          return { threadId, resumed: false } as ThreadLaunchService.ThreadLaunchResult;
        }),
    }),
    threadManagement,
    Layer.succeed(SandboxActivity, {
      setThreadActive: () => {},
      recordRpc: () => {},
      snapshot: () => ({ busy: false, idleMs: 0 }),
      noteUserAction: () => {
        fake.sandboxActions += 1;
      },
    }),
  );
  const ctx = yield* Layer.build(
    HeadlessTurnRunner.layer.pipe(
      Layer.provide(
        Layer.succeed(
          FideCommercialTurnGate,
          delegatingGate(() => gates.commercial),
        ),
      ),
      Layer.provide(
        Layer.succeed(
          FideRemoteMcpTurnGate,
          delegatingGate(() => gates.remote),
        ),
      ),
      Layer.provideMerge(ClientAccessStore.layer),
      Layer.provide(FideDatabase.layerMemory),
      Layer.provideMerge(deps),
    ),
  );
  const store = Context.get(ctx, ClientAccessStore);
  const runner = Context.get(ctx, HeadlessTurnRunner);
  const { handler, dispose } = HttpRouter.toWebHandler(
    A2AServer.routeLayer.pipe(Layer.provide(Layer.succeedContext(ctx))),
  );
  yield* Effect.addFinalizer(() => Effect.promise(() => dispose()));

  const fetch = (path: string, init?: RequestInit) =>
    Effect.promise(() => handler(new Request(`http://localhost${path}`, init)));

  /**
   * Turns the project's A2A Agent Card on and returns a full-access A2A key for it; `overrides`
   * adjust the key.
   */
  const enable = (
    projectId: ProjectId = projectA,
    overrides?: Partial<FideCreateEnvironmentApiKeyInput>,
  ) =>
    Effect.gen(function* () {
      yield* store.configureA2ACard({
        projectId,
        enabled: true,
        title: "Taylor",
        description: "Plans trips.",
        requireAuthForCard: false,
      });
      return yield* store.createKey(
        makeKeyInput({
          name: `Caller-${projectId}`,
          scope: { kind: "projects", projectIds: [projectId] },
          protocols: ["a2a"],
          accessLevel: "full-access",
          ...overrides,
        }),
      );
    });

  let rpcId = 0;
  const rpc = (secret: string, method: string, params: unknown, projectId = projectA) => {
    rpcId += 1;
    return fetch(`/a2a/${projectId}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": secret, "a2a-version": "1.0" },
      body: JSON.stringify({ jsonrpc: "2.0", id: rpcId, method, params }),
    });
  };

  return { ctx, store, runner, fake, gates, fetch, enable, rpc, addThread };
});

export type A2ARuntime = Effect.Success<typeof makeA2ARuntime>;

export const runScoped = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Scope.Scope>) =>
  effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer));

export interface RpcBody {
  readonly id: unknown;
  readonly result?: unknown;
  readonly error?: {
    readonly code: number;
    readonly message: string;
    readonly data?: ReadonlyArray<{ readonly reason: string; readonly domain: string }>;
  };
}

export const readJson = (response: Response) =>
  Effect.promise(() => response.json() as Promise<RpcBody>);

const parseSseFrame = (frame: string): RpcBody | undefined => {
  const data = frame
    .split("\n")
    .filter((line) => line.startsWith("data: "))
    .map((line) => line.slice(6))
    .join("\n");
  return data === "" ? undefined : (JSON.parse(data) as RpcBody);
};

/** Reads SSE `data:` frames one at a time, so a test can act between frames. */
export const sseReader = (response: Response) => {
  if (response.body === null) throw new Error("Response has no body.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const pending: RpcBody[] = [];
  const next: Effect.Effect<RpcBody | undefined> = Effect.promise(async () => {
    while (pending.length === 0) {
      const chunk = await reader.read();
      if (chunk.done) return undefined;
      buffer += decoder.decode(chunk.value, { stream: true });
      let boundary = buffer.indexOf("\n\n");
      while (boundary !== -1) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const parsed = parseSseFrame(frame);
        if (parsed !== undefined) pending.push(parsed);
        boundary = buffer.indexOf("\n\n");
      }
    }
    return pending.shift();
  });
  const rest = Effect.gen(function* () {
    const frames: RpcBody[] = [];
    for (let frame = yield* next; frame !== undefined; frame = yield* next) frames.push(frame);
    return frames;
  });
  const cancel = Effect.promise(() => reader.cancel());
  return { next, rest, cancel };
};

export const readSse = (response: Response) => sseReader(response).rest;

/** The state a frame moves its task to, if it is a status update. */
export const statusStateOf = (frame: RpcBody | undefined): string | undefined => {
  const result = frame?.result;
  if (typeof result !== "object" || result === null || !("statusUpdate" in result)) {
    return undefined;
  }
  return (result as { statusUpdate: { status: { state: string } } }).statusUpdate.status.state;
};

export const toolCallOf = (artifact: {
  readonly parts: ReadonlyArray<{ readonly data?: unknown }>;
}) =>
  (
    artifact.parts[0]!.data as {
      readonly toolCall: { readonly state: string; readonly output?: unknown };
    }
  ).toolCall;

/** Each frame's single `StreamResponse` member name, or `error:<reason>` for an error frame. */
export const frameKinds = (frames: ReadonlyArray<RpcBody>): ReadonlyArray<string> =>
  frames.map((frame) =>
    frame.error !== undefined
      ? `error:${frame.error.data?.[0]?.reason ?? frame.error.code}`
      : Object.keys(frame.result as object)[0]!,
  );

export const sendParams = (
  text: string,
  options: {
    readonly messageId?: string;
    readonly contextId?: string;
    readonly taskId?: string;
    readonly metadata?: Record<string, unknown>;
    readonly configuration?: Record<string, unknown>;
  } = {},
) => ({
  message: {
    messageId: options.messageId ?? `msg-${text}`,
    role: "ROLE_USER",
    parts: [{ text }],
    ...(options.contextId === undefined ? {} : { contextId: options.contextId }),
    ...(options.taskId === undefined ? {} : { taskId: options.taskId }),
    ...(options.metadata === undefined ? {} : { metadata: options.metadata }),
  },
  ...(options.configuration === undefined ? {} : { configuration: options.configuration }),
});
