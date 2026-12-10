import { assert, describe, it } from "@effect/vitest";
import {
  ProviderInstanceId,
  RunId,
  ThreadId,
  type FideCreateEnvironmentApiKeyInput,
} from "@t3tools/contracts";
import * as Duration from "effect/Duration";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";
import { HttpServerResponse } from "effect/http";

import { makeKeyInput } from "../../fide/client/ClientAccessStore.testkit.ts";
import type { HeadlessStreamEvent } from "../../fide/client/HeadlessStreamProjector.ts";
import { FideProviderTurnRejectedError } from "../providerTurnGuard.ts";
import type { FideTurnGateShape } from "../turnGate.ts";
import type { Task } from "./A2AProtocol.ts";
import {
  applyStreamResponse,
  createA2AStreamTranslator,
  decodeTaskId,
  encodeTaskId,
  sendMessage,
} from "./A2AStreamAdapter.ts";
import {
  frameKinds,
  makeA2ARuntime,
  projectA,
  projectB,
  readJson,
  readSse,
  replyAndComplete,
  runScoped,
  sendParams,
  sseReader,
  toolCallOf,
  type RpcBody,
} from "./A2ATestRuntime.testkit.ts";

const threadId = ThreadId.make("thread-1");
const runId = RunId.make("run-1");

interface TaskResult {
  readonly task: Task;
}
interface StatusResult {
  readonly statusUpdate: {
    readonly status: { readonly state: string; readonly message?: { readonly metadata?: unknown } };
  };
}
interface ArtifactResult {
  readonly artifactUpdate: {
    readonly artifact: {
      readonly artifactId: string;
      readonly parts: ReadonlyArray<{ readonly text?: string; readonly data?: unknown }>;
    };
    readonly append: boolean;
  };
}

const resultOf = <A>(frame: RpcBody | undefined): A => {
  assert.isDefined(frame);
  assert.isUndefined(frame?.error, JSON.stringify(frame?.error));
  return frame!.result as A;
};

const artifactFrames = (frames: ReadonlyArray<RpcBody>) =>
  frames
    .filter((frame) => frame.result !== undefined && "artifactUpdate" in (frame.result as object))
    .map((frame) => (frame.result as ArtifactResult).artifactUpdate);

const joinedText = (frames: ReadonlyArray<RpcBody>, artifactId: string) =>
  artifactFrames(frames)
    .filter((update) => update.artifact.artifactId === artifactId)
    .map((update) => update.artifact.parts.map((part) => part.text ?? "").join(""))
    .join("");

const lastState = (frames: ReadonlyArray<RpcBody>) => {
  const status = frames.findLast(
    (frame) => frame.result !== undefined && "statusUpdate" in (frame.result as object),
  );
  return status === undefined
    ? undefined
    : resultOf<StatusResult>(status).statusUpdate.status.state;
};

describe("task ids", () => {
  it("round-trips the thread and run, and rejects anything else", () => {
    const id = encodeTaskId({ threadId, runId });
    assert.deepStrictEqual(Option.getOrThrow(decodeTaskId(id)), { threadId, runId });
    for (const bad of ["", "t", "run-1", "t1.", "t1.!!!", `t1.${btoa("[1,2]")}`, `x${id}`]) {
      assert.isTrue(Option.isNone(decodeTaskId(bad)), bad);
    }
  });
});

describe("stream translation", () => {
  const event = <E extends HeadlessStreamEvent>(e: E) => e;
  const translate = () =>
    createA2AStreamTranslator({
      taskId: "task",
      contextId: threadId,
      state: "TASK_STATE_SUBMITTED",
    });

  it("sends new text chunks, appending after the first, and full tool snapshots", () => {
    const t = translate();
    const base = { threadId, runId } as const;
    assert.deepStrictEqual(t(event({ type: "run.started", ...base })), []);
    const first = t(event({ type: "text.delta", ...base, itemId: "a", delta: "Hel" }));
    assert.deepStrictEqual(first, [
      {
        result: {
          statusUpdate: {
            taskId: "task",
            contextId: threadId,
            status: { state: "TASK_STATE_WORKING" },
          },
        },
      },
      {
        result: {
          artifactUpdate: {
            taskId: "task",
            contextId: threadId,
            artifact: { artifactId: "a", parts: [{ text: "Hel" }] },
            append: false,
          },
        },
      },
    ]);
    assert.deepStrictEqual(t(event({ type: "text.delta", ...base, itemId: "a", delta: "lo" })), [
      {
        result: {
          artifactUpdate: {
            taskId: "task",
            contextId: threadId,
            artifact: { artifactId: "a", parts: [{ text: "lo" }] },
            append: true,
          },
        },
      },
    ]);
    const toolCall = { id: "b", name: "read_itinerary", state: "completed" as const, output: 1 };
    assert.deepStrictEqual(t(event({ type: "tool.updated", ...base, itemId: "b", toolCall })), [
      {
        result: {
          artifactUpdate: {
            taskId: "task",
            contextId: threadId,
            artifact: { artifactId: "b", name: "read_itinerary", parts: [{ data: { toolCall } }] },
            append: false,
          },
        },
      },
    ]);
  });

  it("maps waiting and turn-limit failures to FAILED, and a lost stream to an error frame", () => {
    for (const code of ["WAITING_FOR_APPROVAL", "TURN_LIMIT_EXCEEDED"]) {
      const [frame] = translate()(
        event({ type: "run.failed", threadId, runId, code, message: "Stopped." }),
      );
      assert.deepStrictEqual(frame, {
        result: {
          statusUpdate: {
            taskId: "task",
            contextId: threadId,
            status: {
              state: "TASK_STATE_FAILED",
              message: {
                messageId: "task:status",
                contextId: threadId,
                taskId: "task",
                role: "ROLE_AGENT",
                parts: [{ text: "Stopped." }],
                metadata: { code },
              },
            },
          },
        },
      });
    }
    const [lost] = translate()(
      event({ type: "run.failed", threadId, runId, code: "STREAM_FAILED", message: "x" }),
    );
    assert.strictEqual(lost !== undefined && "error" in lost ? lost.error.code : 0, -32603);
    const [cancelled] = translate()(event({ type: "run.cancelled", threadId, runId }));
    assert.deepStrictEqual(cancelled, {
      result: {
        statusUpdate: {
          taskId: "task",
          contextId: threadId,
          status: { state: "TASK_STATE_CANCELED" },
        },
      },
    });
  });

  it("folds appended text into one part and replaces tool snapshots in place", () => {
    const start: Task = {
      id: "task",
      contextId: threadId,
      status: { state: "TASK_STATE_WORKING" },
    };
    const update = (artifactId: string, part: object, append: boolean) => ({
      artifactUpdate: {
        taskId: "task",
        contextId: threadId,
        artifact: { artifactId, parts: [part] },
        append,
      },
    });
    const folded = [
      update("a", { text: "Hel" }, false),
      update("b", { data: { v: 1 } }, false),
      update("a", { text: "lo" }, true),
      update("b", { data: { v: 2 } }, false),
    ].reduce(applyStreamResponse, start);
    assert.deepStrictEqual(folded.artifacts, [
      { artifactId: "a", parts: [{ text: "Hello" }] },
      { artifactId: "b", parts: [{ data: { v: 2 } }] },
    ]);
  });
});

describe("SendStreamingMessage, SendMessage, and SubscribeToTask", () => {
  it.live("streams text incrementally, tool snapshots, and closes after completion", () =>
    runScoped(
      Effect.gen(function* () {
        const { enable, rpc, fake } = yield* makeA2ARuntime;
        const { secret } = yield* enable();
        fake.onSend = ({ threadId: thread, runId: run }) => {
          fake.assistantText(thread, run, "text-1", "Hello");
          fake.tool(thread, run, "tool-1", "running");
        };
        const response = yield* rpc(secret, "SendStreamingMessage", sendParams("hi"));
        assert.strictEqual(response.headers.get("content-type"), "text/event-stream");
        const sse = sseReader(response);

        const { task } = resultOf<TaskResult>(yield* sse.next);
        assert.strictEqual(task.status.state, "TASK_STATE_SUBMITTED");
        assert.deepStrictEqual(task.history?.[0]?.parts, [{ text: "hi" }]);
        const ref = Option.getOrThrow(decodeTaskId(task.id));
        assert.strictEqual(ref.threadId, task.contextId);

        const seen: RpcBody[] = [];
        while (artifactFrames(seen).length < 2) seen.push((yield* sse.next)!);
        fake.assistantText(ref.threadId, ref.runId, "text-1", "Hello, world");
        fake.tool(ref.threadId, ref.runId, "tool-1", "completed", { output: { stage: "Stops" } });
        fake.setRunStatus(ref.threadId, ref.runId, "completed");
        const frames = [...seen, ...(yield* sse.rest)];

        assert.strictEqual(joinedText(frames, "text-1"), "Hello, world");
        assert.deepStrictEqual(
          artifactFrames(frames)
            .filter((update) => update.artifact.artifactId === "text-1")
            .map((update) => update.append),
          [false, true],
        );
        const tools = artifactFrames(frames).filter((u) => u.artifact.artifactId === "tool-1");
        assert.deepStrictEqual(
          tools.map((u) => [u.append, toolCallOf(u.artifact).state]),
          [
            [false, "running"],
            [false, "completed"],
          ],
        );
        assert.strictEqual(lastState(frames), "TASK_STATE_COMPLETED");
        assert.strictEqual(frameKinds(frames).at(-1), "statusUpdate");
        assert.strictEqual(fake.sandboxActions, 1);
      }),
    ),
  );

  it.live("streams only the new turn's items in a resumed context", () =>
    runScoped(
      Effect.gen(function* () {
        const { enable, rpc, fake } = yield* makeA2ARuntime;
        const { secret } = yield* enable();
        fake.onSend = replyAndComplete(fake);
        const first = resultOf<{ task: Task }>(
          yield* readJson(yield* rpc(secret, "SendMessage", sendParams("one"))),
        ).task;
        const frames = yield* readSse(
          yield* rpc(
            secret,
            "SendStreamingMessage",
            sendParams("two", { contextId: first.contextId }),
          ),
        );
        const secondTask = resultOf<TaskResult>(frames[0]).task;
        assert.strictEqual(secondTask.contextId, first.contextId);
        assert.notStrictEqual(secondTask.id, first.id);
        const ids = new Set(artifactFrames(frames).map((u) => u.artifact.artifactId));
        assert.deepStrictEqual([...ids].toSorted(), ["run-2-text", "run-2-tool"]);
        assert.strictEqual(joinedText(frames, "run-2-text"), "Reply to: two");
      }),
    ),
  );

  it.live("fails and interrupts only its own run when it waits for approval", () =>
    runScoped(
      Effect.gen(function* () {
        const { enable, rpc, fake } = yield* makeA2ARuntime;
        const { secret } = yield* enable();
        fake.onSend = ({ threadId: thread, runId: run }) =>
          fake.setRunStatus(thread, run, "waiting");
        const frames = yield* readSse(yield* rpc(secret, "SendStreamingMessage", sendParams("hi")));
        const failed = resultOf<StatusResult>(frames.at(-1)).statusUpdate.status;
        assert.strictEqual(failed.state, "TASK_STATE_FAILED");
        assert.deepStrictEqual(failed.message?.metadata, { code: "WAITING_FOR_APPROVAL" });
        assert.deepStrictEqual(fake.interrupts, [
          { threadId: ThreadId.make("thread-1"), runId: RunId.make("run-1") },
        ]);
      }),
    ),
  );

  it.effect("stops a stalled run by its own id at the turn limit", () =>
    runScoped(
      Effect.gen(function* () {
        const { enable, runner, fake } = yield* makeA2ARuntime;
        yield* enable();
        const thread = yield* runner.ensureThread({
          projectId: projectA,
          callerAccess: "full-access",
          requireCommercial: true,
        });
        const stalled = yield* runner.dispatchTurn({
          projectId: projectA,
          threadId: thread,
          text: "x",
          callerAccess: "full-access",
          turnLimitSeconds: 600,
          requireCommercial: true,
        });
        yield* TestClock.adjust(Duration.seconds(599));
        assert.deepStrictEqual(fake.interrupts, []);
        yield* TestClock.adjust(Duration.seconds(1));
        assert.deepStrictEqual(fake.interrupts, [{ threadId: thread, runId: stalled.runId }]);
      }),
    ),
  );

  it.effect("stops a run at the turn limit it was dispatched with", () =>
    runScoped(
      Effect.gen(function* () {
        const { runner, fake } = yield* makeA2ARuntime;
        const thread = yield* runner.ensureThread({
          projectId: projectA,
          callerAccess: "full-access",
          requireCommercial: true,
        });
        const run = yield* runner.dispatchTurn({
          projectId: projectA,
          threadId: thread,
          text: "x",
          callerAccess: "full-access",
          turnLimitSeconds: 90,
          requireCommercial: true,
        });
        assert.strictEqual(run.turnLimitSeconds, 90);
        yield* TestClock.adjust(Duration.seconds(89));
        assert.deepStrictEqual(fake.interrupts, []);
        yield* TestClock.adjust(Duration.seconds(1));
        assert.deepStrictEqual(fake.interrupts, [{ threadId: thread, runId: run.runId }]);
      }),
    ),
  );

  it.effect(
    "starts threads with the key's model override and access level, else the project's default",
    () =>
      runScoped(
        Effect.gen(function* () {
          const { enable, rpc, fake } = yield* makeA2ARuntime;
          const override = { instanceId: ProviderInstanceId.make("replay"), model: "replay-2" };
          const { secret } = yield* enable(projectA, {
            modelSelection: override,
            accessLevel: "approval-required",
          });
          const { secret: plain } = yield* enable(projectB, { accessLevel: "full-access" });
          fake.onSend = () => {};
          yield* readJson(
            yield* rpc(
              secret,
              "SendMessage",
              sendParams("hi", { configuration: { returnImmediately: true } }),
            ),
          );
          yield* readJson(
            yield* rpc(
              plain,
              "SendMessage",
              sendParams("hi", { configuration: { returnImmediately: true } }),
              projectB,
            ),
          );
          assert.deepStrictEqual(
            fake.launchSettings.map(({ modelSelection, runtimeMode }) => [
              modelSelection.model,
              runtimeMode,
            ]),
            [
              ["replay-2", "approval-required"],
              ["replay-1", "full-access"],
            ],
          );
        }),
      ),
  );

  it.effect("refuses to start turns for a read-only key", () =>
    runScoped(
      Effect.gen(function* () {
        const { enable, rpc, fake } = yield* makeA2ARuntime;
        const { secret } = yield* enable(projectA, { accessLevel: "read-only" });
        const body = yield* readJson(yield* rpc(secret, "SendMessage", sendParams("hi")));
        assert.strictEqual(body.error?.data?.[0]?.reason, "ACCESS_DENIED");
        assert.deepStrictEqual(fake.launches, []);
      }),
    ),
  );

  it.live("keeps the run going after a disconnect, and SubscribeToTask resumes it", () =>
    runScoped(
      Effect.gen(function* () {
        const { enable, rpc, fake } = yield* makeA2ARuntime;
        const { secret } = yield* enable();
        fake.onSend = ({ threadId: thread, runId: run }) =>
          fake.assistantText(thread, run, "text-1", "Part one");
        const sse = sseReader(yield* rpc(secret, "SendStreamingMessage", sendParams("hi")));
        const { task } = resultOf<TaskResult>(yield* sse.next);
        yield* sse.cancel;

        const ref = Option.getOrThrow(decodeTaskId(task.id));
        assert.deepStrictEqual(fake.interrupts, []);
        assert.strictEqual(fake.threads.get(ref.threadId)?.runs[0]?.status, "running");

        const resumed = sseReader(yield* rpc(secret, "SubscribeToTask", { id: task.id }));
        const current = resultOf<TaskResult>(yield* resumed.next).task;
        assert.strictEqual(current.id, task.id);
        assert.strictEqual(current.status.state, "TASK_STATE_WORKING");
        const seen: RpcBody[] = [];
        while (artifactFrames(seen).length < 1) seen.push((yield* resumed.next)!);
        fake.assistantText(ref.threadId, ref.runId, "text-1", "Part one, part two");
        fake.setRunStatus(ref.threadId, ref.runId, "completed");
        const frames = [...seen, ...(yield* resumed.rest)];
        assert.strictEqual(joinedText(frames, "text-1"), "Part one, part two");
        assert.strictEqual(lastState(frames), "TASK_STATE_COMPLETED");
      }),
    ),
  );

  it.live("answers SubscribeToTask for a finished task with -32004 while a later one runs", () =>
    runScoped(
      Effect.gen(function* () {
        const { enable, rpc, fake } = yield* makeA2ARuntime;
        const { secret } = yield* enable();
        fake.onSend = replyAndComplete(fake);
        const first = resultOf<{ task: Task }>(
          yield* readJson(yield* rpc(secret, "SendMessage", sendParams("one"))),
        ).task;
        fake.onSend = () => {};
        yield* readJson(
          yield* rpc(
            secret,
            "SendMessage",
            sendParams("two", {
              contextId: first.contextId,
              configuration: { returnImmediately: true },
            }),
          ),
        );
        const body = yield* readJson(yield* rpc(secret, "SubscribeToTask", { id: first.id }));
        assert.strictEqual(body.error?.code, -32004);
        assert.strictEqual(body.error?.data?.[0]?.reason, "TASK_TERMINAL");
        assert.deepStrictEqual(fake.interrupts, []);

        for (const id of ["nope", encodeTaskId({ threadId, runId: RunId.make("run-9") })]) {
          const missing = yield* readJson(yield* rpc(secret, "SubscribeToTask", { id }));
          assert.strictEqual(missing.error?.code, -32001);
        }
      }),
    ),
  );

  it.live("closes open streams at once on key revocation, key disable, or Agent Card disable", () =>
    runScoped(
      Effect.gen(function* () {
        const triggers = [
          "key-revoked",
          "key-disabled",
          "sdk-dropped",
          "a2a-dropped",
          "a2a-disabled",
        ] as const;
        for (const trigger of triggers) {
          const { enable, rpc, fake, store } = yield* makeA2ARuntime;
          const { key, secret } = yield* enable(projectA, { protocols: ["sdk", "a2a"] });
          fake.onSend = () => {};
          const sse = sseReader(yield* rpc(secret, "SendStreamingMessage", sendParams("hi")));
          resultOf<TaskResult>(yield* sse.next);
          const keyInput = (overrides: Partial<FideCreateEnvironmentApiKeyInput>) =>
            store.updateKey({
              keyId: key.id,
              ...makeKeyInput({
                name: key.name,
                scope: key.scope,
                accessLevel: key.accessLevel,
                protocols: ["sdk", "a2a"],
                ...overrides,
              }),
            });
          if (trigger === "key-revoked") {
            yield* store.revokeKey({ keyId: key.id });
          } else if (trigger === "key-disabled") {
            yield* keyInput({ enabled: false });
          } else if (trigger === "sdk-dropped") {
            // Another protocol's loss ends every stream the key has open.
            yield* keyInput({ protocols: ["a2a"] });
          } else if (trigger === "a2a-dropped") {
            yield* keyInput({ protocols: ["sdk"] });
          } else {
            yield* store.configureA2ACard({
              projectId: projectA,
              enabled: false,
              title: "Taylor",
              description: "Plans trips.",
              requireAuthForCard: false,
            });
          }
          assert.isUndefined(yield* sse.next, trigger);
          // The run itself is left alone; only the caller's view of it ends.
          assert.deepStrictEqual(fake.interrupts, [], trigger);
        }
      }),
    ),
  );

  it.live("ends a blocking SendMessage with ACCESS_REVOKED when its key is revoked", () =>
    runScoped(
      Effect.gen(function* () {
        const { enable, rpc, fake, store } = yield* makeA2ARuntime;
        const { key, secret } = yield* enable();
        fake.onSend = () => {};
        const following = yield* Deferred.make<void>();
        fake.onStreamOpen = () => Deferred.doneUnsafe(following, Effect.void);
        const pending = yield* rpc(secret, "SendMessage", sendParams("hi")).pipe(Effect.forkChild);
        // The request watches for revocation before it follows the run's events.
        yield* Deferred.await(following);
        yield* store.revokeKey({ keyId: key.id });
        const body = yield* readJson(yield* Fiber.join(pending));
        assert.strictEqual(body.error?.data?.[0]?.reason, "ACCESS_REVOKED");
      }),
    ),
  );

  it.live("dedupes a retried first send to the same context and task", () =>
    runScoped(
      Effect.gen(function* () {
        const { enable, rpc, fake } = yield* makeA2ARuntime;
        const { secret } = yield* enable();
        fake.onSend = replyAndComplete(fake);
        const params = sendParams("hi", { messageId: "msg-retry" });
        const first = resultOf<{ task: Task }>(
          yield* readJson(yield* rpc(secret, "SendMessage", params)),
        );
        const retry = resultOf<{ task: Task }>(
          yield* readJson(yield* rpc(secret, "SendMessage", params)),
        );
        assert.strictEqual(retry.task.contextId, first.task.contextId);
        assert.strictEqual(retry.task.id, first.task.id);
        assert.strictEqual(retry.task.status.state, "TASK_STATE_COMPLETED");
        assert.strictEqual(fake.threads.size, 1);
        assert.strictEqual(fake.threads.get(ThreadId.make(first.task.contextId))?.runs.length, 1);
        assert.strictEqual(new Set(fake.launches).size, 1);
      }),
    ),
  );

  it.live("validates messages and maps context errors", () =>
    runScoped(
      Effect.gen(function* () {
        const { enable, rpc, fake, addThread } = yield* makeA2ARuntime;
        const { secret } = yield* enable();
        yield* enable(projectB);
        fake.onSend = replyAndComplete(fake);
        const first = resultOf<{ task: Task }>(
          yield* readJson(yield* rpc(secret, "SendMessage", sendParams("one"))),
        ).task;
        addThread(ThreadId.make("thread-b"), projectB);

        const cases: ReadonlyArray<readonly [unknown, number, string | undefined]> = [
          [
            { message: { messageId: "m", role: "ROLE_USER", parts: [{ data: {} }] } },
            -32005,
            undefined,
          ],
          [
            { message: { messageId: "m", role: "ROLE_AGENT", parts: [{ text: "x" }] } },
            -32602,
            undefined,
          ],
          [{ nope: true }, -32602, undefined],
          [sendParams("x", { contextId: "thread-missing" }), -32602, "CONTEXT_NOT_FOUND"],
          [sendParams("x", { contextId: "thread-b" }), -32602, "CONTEXT_NOT_FOUND"],
          [
            sendParams("x", { contextId: first.contextId, taskId: first.id }),
            -32004,
            "TASK_INPUT_NOT_ACCEPTED",
          ],
          [sendParams("x", { taskId: "garbage" }), -32001, "TASK_NOT_FOUND"],
        ];
        for (const [params, code, reason] of cases) {
          const body = yield* readJson(yield* rpc(secret, "SendMessage", params));
          assert.strictEqual(body.error?.code, code, JSON.stringify(params));
          assert.strictEqual(body.error?.data?.[0]?.reason, reason, JSON.stringify(params));
        }

        fake.onSend = () => {};
        const running = resultOf<{ task: Task }>(
          yield* readJson(
            yield* rpc(
              secret,
              "SendMessage",
              sendParams("two", {
                contextId: first.contextId,
                configuration: { returnImmediately: true },
              }),
            ),
          ),
        ).task;
        assert.strictEqual(running.status.state, "TASK_STATE_SUBMITTED");
        const busy = yield* readJson(
          yield* rpc(
            secret,
            "SendStreamingMessage",
            sendParams("three", { contextId: first.contextId }),
          ),
        );
        assert.strictEqual(busy.error?.code, -32004);
        assert.strictEqual(busy.error?.data?.[0]?.reason, "CONTEXT_BUSY");
      }),
    ),
  );
});

describe("provider policy", () => {
  const externalDenial = new FideProviderTurnRejectedError({
    reason: "personal-oauth",
    message:
      "This environment's Claude credential can't run turns for external clients, which need an Anthropic Console API key, Amazon Bedrock, or Google Vertex AI. Ask the environment owner to connect one.",
  });
  const refusing = (refuse: (target: "instance" | "thread") => boolean): FideTurnGateShape => ({
    checkCommand: () => Effect.void,
    checkTarget: (target) =>
      refuse("threadId" in target ? "thread" : "instance")
        ? Effect.fail(externalDenial)
        : Effect.void,
  });
  const unused = (name: string): FideTurnGateShape => ({
    checkCommand: () => Effect.die(`${name} gate was consulted`),
    checkTarget: () => Effect.die(`${name} gate was consulted`),
  });

  it.live(
    "holds Environment API keys to the commercial-only gate with -32004 PROVIDER_NOT_ALLOWED",
    () =>
      runScoped(
        Effect.gen(function* () {
          const { enable, rpc, fake, gates } = yield* makeA2ARuntime;
          const { secret } = yield* enable();
          fake.onSend = replyAndComplete(fake);
          gates.remote = unused("OAuth");

          gates.commercial = refusing(() => true);
          const refused = yield* readJson(yield* rpc(secret, "SendMessage", sendParams("one")));
          assert.strictEqual(refused.error?.code, -32004);
          assert.strictEqual(refused.error?.message, externalDenial.message);
          assert.strictEqual(refused.error?.data?.[0]?.reason, "PROVIDER_NOT_ALLOWED");
          assert.deepStrictEqual(fake.launches, []);

          // A context that started on a commercial credential, then switched to a personal login.
          gates.commercial = refusing(() => false);
          const first = resultOf<{ task: Task }>(
            yield* readJson(yield* rpc(secret, "SendMessage", sendParams("two"))),
          ).task;
          gates.commercial = refusing((target) => target === "thread");
          const resumed = yield* readJson(
            yield* rpc(
              secret,
              "SendStreamingMessage",
              sendParams("three", { contextId: first.contextId }),
            ),
          );
          assert.strictEqual(resumed.error?.code, -32004);
          assert.strictEqual(resumed.error?.data?.[0]?.reason, "PROVIDER_NOT_ALLOWED");
          assert.strictEqual(fake.threads.get(ThreadId.make(first.contextId))?.runs.length, 1);
        }),
      ),
  );

  it.live("keeps interactive OAuth grants on the OAuth gate", () =>
    runScoped(
      Effect.gen(function* () {
        const runtime = yield* makeA2ARuntime;
        const { fake, gates, store } = runtime;
        fake.onSend = replyAndComplete(fake);
        gates.commercial = unused("Environment API key");
        gates.remote = refusing(() => false);
        const card = yield* store.configureA2ACard({
          projectId: projectA,
          enabled: true,
          title: "Taylor",
          description: "Plans trips.",
          requireAuthForCard: false,
        });
        const response = yield* sendMessage({
          projectId: projectA,
          card,
          caller: {
            kind: "oauth",
            sessionId: "session-oauth",
            accessLevel: "full-access",
            threadVisibility: "own-threads",
            turnLimitSeconds: 600,
            modelSelection: undefined,
            credentialId: "oauth:session-oauth",
          },
          id: 1,
          params: sendParams("hi", { configuration: { returnImmediately: true } }),
        }).pipe(Effect.provideContext(runtime.ctx));
        const body = yield* readJson(HttpServerResponse.toWeb(response));
        assert.isUndefined(body.error, JSON.stringify(body.error));
        assert.strictEqual(fake.launches.length, 1);
      }),
    ),
  );
});
