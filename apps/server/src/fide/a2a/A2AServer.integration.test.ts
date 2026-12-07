import { assert, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type { AgentCard, ListTasksResponse, StreamResponse, Task } from "./A2AProtocol.ts";
import { applyStreamResponse, decodeTaskId } from "./A2AStreamAdapter.ts";
import {
  makeA2ARuntime,
  readJson,
  replyAndComplete,
  runScoped,
  sendParams,
  sseReader,
  type A2ARuntime,
  type RpcBody,
} from "./A2ATestRuntime.testkit.ts";

/**
 * A minimal A2A v1.0 JSON-RPC client written from the spec: it resolves the Agent Card, posts to
 * the card's JSONRPC interface with `A2A-Version: 1.0`, and checks every SSE frame is a JSON-RPC
 * response for its request carrying exactly one `StreamResponse` member. `@a2a-js/sdk` is not a
 * dependency of this repo, so this stands in for it on the wire.
 */
const wireClient = (runtime: A2ARuntime, cardPath: string, secret: string) =>
  Effect.gen(function* () {
    const cardResponse = yield* runtime.fetch(cardPath, { headers: { host: "env.example.com" } });
    assert.strictEqual(cardResponse.status, 200);
    const card = (yield* Effect.promise(() => cardResponse.json())) as AgentCard;
    const jsonRpc = card.supportedInterfaces.find(
      (entry) => entry.protocolBinding === "JSONRPC" && entry.protocolVersion === "1.0",
    );
    assert.isDefined(jsonRpc);
    assert.isTrue(card.capabilities.streaming);
    const endpoint = new URL(jsonRpc!.url);
    assert.strictEqual(endpoint.host, "env.example.com");
    let nextId = 100;

    const post = (method: string, params: unknown) => {
      nextId += 1;
      const id = nextId;
      return runtime
        .fetch(endpoint.pathname, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "text/event-stream",
            "a2a-version": "1.0",
            authorization: `Bearer ${secret}`,
          },
          body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
        })
        .pipe(Effect.map((response) => ({ id, response })));
    };

    const stream = (method: string, params: unknown) =>
      Effect.gen(function* () {
        const { id, response } = yield* post(method, params);
        assert.strictEqual(response.headers.get("content-type"), "text/event-stream");
        const frames = yield* sseReader(response).rest;
        return frames.map((frame) => {
          const raw = frame as RpcBody & { readonly jsonrpc?: string };
          assert.strictEqual(raw.jsonrpc, "2.0");
          assert.strictEqual(raw.id, id);
          assert.isUndefined(raw.error, JSON.stringify(raw.error));
          assert.strictEqual(Object.keys(raw.result as object).length, 1);
          return raw.result as StreamResponse;
        });
      });

    return { card, stream };
  });

const foldStream = (frames: ReadonlyArray<StreamResponse>): Task => {
  const [first, ...rest] = frames;
  assert.isDefined(first);
  assert.property(first, "task");
  return rest.reduce(applyStreamResponse, (first as { task: Task }).task);
};

const taskOf = (body: RpcBody): Task => {
  assert.isUndefined(body.error, JSON.stringify(body.error));
  return (body.result as { task?: Task }).task ?? (body.result as Task);
};

it.live(
  "serves the Agent Card and all six methods across a multi-turn context, then reloads history",
  () =>
    runScoped(
      Effect.gen(function* () {
        const runtime = yield* makeA2ARuntime;
        const { enable, rpc, fake } = runtime;
        const { secret } = yield* enable();
        fake.onSend = replyAndComplete(fake);

        // Turn 1: SendStreamingMessage through a spec-level client, starting a new context.
        const client = yield* wireClient(
          runtime,
          `/api/a2a/project-a/.well-known/agent-card.json`,
          secret,
        );
        assert.strictEqual(client.card.name, "Taylor");
        const turn1 = foldStream(
          yield* client.stream(
            "SendStreamingMessage",
            sendParams("Plan Sydney", { metadata: { itinerary_id: "itin-1" } }),
          ),
        );
        assert.strictEqual(turn1.status.state, "TASK_STATE_COMPLETED");
        const contextId = turn1.contextId;
        const thread = fake.threads.get(ThreadId.make(contextId))!;
        assert.include(thread.messages[0]?.text, "itinerary_id=itin-1");

        // Turn 2: SendMessage resumes the same context and blocks until it ends.
        const turn2 = taskOf(
          yield* readJson(
            yield* rpc(secret, "SendMessage", sendParams("Add Bondi", { contextId })),
          ),
        );
        assert.strictEqual(turn2.contextId, contextId);
        assert.strictEqual(turn2.status.state, "TASK_STATE_COMPLETED");
        assert.deepStrictEqual(
          turn2.artifacts?.map((artifact) => artifact.parts),
          [
            [{ text: "Reply to: Add Bondi" }],
            [
              {
                data: {
                  toolCall: {
                    id: "run-2-tool",
                    name: "read_itinerary",
                    state: "completed",
                    input: { q: "Add Bondi" },
                    output: { ok: true },
                  },
                },
              },
            ],
          ],
        );

        // Turn 3 runs in the background, so the context is busy.
        fake.onSend = () => {};
        const turn3 = taskOf(
          yield* readJson(
            yield* rpc(
              secret,
              "SendMessage",
              sendParams("Find a hotel", { contextId, configuration: { returnImmediately: true } }),
            ),
          ),
        );
        assert.strictEqual(turn3.status.state, "TASK_STATE_SUBMITTED");
        const busy = yield* readJson(
          yield* rpc(secret, "SendMessage", sendParams("Overlap", { contextId })),
        );
        assert.strictEqual(busy.error?.code, -32004);
        assert.strictEqual(busy.error?.data?.[0]?.reason, "CONTEXT_BUSY");

        // SubscribeToTask reattaches to turn 3 and follows it to the end.
        const ref3 = Option.getOrThrow(decodeTaskId(turn3.id));
        const resumed = yield* rpc(secret, "SubscribeToTask", { id: turn3.id });
        const reader = sseReader(resumed);
        assert.strictEqual(taskOf((yield* reader.next)!).id, turn3.id);
        replyAndComplete(fake)({
          threadId: ref3.threadId,
          runId: ref3.runId,
          text: "Find a hotel",
        });
        const resumedTask = (yield* reader.rest)
          .map((frame) => frame.result as StreamResponse)
          .reduce(applyStreamResponse, turn3);
        assert.strictEqual(resumedTask.status.state, "TASK_STATE_COMPLETED");

        // CancelTask: a finished task is not cancelable; a running one cancels.
        const notCancelable = yield* readJson(yield* rpc(secret, "CancelTask", { id: turn3.id }));
        assert.strictEqual(notCancelable.error?.code, -32002);
        const turn4 = taskOf(
          yield* readJson(
            yield* rpc(
              secret,
              "SendMessage",
              sendParams("Never mind", { contextId, configuration: { returnImmediately: true } }),
            ),
          ),
        );
        const cancelled = taskOf(
          yield* readJson(yield* rpc(secret, "CancelTask", { id: turn4.id })),
        );
        assert.strictEqual(cancelled.status.state, "TASK_STATE_CANCELED");

        // History reload: ListTasks newest first, and GetTask matches the stream of turn 1.
        const listed = (yield* readJson(
          yield* rpc(secret, "ListTasks", { contextId, includeArtifacts: true }),
        )).result as ListTasksResponse;
        assert.deepStrictEqual(
          listed.tasks.map((task) => [task.id, task.status.state]),
          [
            [turn4.id, "TASK_STATE_CANCELED"],
            [turn3.id, "TASK_STATE_COMPLETED"],
            [turn2.id, "TASK_STATE_COMPLETED"],
            [turn1.id, "TASK_STATE_COMPLETED"],
          ],
        );
        assert.deepStrictEqual(listed.tasks[1]?.artifacts, resumedTask.artifacts);
        const reloaded = taskOf(yield* readJson(yield* rpc(secret, "GetTask", { id: turn1.id })));
        assert.deepStrictEqual(reloaded.artifacts, turn1.artifacts);
        // The metadata header is for the agent; the caller's text comes back as sent.
        assert.deepStrictEqual(reloaded.history?.[0]?.parts, [{ text: "Plan Sydney" }]);
      }),
    ),
);

it.live("answers internal dispatch failures without host detail", () =>
  runScoped(
    Effect.gen(function* () {
      const { enable, rpc, fake } = yield* makeA2ARuntime;
      const { secret } = yield* enable();
      fake.failSend = true;
      for (const method of ["SendMessage", "SendStreamingMessage"]) {
        const response = yield* rpc(secret, method, sendParams("hi"));
        const text = yield* Effect.promise(() => response.text());
        assert.notInclude(text, "/home/operator");
        assert.notInclude(text, "EACCES");
        const body = JSON.parse(text) as RpcBody;
        assert.strictEqual(body.error?.code, -32603);
        assert.strictEqual(body.error?.data?.[0]?.reason, "TURN_FAILED");
        assert.strictEqual(body.error?.message, "Could not dispatch message to this thread.");
      }
    }),
  ),
);
