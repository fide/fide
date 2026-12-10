/**
 * `SendMessage`, `SendStreamingMessage`, and `SubscribeToTask` over `HeadlessTurnRunner`: one
 * Fide run is one A2A task, and each turn item is one artifact.
 */
import { AuthSessionId, RunId, ThreadId, type OrchestrationV2Run } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import type { HttpServerResponse } from "effect/http";

import * as SessionStore from "../../auth/SessionStore.ts";
import { eventStreamResponse } from "../../eventStreamResponse.ts";
// `../client/*` is reserved for forge UI entries by lint, so name the folder from `src/`.
import { ClientAccessStore } from "../../fide/client/ClientAccessStore.ts";
import { ExternalTurnRegistry } from "../../fide/client/ExternalTurnRegistry.ts";
import type {
  HeadlessStreamEvent,
  HeadlessToolCall,
} from "../../fide/client/HeadlessStreamProjector.ts";
import { HeadlessTurnError, HeadlessTurnRunner } from "../../fide/client/HeadlessTurnRunner.ts";
import { SandboxActivity } from "../SandboxActivity.ts";
import {
  A2A_ERROR_CODES,
  SendMessageRequest,
  SubscribeToTaskRequest,
  errorInfo,
  jsonRpcError,
  jsonRpcResult,
  rpcErrorResponse,
  rpcResultResponse,
  type Artifact,
  type JsonRpcError,
  type Message,
  type StreamResponse,
  type Task,
  type TaskState,
} from "./A2AProtocol.ts";
import type { A2ACall } from "./A2AServer.ts";

/** Task requests carry no `contextId`, and Fide finds runs through their thread. */
export interface A2ATaskRef {
  readonly threadId: ThreadId;
  readonly runId: RunId;
}

const TASK_ID_PREFIX = "t1.";
const TaskIdPayload = Schema.Tuple([ThreadId, RunId]);
const decodeTaskIdPayload = Schema.decodeUnknownOption(TaskIdPayload);

export const encodeTaskId = (ref: A2ATaskRef): string =>
  `${TASK_ID_PREFIX}${Buffer.from(JSON.stringify([ref.threadId, ref.runId]), "utf8").toString("base64url")}`;

export const decodeTaskId = (id: string): Option.Option<A2ATaskRef> => {
  if (!id.startsWith(TASK_ID_PREFIX)) return Option.none();
  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(id.slice(TASK_ID_PREFIX.length), "base64url").toString());
  } catch {
    return Option.none();
  }
  return decodeTaskIdPayload(payload).pipe(
    Option.map(([threadId, runId]) => ({ threadId, runId })),
  );
};

export const decodeContextId = Schema.decodeUnknownOption(ThreadId);

export const taskNotFoundError: JsonRpcError = {
  code: A2A_ERROR_CODES.taskNotFound,
  message: "Task was not found.",
  data: [errorInfo({ reason: "TASK_NOT_FOUND", domain: "a2a-protocol.org" })],
};

export const invalidParamsError = (message: string): JsonRpcError => ({
  code: A2A_ERROR_CODES.invalidParams,
  message,
});

export const contextNotFoundError: JsonRpcError = {
  code: A2A_ERROR_CODES.invalidParams,
  message: "Context was not found in this project; start a new conversation without contextId.",
  data: [errorInfo({ reason: "CONTEXT_NOT_FOUND" })],
};

const streamLostError: JsonRpcError = {
  code: A2A_ERROR_CODES.internalError,
  message: "Lost the task's live updates. It may still be running; resubscribe or call GetTask.",
  data: [errorInfo({ reason: "STREAM_FAILED" })],
};

const accessRevokedError: JsonRpcError = {
  code: A2A_ERROR_CODES.internalError,
  message: "Access to this A2A endpoint ended while the request was open.",
  data: [errorInfo({ reason: "ACCESS_REVOKED" })],
};

/** `HeadlessTurnError` messages are written for callers, so they carry no host detail. */
const runnerError = (error: HeadlessTurnError): JsonRpcError => {
  switch (error.code) {
    case "THREAD_BUSY":
      return {
        code: A2A_ERROR_CODES.unsupportedOperation,
        message: "Another task is still running in this context.",
        data: [errorInfo({ reason: "CONTEXT_BUSY" })],
      };
    case "NO_ACTIVE_RUN":
      return {
        code: A2A_ERROR_CODES.unsupportedOperation,
        message: "The task has already ended.",
        data: [errorInfo({ reason: "TASK_TERMINAL" })],
      };
    case "ACCESS_DENIED":
      return {
        code: A2A_ERROR_CODES.unsupportedOperation,
        message: error.message,
        data: [errorInfo({ reason: "ACCESS_DENIED" })],
      };
    case "PERSONAL_OAUTH_CONCURRENCY_LIMIT":
      return {
        code: A2A_ERROR_CODES.unsupportedOperation,
        message: error.message,
        data: [errorInfo({ reason: "PERSONAL_OAUTH_CONCURRENCY_LIMIT" })],
      };
    case "PROVIDER_NOT_ALLOWED":
      return {
        code: A2A_ERROR_CODES.unsupportedOperation,
        message: error.message,
        data: [errorInfo({ reason: "PROVIDER_NOT_ALLOWED" })],
      };
    case "THREAD_NOT_FOUND":
    case "RUN_NOT_FOUND":
      return taskNotFoundError;
    case "PROJECT_NOT_FOUND":
    case "MODEL_NOT_CONFIGURED":
    case "RUNTIME_MODE_UNSUPPORTED":
    case "TURN_FAILED":
      return {
        code: A2A_ERROR_CODES.internalError,
        message: error.message,
        data: [errorInfo({ reason: error.code })],
      };
  }
};

/** For requests that name a context: an unknown thread is a stale `contextId`. */
export const contextRpcError = (error: HeadlessTurnError): JsonRpcError =>
  error.code === "THREAD_NOT_FOUND" ? contextNotFoundError : runnerError(error);

/** For requests that name a task: an unknown or other-project thread hides the task. */
export const taskRpcError = runnerError;

export const taskStateForRun = (status: OrchestrationV2Run["status"]): TaskState => {
  switch (status) {
    case "preparing":
    case "queued":
      return "TASK_STATE_SUBMITTED";
    case "starting":
    case "running":
    // The runner interrupts a waiting run, so it never asks the caller for input.
    case "waiting":
      return "TASK_STATE_WORKING";
    case "completed":
      return "TASK_STATE_COMPLETED";
    case "failed":
      return "TASK_STATE_FAILED";
    case "interrupted":
    case "cancelled":
    case "rolled_back":
      return "TASK_STATE_CANCELED";
  }
};

export const isTerminalTaskState = (state: TaskState): boolean =>
  state === "TASK_STATE_COMPLETED" ||
  state === "TASK_STATE_FAILED" ||
  state === "TASK_STATE_CANCELED" ||
  state === "TASK_STATE_REJECTED";

export const textArtifact = (itemId: string, text: string): Artifact => ({
  artifactId: itemId,
  parts: [{ text }],
});

export const toolArtifact = (itemId: string, toolCall: HeadlessToolCall): Artifact => ({
  artifactId: itemId,
  name: toolCall.name,
  parts: [{ data: { toolCall } }],
});

export const userMessage = (input: {
  readonly taskId: string;
  readonly contextId: string;
  readonly messageId: string;
  readonly text: string;
}): Message => ({
  messageId: input.messageId,
  contextId: input.contextId,
  taskId: input.taskId,
  role: "ROLE_USER",
  parts: [{ text: input.text }],
});

/** `historyLength` 0 omits history; absent keeps all of it. */
export const withHistoryLength = (task: Task, historyLength: number | undefined): Task => {
  if (historyLength === undefined || task.history === undefined) return task;
  const { history, ...rest } = task;
  return historyLength === 0 ? rest : { ...rest, history: history.slice(-historyLength) };
};

export const validHistoryLength = (value: number | undefined): boolean =>
  value === undefined || (Number.isInteger(value) && value >= 0);

/** One SSE frame before it is wrapped in a JSON-RPC response. */
export type A2AStreamItem = { readonly result: StreamResponse } | { readonly error: JsonRpcError };

const isClosingItem = (item: A2AStreamItem): boolean =>
  "error" in item ||
  ("statusUpdate" in item.result && isTerminalTaskState(item.result.statusUpdate.status.state));

/**
 * Translates one run's `HeadlessStreamEvent`s into A2A frames. Text arrives as new chunks with
 * `append: true` after the chunk that introduced the artifact; each tool-call state is a full
 * snapshot with `append: false`.
 */
export const createA2AStreamTranslator = (input: {
  readonly taskId: string;
  readonly contextId: string;
  readonly state: TaskState;
}) => {
  const { taskId, contextId } = input;
  let state = input.state;
  const openedArtifacts = new Set<string>();

  const statusTo = (next: TaskState, message?: Message): ReadonlyArray<A2AStreamItem> => {
    if (next === state && message === undefined) return [];
    state = next;
    return [
      {
        result: {
          statusUpdate: {
            taskId,
            contextId,
            status: { state: next, ...(message === undefined ? {} : { message }) },
          },
        },
      },
    ];
  };

  const artifactUpdate = (artifact: Artifact, append: boolean): A2AStreamItem => ({
    result: { artifactUpdate: { taskId, contextId, artifact, append } },
  });

  return (event: HeadlessStreamEvent): ReadonlyArray<A2AStreamItem> => {
    switch (event.type) {
      // The runner sends this as soon as it attaches; a queued run has not started work yet.
      case "run.started":
        return [];
      case "text.delta": {
        const append = openedArtifacts.has(event.itemId);
        openedArtifacts.add(event.itemId);
        return [
          ...statusTo("TASK_STATE_WORKING"),
          artifactUpdate(textArtifact(event.itemId, event.delta), append),
        ];
      }
      case "tool.updated":
        return [
          ...statusTo("TASK_STATE_WORKING"),
          artifactUpdate(toolArtifact(event.itemId, event.toolCall), false),
        ];
      case "run.completed":
        return statusTo("TASK_STATE_COMPLETED");
      case "run.cancelled":
        return statusTo("TASK_STATE_CANCELED");
      case "run.failed":
        // The run itself may still be going; only this view of it was lost.
        if (event.code === "STREAM_FAILED") return [{ error: streamLostError }];
        return statusTo("TASK_STATE_FAILED", {
          messageId: `${taskId}:status`,
          contextId,
          taskId,
          role: "ROLE_AGENT",
          parts: [{ text: event.message }],
          metadata: { code: event.code },
        });
    }
  };
};

/** Folds a stream frame into a task, joining appended text chunks into one part. */
export const applyStreamResponse = (task: Task, response: StreamResponse): Task => {
  if ("task" in response) return response.task;
  if ("statusUpdate" in response) return { ...task, status: response.statusUpdate.status };
  if (!("artifactUpdate" in response)) return task;
  const { artifact, append } = response.artifactUpdate;
  const artifacts = task.artifacts ?? [];
  const index = artifacts.findIndex((existing) => existing.artifactId === artifact.artifactId);
  if (index === -1) return { ...task, artifacts: [...artifacts, artifact] };
  const existing = artifacts[index]!;
  const next: Artifact =
    append === true
      ? {
          ...existing,
          parts: [
            {
              text: [...existing.parts, ...artifact.parts].map((part) => part.text ?? "").join(""),
            },
          ],
        }
      : artifact;
  return { ...task, artifacts: artifacts.map((item, i) => (i === index ? next : item)) };
};

const decodeSendMessageRequest = Schema.decodeUnknownOption(SendMessageRequest);
const decodeSubscribeToTaskRequest = Schema.decodeUnknownOption(SubscribeToTaskRequest);

export const noteSandboxActivity = Effect.gen(function* () {
  const activity = yield* Effect.serviceOption(SandboxActivity);
  if (Option.isSome(activity)) activity.value.noteUserAction();
});

/** Resolves once this key, OAuth session, or the project's A2A Agent Card loses access. */
const watchRevocation = Effect.fn("A2AStreamAdapter.watchRevocation")(function* (call: A2ACall) {
  const store = yield* ClientAccessStore;
  const sessions = yield* Effect.serviceOption(SessionStore.SessionStore);
  const turnRegistry = yield* Effect.serviceOption(ExternalTurnRegistry);
  const revoked = yield* Deferred.make<void>();
  const runFork = Effect.runForkWith(yield* Effect.context<never>());
  const unsubscribeStore = store.onAccessRevoked((event) => {
    if (
      (event.kind === "a2a-disabled" && event.projectId === call.projectId) ||
      (event.kind === "key-revoked" &&
        call.caller.kind === "key" &&
        event.keyId === call.caller.key.id)
    ) {
      Deferred.doneUnsafe(revoked, Effect.void);
    }
  });
  let sessionWatcher: Fiber.Fiber<void, never> | undefined;
  if (call.caller.kind === "oauth" && Option.isSome(sessions)) {
    const sessionId = call.caller.sessionId;
    const credentialId = call.caller.credentialId;
    sessionWatcher = yield* Effect.forkDetach(
      sessions.value.awaitInvalidation(AuthSessionId.make(sessionId)).pipe(
        Effect.ignore,
        Effect.tap(() =>
          Option.isSome(turnRegistry)
            ? turnRegistry.value.interruptForCredential(credentialId)
            : Effect.void,
        ),
        Effect.tap(() => Effect.sync(() => Deferred.doneUnsafe(revoked, Effect.void))),
      ),
    );
  }
  const unsubscribe = () => {
    unsubscribeStore();
    if (sessionWatcher !== undefined) {
      runFork(Fiber.interrupt(sessionWatcher));
    }
  };
  return { revoked, unsubscribe };
});

const revocableEventStream = Effect.fn("A2AStreamAdapter.revocableEventStream")(function* (
  call: A2ACall,
  items: Stream.Stream<A2AStreamItem>,
) {
  const { revoked, unsubscribe } = yield* watchRevocation(call);
  const stream = items.pipe(
    Stream.takeUntil(isClosingItem),
    Stream.interruptWhen(Deferred.await(revoked)),
    Stream.ensuring(Effect.sync(unsubscribe)),
  );
  return eventStreamResponse(stream, (item) =>
    Effect.succeed(
      JSON.stringify(
        "error" in item ? jsonRpcError(call.id, item.error) : jsonRpcResult(call.id, item.result),
      ),
    ),
  );
});

interface PreparedSend {
  readonly contextId: ThreadId | undefined;
  readonly messageId: string;
  readonly text: string;
  readonly metadata: Readonly<Record<string, unknown>> | undefined;
  readonly historyLength: number | undefined;
  readonly returnImmediately: boolean;
}

const prepareSend = Effect.fn("A2AStreamAdapter.prepareSend")(function* (call: A2ACall) {
  const decoded = decodeSendMessageRequest(call.params);
  if (Option.isNone(decoded)) {
    return yield* Effect.fail(invalidParamsError("params must be a SendMessageRequest."));
  }
  const { message, configuration } = decoded.value;
  if (message.role !== "ROLE_USER") {
    return yield* Effect.fail(invalidParamsError("message.role must be ROLE_USER."));
  }
  if (message.messageId.trim() === "") {
    return yield* Effect.fail(invalidParamsError("message.messageId is required."));
  }
  if (message.parts.some((part) => part.text === undefined)) {
    return yield* Effect.fail<JsonRpcError>({
      code: A2A_ERROR_CODES.contentTypeNotSupported,
      message: "Only text parts are supported.",
    });
  }
  const text = message.parts.map((part) => part.text ?? "").join("\n");
  if (text.trim() === "") {
    return yield* Effect.fail(invalidParamsError("message must contain text."));
  }
  if (!validHistoryLength(configuration?.historyLength)) {
    return yield* Effect.fail(
      invalidParamsError("configuration.historyLength must be a non-negative integer."),
    );
  }
  let contextId: ThreadId | undefined;
  if (message.contextId !== undefined) {
    const parsed = decodeContextId(message.contextId);
    if (Option.isNone(parsed)) return yield* Effect.fail(contextNotFoundError);
    contextId = parsed.value;
  }
  if (message.taskId !== undefined) {
    return yield* rejectTaskReference(call, message.taskId, contextId);
  }
  const prepared: PreparedSend = {
    contextId,
    messageId: message.messageId,
    text,
    metadata: message.metadata,
    historyLength: configuration?.historyLength,
    returnImmediately: configuration?.returnImmediately === true,
  };
  return prepared;
});

/**
 * Each message starts a new task, and Fide never pauses a task for input, so a message naming
 * an existing task is unsupported; an unknown task is reported as such first.
 */
const rejectTaskReference = Effect.fn("A2AStreamAdapter.rejectTaskReference")(function* (
  call: A2ACall,
  taskId: string,
  contextId: ThreadId | undefined,
) {
  const ref = decodeTaskId(taskId);
  if (Option.isNone(ref)) return yield* Effect.fail(taskNotFoundError);
  if (contextId !== undefined && contextId !== ref.value.threadId) {
    return yield* Effect.fail(invalidParamsError("message.taskId belongs to another context."));
  }
  const runner = yield* HeadlessTurnRunner;
  const turns = yield* runner
    .getHistory({
      projectId: call.projectId,
      threadId: ref.value.threadId,
      includeOmittedToolOutputs: false,
      threadVisibility: call.caller.threadVisibility,
      credentialId: call.caller.credentialId,
    })
    .pipe(Effect.mapError(taskRpcError));
  if (!turns.some((turn) => turn.runId === ref.value.runId)) {
    return yield* Effect.fail(taskNotFoundError);
  }
  return yield* Effect.fail<JsonRpcError>({
    code: A2A_ERROR_CODES.unsupportedOperation,
    message: "Each message starts a new task; send it with contextId and without taskId.",
    data: [errorInfo({ reason: "TASK_INPUT_NOT_ACCEPTED" })],
  });
});

/** Dispatches the turn, launching a thread keyed by `messageId` so a retried first send dedupes. */
const dispatchSend = Effect.fn("A2AStreamAdapter.dispatchSend")(function* (
  call: A2ACall,
  send: PreparedSend,
) {
  const runner = yield* HeadlessTurnRunner;
  const threadId =
    send.contextId ??
    (yield* runner
      .ensureThread({
        projectId: call.projectId,
        idempotencyKey: send.messageId,
        callerAccess: call.caller.accessLevel,
        modelSelection: call.caller.modelSelection,
        threadVisibility: call.caller.threadVisibility,
        credentialId: call.caller.credentialId,
        requireCommercial: call.caller.kind === "key",
      })
      .pipe(Effect.mapError(contextRpcError)));
  const dispatched = yield* runner
    .dispatchTurn({
      projectId: call.projectId,
      threadId,
      text: send.text,
      messageId: send.messageId,
      metadata: send.metadata,
      callerAccess: call.caller.accessLevel,
      turnLimitSeconds: call.caller.turnLimitSeconds,
      threadVisibility: call.caller.threadVisibility,
      credentialId: call.caller.credentialId,
      requireCommercial: call.caller.kind === "key",
    })
    .pipe(Effect.mapError(contextRpcError));
  yield* noteSandboxActivity;
  const taskId = encodeTaskId({ threadId, runId: dispatched.runId });
  const task: Task = {
    id: taskId,
    contextId: threadId,
    status: { state: "TASK_STATE_SUBMITTED" },
    history: [
      userMessage({ taskId, contextId: threadId, messageId: send.messageId, text: send.text }),
    ],
  };
  const events = runner.streamRun({
    projectId: call.projectId,
    threadId,
    runId: dispatched.runId,
    afterSequence: dispatched.afterSequence,
    turnLimitSeconds: dispatched.turnLimitSeconds,
  });
  return { task, events };
});

const translatedItems = (task: Task, events: Stream.Stream<HeadlessStreamEvent>) => {
  const translate = createA2AStreamTranslator({
    taskId: task.id,
    contextId: task.contextId,
    state: task.status.state,
  });
  return events.pipe(Stream.map(translate), Stream.flattenIterable);
};

const respondWithErrors = (
  call: A2ACall,
  handler: Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    JsonRpcError,
    HeadlessTurnRunner | ClientAccessStore
  >,
) => handler.pipe(Effect.catch((error) => Effect.succeed(rpcErrorResponse(call.id, error))));

/** `SendStreamingMessage`: the task first, then its artifact and status updates until it ends. */
export const sendStreamingMessage = (call: A2ACall) =>
  respondWithErrors(
    call,
    Effect.gen(function* () {
      const send = yield* prepareSend(call);
      const { task, events } = yield* dispatchSend(call, send);
      const first: A2AStreamItem = {
        result: { task: withHistoryLength(task, send.historyLength) },
      };
      return yield* revocableEventStream(
        call,
        Stream.concat(Stream.make(first), translatedItems(task, events)),
      );
    }),
  );

/** `SendMessage`: blocks until the task ends unless `returnImmediately` is set. */
export const sendMessage = (call: A2ACall) =>
  respondWithErrors(
    call,
    Effect.gen(function* () {
      const send = yield* prepareSend(call);
      const { task, events } = yield* dispatchSend(call, send);
      if (send.returnImmediately) {
        return rpcResultResponse(call.id, { task: withHistoryLength(task, send.historyLength) });
      }
      const { revoked, unsubscribe } = yield* watchRevocation(call);
      const outcome = yield* translatedItems(task, events).pipe(
        Stream.takeUntil(isClosingItem),
        Stream.interruptWhen(Deferred.await(revoked)),
        Stream.runFold(
          () => ({ task, error: undefined as JsonRpcError | undefined }),
          (acc, item) =>
            "error" in item
              ? { ...acc, error: item.error }
              : { ...acc, task: applyStreamResponse(acc.task, item.result) },
        ),
        Effect.ensuring(Effect.sync(unsubscribe)),
      );
      if (Deferred.isDoneUnsafe(revoked)) return yield* Effect.fail(accessRevokedError);
      if (outcome.error !== undefined) return yield* Effect.fail(outcome.error);
      if (!isTerminalTaskState(outcome.task.status.state)) {
        return yield* Effect.fail(streamLostError);
      }
      return rpcResultResponse(call.id, {
        task: withHistoryLength(outcome.task, send.historyLength),
      });
    }),
  );

/**
 * `SubscribeToTask`: the task's current state first, then a replay of its updates so far and
 * live updates until it ends. Only that task's own run is attached, never a later one.
 */
export const subscribeToTask = (call: A2ACall) =>
  respondWithErrors(
    call,
    Effect.gen(function* () {
      const decoded = decodeSubscribeToTaskRequest(call.params);
      if (Option.isNone(decoded)) {
        return yield* Effect.fail(invalidParamsError("params must be a SubscribeToTaskRequest."));
      }
      const ref = decodeTaskId(decoded.value.id);
      if (Option.isNone(ref)) return yield* Effect.fail(taskNotFoundError);
      const runner = yield* HeadlessTurnRunner;
      const active = yield* runner
        .subscribeActiveRun({
          projectId: call.projectId,
          threadId: ref.value.threadId,
          runId: ref.value.runId,
          turnLimitSeconds: call.caller.turnLimitSeconds,
          threadVisibility: call.caller.threadVisibility,
          credentialId: call.caller.credentialId,
        })
        .pipe(Effect.mapError(taskRpcError));
      // Artifacts arrive in the replay that follows, so the snapshot does not repeat them.
      const task: Task = {
        id: decoded.value.id,
        contextId: ref.value.threadId,
        status: { state: taskStateForRun(active.status) },
      };
      const first: A2AStreamItem = { result: { task } };
      return yield* revocableEventStream(
        call,
        Stream.concat(Stream.make(first), translatedItems(task, active.stream)),
      );
    }),
  );
