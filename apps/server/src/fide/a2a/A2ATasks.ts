/** `GetTask`, `ListTasks`, and `CancelTask` from a thread's stored runs. */
import { RunId, type ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { HttpServerResponse } from "effect/http";

// `../client/*` is reserved for forge UI entries by lint, so name the folder from `src/`.
import type { HeadlessHistoryTurn } from "../../fide/client/HeadlessStreamProjector.ts";
import { HeadlessTurnRunner } from "../../fide/client/HeadlessTurnRunner.ts";
import {
  A2A_ERROR_CODES,
  CancelTaskRequest,
  GetTaskRequest,
  ListTasksRequest,
  errorInfo,
  rpcErrorResponse,
  rpcResultResponse,
  type Artifact,
  type JsonRpcError,
  type ListTasksResponse,
  type Task,
} from "./A2AProtocol.ts";
import type { A2ACall } from "./A2AServer.ts";
import {
  contextNotFoundError,
  contextRpcError,
  decodeContextId,
  decodeTaskId,
  encodeTaskId,
  invalidParamsError,
  noteSandboxActivity,
  taskNotFoundError,
  taskRpcError,
  taskStateForRun,
  textArtifact,
  toolArtifact,
  userMessage,
  validHistoryLength,
  withHistoryLength,
} from "./A2AStreamAdapter.ts";

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 100;

const decodeGetTaskRequest = Schema.decodeUnknownOption(GetTaskRequest);
const decodeListTasksRequest = Schema.decodeUnknownOption(ListTasksRequest);
const decodeCancelTaskRequest = Schema.decodeUnknownOption(CancelTaskRequest);

/** When the task last changed: its end, or its request while it has not ended. */
const updatedAt = (turn: HeadlessHistoryTurn): string => turn.completedAt ?? turn.requestedAt;

/** The same artifacts a stream of this task produced, with text chunks joined into one part. */
export const taskFromTurn = (
  threadId: ThreadId,
  turn: HeadlessHistoryTurn,
  options: { readonly includeArtifacts: boolean; readonly historyLength: number | undefined },
): Task => {
  const taskId = encodeTaskId({ threadId, runId: RunId.make(turn.runId) });
  const artifacts: ReadonlyArray<Artifact> = turn.items.map((item) =>
    item.kind === "text" ? textArtifact(item.id, item.text) : toolArtifact(item.id, item.toolCall),
  );
  const task: Task = {
    id: taskId,
    contextId: threadId,
    status: { state: taskStateForRun(turn.status), timestamp: updatedAt(turn) },
    ...(options.includeArtifacts ? { artifacts } : {}),
    history: [
      userMessage({
        taskId,
        contextId: threadId,
        messageId: turn.userMessageId,
        text: turn.userText,
      }),
    ],
  };
  return withHistoryLength(task, options.historyLength);
};

const respond = <A>(
  call: A2ACall,
  handler: Effect.Effect<A, JsonRpcError, HeadlessTurnRunner>,
): Effect.Effect<HttpServerResponse.HttpServerResponse, never, HeadlessTurnRunner> =>
  handler.pipe(
    Effect.map((result) => rpcResultResponse(call.id, result)),
    Effect.catch((error) => Effect.succeed(rpcErrorResponse(call.id, error))),
  );

const loadTask = Effect.fn("A2ATasks.loadTask")(function* (
  call: A2ACall,
  id: string,
  options: { readonly includeArtifacts: boolean; readonly historyLength: number | undefined },
) {
  const ref = decodeTaskId(id);
  if (Option.isNone(ref)) return yield* Effect.fail(taskNotFoundError);
  const runner = yield* HeadlessTurnRunner;
  const turns = yield* runner
    .getHistory({
      projectId: call.projectId,
      threadId: ref.value.threadId,
      includeOmittedToolOutputs: options.includeArtifacts,
      threadVisibility: call.caller.threadVisibility,
      credentialId: call.caller.credentialId,
    })
    .pipe(Effect.mapError(taskRpcError));
  const turn = turns.find((candidate) => candidate.runId === ref.value.runId);
  if (turn === undefined) return yield* Effect.fail(taskNotFoundError);
  return taskFromTurn(ref.value.threadId, turn, options);
});

/** `GetTask`: one task with its artifacts. */
export const getTask = (call: A2ACall) =>
  respond(
    call,
    Effect.gen(function* () {
      const decoded = decodeGetTaskRequest(call.params);
      if (Option.isNone(decoded)) {
        return yield* Effect.fail(invalidParamsError("params must be a GetTaskRequest."));
      }
      if (!validHistoryLength(decoded.value.historyLength)) {
        return yield* Effect.fail(
          invalidParamsError("historyLength must be a non-negative integer."),
        );
      }
      return yield* loadTask(call, decoded.value.id, {
        includeArtifacts: true,
        historyLength: decoded.value.historyLength,
      });
    }),
  );

interface PageCursor {
  readonly updatedAt: string;
  readonly position: number;
}

const PageCursorSchema = Schema.Tuple([Schema.String, Schema.Number]);
const decodePageCursorPayload = Schema.decodeUnknownOption(PageCursorSchema);

const encodePageToken = (cursor: PageCursor): string =>
  Buffer.from(JSON.stringify([cursor.updatedAt, cursor.position]), "utf8").toString("base64url");

const decodePageToken = (token: string): Option.Option<PageCursor> => {
  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(token, "base64url").toString());
  } catch {
    return Option.none();
  }
  return decodePageCursorPayload(payload).pipe(
    Option.map(([cursorUpdatedAt, position]) => ({ updatedAt: cursorUpdatedAt, position })),
  );
};

/** Newest update first; equal timestamps fall back to run order, so pages stay stable. */
const compareNewestFirst = (a: PageCursor, b: PageCursor): number => {
  const timestampOrder = Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
  return timestampOrder === 0 ? b.position - a.position : timestampOrder;
};

/** `ListTasks`: one context's tasks by last update, newest first, with cursor pages. */
export const listTasks = (call: A2ACall) =>
  respond(
    call,
    Effect.gen(function* () {
      const decoded = decodeListTasksRequest(call.params ?? {});
      if (Option.isNone(decoded)) {
        return yield* Effect.fail(invalidParamsError("params must be a ListTasksRequest."));
      }
      const request = decoded.value;
      if (request.contextId === undefined) {
        return yield* Effect.fail(
          invalidParamsError("contextId is required; this server lists one context at a time."),
        );
      }
      const contextId = decodeContextId(request.contextId);
      if (Option.isNone(contextId)) {
        return yield* Effect.fail(contextNotFoundError);
      }
      const pageSize = request.pageSize ?? DEFAULT_PAGE_SIZE;
      if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > MAX_PAGE_SIZE) {
        return yield* Effect.fail(
          invalidParamsError(`pageSize must be an integer from 1 to ${MAX_PAGE_SIZE}.`),
        );
      }
      if (!validHistoryLength(request.historyLength)) {
        return yield* Effect.fail(
          invalidParamsError("historyLength must be a non-negative integer."),
        );
      }
      const after =
        request.statusTimestampAfter === undefined
          ? undefined
          : Date.parse(request.statusTimestampAfter);
      if (after !== undefined && Number.isNaN(after)) {
        return yield* Effect.fail(
          invalidParamsError("statusTimestampAfter must be an RFC 3339 timestamp."),
        );
      }
      let cursor: PageCursor | undefined;
      if (request.pageToken !== undefined && request.pageToken !== "") {
        const parsed = decodePageToken(request.pageToken);
        if (Option.isNone(parsed)) {
          return yield* Effect.fail(invalidParamsError("pageToken is not valid."));
        }
        cursor = parsed.value;
      }

      const includeArtifacts = request.includeArtifacts === true;
      const runner = yield* HeadlessTurnRunner;
      const turns = yield* runner
        .getHistory({
          projectId: call.projectId,
          threadId: contextId.value,
          includeOmittedToolOutputs: includeArtifacts,
          threadVisibility: call.caller.threadVisibility,
          credentialId: call.caller.credentialId,
        })
        .pipe(Effect.mapError(contextRpcError));

      const matching = turns
        .map((turn, position) => ({ turn, cursor: { updatedAt: updatedAt(turn), position } }))
        .filter(
          ({ turn, cursor: key }) =>
            (request.status === undefined || taskStateForRun(turn.status) === request.status) &&
            (after === undefined || Date.parse(key.updatedAt) > after),
        )
        .toSorted((a, b) => compareNewestFirst(a.cursor, b.cursor));
      const remaining =
        cursor === undefined
          ? matching
          : matching.filter(({ cursor: key }) => compareNewestFirst(cursor, key) < 0);
      const page = remaining.slice(0, pageSize);
      const last = page.at(-1);
      const response: ListTasksResponse = {
        tasks: page.map(({ turn }) =>
          taskFromTurn(contextId.value, turn, {
            includeArtifacts,
            historyLength: request.historyLength,
          }),
        ),
        nextPageToken:
          remaining.length > pageSize && last !== undefined ? encodePageToken(last.cursor) : "",
        pageSize,
        totalSize: matching.length,
      };
      return response;
    }),
  );

const taskNotCancelableError: JsonRpcError = {
  code: A2A_ERROR_CODES.taskNotCancelable,
  message: "The task has already finished.",
  data: [errorInfo({ reason: "TASK_NOT_CANCELABLE", domain: "a2a-protocol.org" })],
};

/**
 * `CancelTask`: interrupts only this task's run, waits briefly for it to settle, and returns its
 * actual state. A canceled task cancels again idempotently; a finished one is not cancelable.
 */
export const cancelTask = (call: A2ACall) =>
  respond(
    call,
    Effect.gen(function* () {
      const decoded = decodeCancelTaskRequest(call.params);
      if (Option.isNone(decoded)) {
        return yield* Effect.fail(invalidParamsError("params must be a CancelTaskRequest."));
      }
      const ref = decodeTaskId(decoded.value.id);
      if (Option.isNone(ref)) return yield* Effect.fail(taskNotFoundError);
      const runner = yield* HeadlessTurnRunner;
      const cancelled = yield* runner
        .cancelRun({
          projectId: call.projectId,
          threadId: ref.value.threadId,
          runId: ref.value.runId,
          callerAccess: call.caller.accessLevel,
          threadVisibility: call.caller.threadVisibility,
          credentialId: call.caller.credentialId,
        })
        .pipe(Effect.mapError(taskRpcError));
      if (cancelled.status === "completed" || cancelled.status === "failed") {
        return yield* Effect.fail(taskNotCancelableError);
      }
      yield* noteSandboxActivity;
      return yield* loadTask(call, decoded.value.id, {
        includeArtifacts: true,
        historyLength: undefined,
      });
    }),
  );
