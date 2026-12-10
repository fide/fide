import { assert, describe, it } from "@effect/vitest";
import { RunId, ThreadId, TurnItemId, type OrchestrationV2TurnItem } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type { ListTasksResponse, StreamResponse, Task } from "./A2AProtocol.ts";
import { applyStreamResponse, decodeTaskId, encodeTaskId } from "./A2AStreamAdapter.ts";
import {
  makeA2ARuntime,
  projectB,
  readJson,
  readSse,
  replyAndComplete,
  runScoped,
  sendParams,
  sseReader,
  statusStateOf,
  toolCallOf,
  type A2ARuntime,
  type RpcBody,
} from "./A2ATestRuntime.testkit.ts";

const taskOf = (body: RpcBody): Task => {
  assert.isUndefined(body.error, JSON.stringify(body.error));
  return (body.result as { task?: Task }).task ?? (body.result as Task);
};

const listOf = (body: RpcBody): ListTasksResponse => {
  assert.isUndefined(body.error, JSON.stringify(body.error));
  return body.result as ListTasksResponse;
};

/** Sends completed turns in one context, a second apart unless they share an instant. */
const seedContext = (runtime: A2ARuntime, secret: string, count: number, sameTime = false) =>
  Effect.gen(function* () {
    runtime.fake.onSend = replyAndComplete(runtime.fake);
    let second = 0;
    runtime.fake.now = () =>
      sameTime
        ? `2026-12-03T20:00:00${second % 2 === 0 ? "Z" : ".000Z"}`
        : `2026-12-03T20:00:${String(second).padStart(2, "0")}.000Z`;
    const tasks: Task[] = [];
    for (let i = 1; i <= count; i++) {
      second += 1;
      const contextId = tasks[0]?.contextId;
      tasks.push(
        taskOf(
          yield* readJson(
            yield* runtime.rpc(
              secret,
              "SendMessage",
              sendParams(`turn ${i}`, contextId === undefined ? {} : { contextId }),
            ),
          ),
        ),
      );
    }
    return tasks;
  });

describe("GetTask and ListTasks", () => {
  it.live("returns the same task the stream produced", () =>
    runScoped(
      Effect.gen(function* () {
        const { enable, rpc, fake } = yield* makeA2ARuntime;
        const { secret } = yield* enable();
        fake.onSend = replyAndComplete(fake);
        const frames = yield* readSse(yield* rpc(secret, "SendStreamingMessage", sendParams("hi")));
        const streamed = frames
          .map((frame) => frame.result as StreamResponse)
          .reduce(applyStreamResponse, taskOf(frames[0]!));
        const stored = taskOf(yield* readJson(yield* rpc(secret, "GetTask", { id: streamed.id })));
        assert.strictEqual(stored.id, streamed.id);
        assert.strictEqual(stored.contextId, streamed.contextId);
        assert.strictEqual(stored.status.state, "TASK_STATE_COMPLETED");
        assert.strictEqual(streamed.status.state, "TASK_STATE_COMPLETED");
        assert.deepStrictEqual(stored.artifacts, streamed.artifacts);
        assert.deepStrictEqual(stored.history, streamed.history);

        const short = taskOf(
          yield* readJson(yield* rpc(secret, "GetTask", { id: streamed.id, historyLength: 0 })),
        );
        assert.isUndefined(short.history);
      }),
    ),
  );

  it.live("lists one context newest first, in stable pages, artifacts only on request", () =>
    runScoped(
      Effect.gen(function* () {
        const runtime = yield* makeA2ARuntime;
        const { secret } = yield* runtime.enable();
        const tasks = yield* seedContext(runtime, secret, 3);
        const contextId = tasks[0]!.contextId;

        const all = listOf(yield* readJson(yield* runtime.rpc(secret, "ListTasks", { contextId })));
        assert.deepStrictEqual(
          all.tasks.map((task) => task.id),
          tasks.map((task) => task.id).toReversed(),
        );
        assert.strictEqual(all.nextPageToken, "");
        assert.strictEqual(all.pageSize, 50);
        assert.strictEqual(all.totalSize, 3);
        assert.isTrue(all.tasks.every((task) => task.artifacts === undefined));
        assert.deepStrictEqual(all.tasks[0]?.history?.[0]?.parts, [{ text: "turn 3" }]);

        const withArtifacts = listOf(
          yield* readJson(
            yield* runtime.rpc(secret, "ListTasks", {
              contextId,
              includeArtifacts: true,
              historyLength: 0,
            }),
          ),
        );
        assert.deepStrictEqual(
          withArtifacts.tasks.map((task) => task.artifacts?.map((a) => a.artifactId)),
          [
            ["run-3-text", "run-3-tool"],
            ["run-2-text", "run-2-tool"],
            ["run-1-text", "run-1-tool"],
          ],
        );
        assert.isTrue(withArtifacts.tasks.every((task) => task.history === undefined));
      }),
    ),
  );

  it.live("pages stably when timestamps spell the same instant differently", () =>
    runScoped(
      Effect.gen(function* () {
        const runtime = yield* makeA2ARuntime;
        const { secret } = yield* runtime.enable();
        const tasks = yield* seedContext(runtime, secret, 5, true);
        const contextId = tasks[0]!.contextId;
        const page = (pageToken?: string) =>
          Effect.flatMap(
            runtime.rpc(secret, "ListTasks", {
              contextId,
              pageSize: 2,
              ...(pageToken === undefined ? {} : { pageToken }),
            }),
            readJson,
          ).pipe(Effect.map(listOf));

        const first = yield* page();
        // A task added between pages sorts ahead of the cursor and never shifts later pages.
        runtime.fake.onSend = replyAndComplete(runtime.fake);
        yield* readJson(
          yield* runtime.rpc(secret, "SendMessage", sendParams("late", { contextId })),
        );
        const second = yield* page(first.nextPageToken);
        const third = yield* page(second.nextPageToken);
        const ids = (list: ListTasksResponse) => list.tasks.map((task) => task.id);
        const expected = tasks.map((task) => task.id).toReversed();
        assert.deepStrictEqual(ids(first), expected.slice(0, 2));
        assert.deepStrictEqual(ids(second), expected.slice(2, 4));
        assert.deepStrictEqual(ids(third), expected.slice(4));
        assert.notStrictEqual(second.nextPageToken, "");
        assert.strictEqual(third.nextPageToken, "");
      }),
    ),
  );

  it.live("loads omitted tool outputs only when artifacts are returned", () =>
    runScoped(
      Effect.gen(function* () {
        const { enable, rpc, fake } = yield* makeA2ARuntime;
        const { secret } = yield* enable();
        fake.onSend = ({ threadId, runId }) => {
          fake.tool(threadId, runId, "tool-big", "completed", { outputOmitted: true });
          fake.setRunStatus(threadId, runId, "completed");
        };
        const task = taskOf(yield* readJson(yield* rpc(secret, "SendMessage", sendParams("hi"))));
        const item = fake.threads.get(ThreadId.make(task.contextId))!.turnItems[0]!;
        fake.fullItems.set(TurnItemId.make("tool-big"), {
          ...item,
          output: { big: true },
        } as unknown as OrchestrationV2TurnItem);
        fake.turnItemReads.length = 0;

        yield* readJson(yield* rpc(secret, "ListTasks", { contextId: task.contextId }));
        assert.deepStrictEqual(fake.turnItemReads, []);

        const stored = taskOf(yield* readJson(yield* rpc(secret, "GetTask", { id: task.id })));
        assert.deepStrictEqual(fake.turnItemReads, [TurnItemId.make("tool-big")]);
        assert.deepStrictEqual(toolCallOf(stored.artifacts![0]!).output, { big: true });
      }),
    ),
  );

  it.live("hides unknown, malformed, and other-project tasks, and checks list params", () =>
    runScoped(
      Effect.gen(function* () {
        const runtime = yield* makeA2ARuntime;
        const { secret } = yield* runtime.enable();
        const { secret: secretB } = yield* runtime.enable(projectB);
        runtime.fake.onSend = replyAndComplete(runtime.fake);
        const own = taskOf(
          yield* readJson(yield* runtime.rpc(secret, "SendMessage", sendParams("a"))),
        );
        const other = taskOf(
          yield* readJson(yield* runtime.rpc(secretB, "SendMessage", sendParams("b"), projectB)),
        );
        const ref = Option.getOrThrow(decodeTaskId(own.id));

        for (const id of [
          "garbage",
          `t1.${btoa("nope")}`,
          encodeTaskId({ threadId: ref.threadId, runId: RunId.make("run-404") }),
          other.id,
        ]) {
          for (const method of ["GetTask", "CancelTask"]) {
            const body = yield* readJson(yield* runtime.rpc(secret, method, { id }));
            assert.strictEqual(body.error?.code, -32001, `${method} ${id}`);
          }
        }

        const cases: ReadonlyArray<readonly [unknown, string | undefined]> = [
          [{}, undefined],
          [{ contextId: own.contextId, pageSize: 0 }, undefined],
          [{ contextId: own.contextId, pageSize: 101 }, undefined],
          [{ contextId: own.contextId, pageSize: 1.5 }, undefined],
          [{ contextId: own.contextId, historyLength: -1 }, undefined],
          [{ contextId: own.contextId, pageToken: "%%%" }, undefined],
          [{ contextId: other.contextId }, "CONTEXT_NOT_FOUND"],
        ];
        for (const [params, reason] of cases) {
          const body = yield* readJson(yield* runtime.rpc(secret, "ListTasks", params));
          assert.strictEqual(body.error?.code, -32602, JSON.stringify(params));
          assert.strictEqual(body.error?.data?.[0]?.reason, reason, JSON.stringify(params));
        }
        const maxPage = listOf(
          yield* readJson(
            yield* runtime.rpc(secret, "ListTasks", { contextId: own.contextId, pageSize: 100 }),
          ),
        );
        assert.strictEqual(maxPage.pageSize, 100);
      }),
    ),
  );
});

describe("CancelTask", () => {
  it.live("cancels a running task, frees the context, and cancels again idempotently", () =>
    runScoped(
      Effect.gen(function* () {
        const { enable, rpc, fake } = yield* makeA2ARuntime;
        const { secret } = yield* enable();
        fake.onSend = () => {};
        const running = taskOf(
          yield* readJson(
            yield* rpc(
              secret,
              "SendMessage",
              sendParams("hi", { configuration: { returnImmediately: true } }),
            ),
          ),
        );
        const cancelled = taskOf(
          yield* readJson(yield* rpc(secret, "CancelTask", { id: running.id })),
        );
        assert.strictEqual(cancelled.status.state, "TASK_STATE_CANCELED");
        assert.deepStrictEqual(
          fake.interrupts.map((call) => call.runId),
          [RunId.make("run-1")],
        );
        assert.strictEqual(fake.sandboxActions, 2);

        const again = taskOf(yield* readJson(yield* rpc(secret, "CancelTask", { id: running.id })));
        assert.strictEqual(again.status.state, "TASK_STATE_CANCELED");

        fake.onSend = replyAndComplete(fake);
        const next = taskOf(
          yield* readJson(
            yield* rpc(secret, "SendMessage", sendParams("next", { contextId: running.contextId })),
          ),
        );
        assert.strictEqual(next.status.state, "TASK_STATE_COMPLETED");
      }),
    ),
  );

  it.live(
    "returns WORKING while a cancel settles, and the stream reports CANCELED once it ends",
    () =>
      runScoped(
        Effect.gen(function* () {
          const { enable, rpc, fake } = yield* makeA2ARuntime;
          const { secret } = yield* enable();
          fake.onSend = () => {};
          fake.interruptSettles = false;
          const sse = sseReader(yield* rpc(secret, "SendStreamingMessage", sendParams("hi")));
          const task = taskOf((yield* sse.next)!);
          const ref = Option.getOrThrow(decodeTaskId(task.id));

          const pending = taskOf(
            yield* readJson(yield* rpc(secret, "CancelTask", { id: task.id })),
          );
          assert.strictEqual(pending.status.state, "TASK_STATE_WORKING");
          const repeat = taskOf(yield* readJson(yield* rpc(secret, "CancelTask", { id: task.id })));
          assert.strictEqual(repeat.status.state, "TASK_STATE_WORKING");

          // Still open: a late update arrives before the run ends.
          fake.assistantText(ref.threadId, ref.runId, "late", "still here");
          assert.strictEqual(statusStateOf(yield* sse.next), "TASK_STATE_WORKING");
          fake.setRunStatus(ref.threadId, ref.runId, "interrupted");
          const rest = yield* sse.rest;
          assert.strictEqual(statusStateOf(rest.at(-1)), "TASK_STATE_CANCELED");
        }),
      ),
  );

  it.live("refuses a finished task without touching a later one in the same context", () =>
    runScoped(
      Effect.gen(function* () {
        const { enable, rpc, fake } = yield* makeA2ARuntime;
        const { secret } = yield* enable();
        fake.onSend = replyAndComplete(fake);
        const done = taskOf(yield* readJson(yield* rpc(secret, "SendMessage", sendParams("one"))));
        fake.onSend = () => {};
        yield* readJson(
          yield* rpc(
            secret,
            "SendMessage",
            sendParams("two", {
              contextId: done.contextId,
              configuration: { returnImmediately: true },
            }),
          ),
        );
        const body = yield* readJson(yield* rpc(secret, "CancelTask", { id: done.id }));
        assert.strictEqual(body.error?.code, -32002);
        const later = fake.threads.get(ThreadId.make(done.contextId))!.runs[1]!;
        assert.strictEqual(later.status, "running");
        assert.deepStrictEqual(
          fake.interrupts.map((call) => call.runId),
          [RunId.make("run-1")],
        );
      }),
    ),
  );
});
