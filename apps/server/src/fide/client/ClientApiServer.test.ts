import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type FideCreateEnvironmentApiKeyInput,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { HttpRouter } from "effect/http";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerHttp from "../../http.ts";
import * as FideDatabase from "../persistence/FideDatabase.ts";
import { ClientAccessStore } from "./ClientAccessStore.ts";
import { makeKeyInput } from "./ClientAccessStore.testkit.ts";
import * as ClientApiServer from "./ClientApiServer.ts";
import { ClientTokenService } from "./ClientTokenService.ts";
import type { HeadlessHistoryTurn, HeadlessStreamEvent } from "./HeadlessStreamProjector.ts";
import { HeadlessTurnError, HeadlessTurnRunner } from "./HeadlessTurnRunner.ts";

const projectId = ProjectId.make("project-1");
const threadId = ThreadId.make("thread-1");
const runId = RunId.make("run-1");

const origin = "https://catalina.example.com";
const sdkKeyInput = (overrides?: Partial<FideCreateEnvironmentApiKeyInput>) =>
  makeKeyInput({
    name: "Catalina",
    scope: { kind: "projects", projectIds: [projectId] },
    protocols: ["sdk"],
    allowedOrigins: [origin],
    ...overrides,
  });

const makeTestHarness = (runnerOverrides?: Partial<HeadlessTurnRunner["Service"]>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const base = yield* fs.makeTempDirectoryScoped();
    const baseLayer = ServerConfig.ServerConfig.layerTest(process.cwd(), base).pipe(
      Layer.provideMerge(NodeServices.layer),
    );
    const storeLayer = ClientAccessStore.layer.pipe(
      Layer.provideMerge(FideDatabase.layerMemory),
      Layer.provideMerge(baseLayer),
    );
    const tokenLayer = ClientTokenService.layer.pipe(
      Layer.provide(ServerSecretStore.layer.pipe(Layer.provide(NodeCrypto.layer))),
      Layer.provideMerge(storeLayer),
    );

    const defaultRunner: HeadlessTurnRunner["Service"] = {
      ensureThread: () => Effect.succeed(threadId),
      dispatchTurn: () =>
        Effect.succeed({ threadId, runId, afterSequence: 0, turnLimitSeconds: 600 }),
      streamRun: () =>
        Stream.fromIterable<HeadlessStreamEvent>([
          { type: "run.started", threadId, runId },
          { type: "text.delta", threadId, runId, itemId: "item-1", delta: "Hello" },
          {
            type: "tool.updated",
            threadId,
            runId,
            itemId: "tool-1",
            toolCall: {
              id: "tool-1",
              name: "read_itinerary",
              state: "completed",
              output: { ok: true },
            },
          },
          { type: "run.completed", threadId, runId },
        ]),
      subscribeActiveRun: () =>
        Effect.fail(new HeadlessTurnError({ code: "NO_ACTIVE_RUN", message: "No active run." })),
      cancelRun: () => Effect.succeed({ runId, status: "interrupted" }),
      getHistory: () =>
        Effect.succeed<ReadonlyArray<HeadlessHistoryTurn>>([
          {
            runId,
            userMessageId: "msg-1",
            status: "completed",
            requestedAt: "2026-12-03T20:00:00.000Z",
            completedAt: "2026-12-03T20:00:02.000Z",
            userText: "Plan Sydney",
            items: [{ kind: "text", id: "item-1", text: "Hello" }],
          },
        ]),
      ...runnerOverrides,
    };

    const runnerLayer = Layer.succeed(HeadlessTurnRunner, defaultRunner);
    const servicesLayer = Layer.mergeAll(storeLayer, tokenLayer, runnerLayer);
    const ctx = yield* Layer.build(servicesLayer);
    const store = Context.get(ctx, ClientAccessStore);
    // Production wraps every route in the global browser CORS middleware, so the test does too.
    const { handler, dispose } = HttpRouter.toWebHandler(
      Layer.merge(ClientApiServer.routeLayer, ServerHttp.layerBrowserApiCors).pipe(
        Layer.provide(Layer.succeedContext(ctx)),
      ),
    );
    yield* Effect.addFinalizer(() => Effect.promise(() => dispose()));
    return { store, handler };
  });

const run = <A, E>(
  effect: Effect.Effect<A, E, FileSystem.FileSystem | import("effect/Scope").Scope>,
) => effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer));

it.effect(
  "enforces default-deny routes, non-browser /tokens, CORS, and streams SSE + history + cancel",
  () =>
    run(
      Effect.gen(function* () {
        const { store, handler } = yield* makeTestHarness();

        // No key -> 401; there is no per-project switch to flip first.
        const unauthenticatedRes = yield* Effect.promise(() =>
          handler(
            new Request(`http://localhost/api/client/${projectId}/tokens`, { method: "POST" }),
          ),
        );
        assert.strictEqual(unauthenticatedRes.status, 401);

        const { secret } = yield* store.createKey(sdkKeyInput());

        // Unknown subpath -> 404 (default-deny)
        const unknownRes = yield* Effect.promise(() =>
          handler(
            new Request(`http://localhost/api/client/${projectId}/unknown-route`, {
              method: "GET",
            }),
          ),
        );
        assert.strictEqual(unknownRes.status, 404);

        // Browser Origin on /tokens -> 403
        const browserTokenRes = yield* Effect.promise(() =>
          handler(
            new Request(`http://localhost/api/client/${projectId}/tokens`, {
              method: "POST",
              headers: { origin: "https://catalina.example.com", "x-api-key": secret },
            }),
          ),
        );
        assert.strictEqual(browserTokenRes.status, 403);

        // Missing/bad API key on /tokens -> 401
        const badKeyRes = yield* Effect.promise(() =>
          handler(
            new Request(`http://localhost/api/client/${projectId}/tokens`, {
              method: "POST",
              headers: { "x-api-key": "fide_key_bad" },
            }),
          ),
        );
        assert.strictEqual(badKeyRes.status, 401);

        // Valid server-to-server /tokens -> 200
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
        const minted = (yield* Effect.promise(() => mintRes.json())) as {
          token: string;
          threadId: string;
        };
        assert.strictEqual(minted.threadId, threadId);

        // Preflight CORS: disallowed origin -> 403, allowed origin -> 204
        const badOriginRes = yield* Effect.promise(() =>
          handler(
            new Request(`http://localhost/api/client/${projectId}/threads/${threadId}/messages`, {
              method: "OPTIONS",
              headers: { origin: "https://evil.example.com" },
            }),
          ),
        );
        assert.strictEqual(badOriginRes.status, 403);

        const okPreflightRes = yield* Effect.promise(() =>
          handler(
            new Request(`http://localhost/api/client/${projectId}/threads/${threadId}/messages`, {
              method: "OPTIONS",
              headers: { origin: "https://catalina.example.com" },
            }),
          ),
        );
        assert.strictEqual(okPreflightRes.status, 204);
        assert.strictEqual(
          okPreflightRes.headers.get("access-control-allow-origin"),
          "https://catalina.example.com",
        );

        // POST /messages streams SSE with CORS header
        const msgRes = yield* Effect.promise(() =>
          handler(
            new Request(`http://localhost/api/client/${projectId}/threads/${threadId}/messages`, {
              method: "POST",
              headers: {
                origin: "https://catalina.example.com",
                authorization: `Bearer ${minted.token}`,
                "content-type": "application/json",
              },
              body: JSON.stringify({ text: "Plan Sydney" }),
            }),
          ),
        );
        assert.strictEqual(msgRes.status, 200);
        assert.include(msgRes.headers.get("content-type") ?? "", "text/event-stream");
        assert.strictEqual(
          msgRes.headers.get("access-control-allow-origin"),
          "https://catalina.example.com",
        );
        const sseText = yield* Effect.promise(() => msgRes.text());
        assert.include(sseText, `"type":"run.started"`);
        assert.include(sseText, `"delta":"Hello"`);
        assert.include(sseText, `"name":"read_itinerary"`);
        assert.include(sseText, `"type":"run.completed"`);

        // GET /history returns turns
        const histRes = yield* Effect.promise(() =>
          handler(
            new Request(`http://localhost/api/client/${projectId}/threads/${threadId}/history`, {
              method: "GET",
              headers: {
                origin: "https://catalina.example.com",
                authorization: `Bearer ${minted.token}`,
              },
            }),
          ),
        );
        assert.strictEqual(histRes.status, 200);
        const hist = (yield* Effect.promise(() => histRes.json())) as {
          turns: ReadonlyArray<HeadlessHistoryTurn>;
        };
        assert.strictEqual(hist.turns.length, 1);
        assert.strictEqual(hist.turns[0]?.userText, "Plan Sydney");

        // POST /cancel returns interrupted
        const cancelRes = yield* Effect.promise(() =>
          handler(
            new Request(`http://localhost/api/client/${projectId}/threads/${threadId}/cancel`, {
              method: "POST",
              headers: {
                origin: "https://catalina.example.com",
                authorization: `Bearer ${minted.token}`,
              },
            }),
          ),
        );
        assert.strictEqual(cancelRes.status, 200);
        const cancelled = (yield* Effect.promise(() => cancelRes.json())) as { status: string };
        assert.strictEqual(cancelled.status, "interrupted");
      }),
    ),
);

it.effect("cuts active SSE streams immediately when the minting key is revoked", () =>
  run(
    Effect.gen(function* () {
      const streamStarted = yield* Deferred.make<void>();
      const queue = yield* Queue.unbounded<HeadlessStreamEvent>();
      yield* Queue.offer(queue, { type: "run.started", threadId, runId });

      const { store, handler } = yield* makeTestHarness({
        streamRun: () =>
          Stream.unwrap(
            Deferred.succeed(streamStarted, undefined).pipe(Effect.as(Stream.fromQueue(queue))),
          ),
      });

      const { key, secret } = yield* store.createKey(sdkKeyInput());
      const mintRes = yield* Effect.promise(() =>
        handler(
          new Request(`http://localhost/api/client/${projectId}/tokens`, {
            method: "POST",
            headers: { "x-api-key": secret },
          }),
        ),
      );
      const { token } = (yield* Effect.promise(() => mintRes.json())) as { token: string };

      const sseRes = yield* Effect.promise(() =>
        handler(
          new Request(`http://localhost/api/client/${projectId}/threads/${threadId}/messages`, {
            method: "POST",
            headers: {
              origin: "https://catalina.example.com",
              authorization: `Bearer ${token}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({ text: "Long turn" }),
          }),
        ),
      );
      assert.strictEqual(sseRes.status, 200);

      // Start reading the stream, wait for it to open, then revoke the key.
      const readerPromise = sseRes.text();
      yield* Deferred.await(streamStarted);
      yield* store.revokeKey({ keyId: key.id });

      // Stream ends immediately instead of hanging forever on the open queue.
      const output = yield* Effect.promise(() => readerPromise);
      assert.include(output, `"type":"run.started"`);

      // Subsequent requests with the same token immediately get 401 KEY_REVOKED.
      const afterRevoke = yield* Effect.promise(() =>
        handler(
          new Request(`http://localhost/api/client/${projectId}/threads/${threadId}/history`, {
            method: "GET",
            headers: { authorization: `Bearer ${token}` },
          }),
        ),
      );
      assert.strictEqual(afterRevoke.status, 401);
    }),
  ),
);

const mintToken = (handler: (request: Request) => Promise<Response>, secret: string) =>
  Effect.promise(async () => {
    const response = await handler(
      new Request(`http://localhost/api/client/${projectId}/tokens`, {
        method: "POST",
        headers: { "x-api-key": secret },
      }),
    );
    return { status: response.status, body: (await response.json()) as { token: string } };
  });

const browserRequest = (
  path: string,
  token: string,
  init: { readonly method?: string; readonly origin?: string; readonly body?: string } = {},
) =>
  new Request(`http://localhost/api/client/${projectId}/threads/${threadId}/${path}`, {
    method: init.method ?? "GET",
    headers: {
      origin: init.origin ?? origin,
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    ...(init.body === undefined ? {} : { body: init.body }),
  });

it.effect(
  "applies the key's access level, turn limit, and model, and checks the key's own origins",
  () =>
    run(
      Effect.gen(function* () {
        const calls: Array<Record<string, unknown>> = [];
        const { store, handler } = yield* makeTestHarness({
          ensureThread: (input) =>
            Effect.sync(() => calls.push({ ...input })).pipe(Effect.as(threadId)),
          dispatchTurn: (input) =>
            Effect.sync(() => calls.push({ ...input })).pipe(
              Effect.as({
                threadId,
                runId,
                afterSequence: 0,
                turnLimitSeconds: input.turnLimitSeconds,
              }),
            ),
          streamRun: (input) => {
            calls.push({ ...input });
            return Stream.fromIterable<HeadlessStreamEvent>([
              { type: "run.completed", threadId, runId },
            ]);
          },
        });
        const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" };
        const { secret } = yield* store.createKey(
          sdkKeyInput({
            accessLevel: "approval-required",
            turnLimitSeconds: 90,
            modelSelection,
            threadVisibility: "all-threads",
          }),
        );
        // A second key lists another origin; its origin must not work for the first key's tokens.
        yield* store.createKey(
          sdkKeyInput({ name: "Other", allowedOrigins: ["https://other.example.com"] }),
        );

        const minted = yield* mintToken(handler, secret);
        assert.strictEqual(minted.status, 200);
        assert.strictEqual(calls[0]?.callerAccess, "approval-required");
        assert.deepStrictEqual(calls[0]?.modelSelection, modelSelection);
        assert.strictEqual(calls[0]?.threadVisibility, "all-threads");

        // Both keys' origins pass the project-level preflight...
        for (const preflightOrigin of [origin, "https://other.example.com"]) {
          const preflight = yield* Effect.promise(() =>
            handler(
              new Request(`http://localhost/api/client/${projectId}/threads/${threadId}/messages`, {
                method: "OPTIONS",
                headers: { origin: preflightOrigin },
              }),
            ),
          );
          assert.strictEqual(preflight.status, 204);
        }
        // ...but an authenticated request is checked against its own key's list.
        const wrongOrigin = yield* Effect.promise(() =>
          handler(
            browserRequest("history", minted.body.token, {
              origin: "https://other.example.com",
            }),
          ),
        );
        assert.strictEqual(wrongOrigin.status, 403);
        assert.strictEqual(
          ((yield* Effect.promise(() => wrongOrigin.json())) as { error: { code: string } }).error
            .code,
          "ORIGIN_NOT_ALLOWED",
        );

        const sent = yield* Effect.promise(() =>
          handler(
            browserRequest("messages", minted.body.token, {
              method: "POST",
              body: '{"text":"hi"}',
            }),
          ),
        );
        assert.strictEqual(sent.status, 200);
        yield* Effect.promise(() => sent.text());
        const dispatch = calls.find((call) => "text" in call);
        assert.strictEqual(dispatch?.callerAccess, "approval-required");
        assert.strictEqual(dispatch?.turnLimitSeconds, 90);
        assert.strictEqual(calls.at(-1)?.turnLimitSeconds, 90);
      }),
    ),
);

it.effect("rejects keys that are disabled, lack sdk, or do not cover the project", () =>
  run(
    Effect.gen(function* () {
      const { store, handler } = yield* makeTestHarness();
      const { key, secret } = yield* store.createKey(sdkKeyInput());
      const { secret: mcpOnlySecret } = yield* store.createKey(
        sdkKeyInput({ name: "MCP only", protocols: ["mcp", "a2a"] }),
      );
      const { secret: otherProjectSecret } = yield* store.createKey(
        sdkKeyInput({
          name: "Elsewhere",
          scope: { kind: "projects", projectIds: [ProjectId.make("project-2")] },
        }),
      );

      assert.strictEqual((yield* mintToken(handler, mcpOnlySecret)).status, 403);
      assert.strictEqual((yield* mintToken(handler, otherProjectSecret)).status, 403);

      const minted = yield* mintToken(handler, secret);
      assert.strictEqual(minted.status, 200);
      const history = () =>
        Effect.promise(() => handler(browserRequest("history", minted.body.token)));
      assert.strictEqual((yield* history()).status, 200);

      yield* store.updateKey({ keyId: key.id, ...sdkKeyInput({ enabled: false }) });
      const disabled = yield* history();
      assert.strictEqual(disabled.status, 401);
      assert.strictEqual(
        ((yield* Effect.promise(() => disabled.json())) as { error: { code: string } }).error.code,
        "KEY_DISABLED",
      );
      assert.strictEqual((yield* mintToken(handler, secret)).status, 401);

      // Re-enabling restores the same key and token; dropping sdk does not.
      yield* store.updateKey({ keyId: key.id, ...sdkKeyInput() });
      assert.strictEqual((yield* history()).status, 200);
      yield* store.updateKey({ keyId: key.id, ...sdkKeyInput({ protocols: ["mcp"] }) });
      assert.strictEqual((yield* history()).status, 403);
    }),
  ),
);

it.effect("serves a new project through an environment-wide key with no per-project setup", () =>
  run(
    Effect.gen(function* () {
      const { store, handler } = yield* makeTestHarness();
      const { secret } = yield* store.createKey(
        makeKeyInput({ name: "Env", protocols: ["sdk"], allowedOrigins: [origin] }),
      );
      const response = yield* Effect.promise(() =>
        handler(
          new Request("http://localhost/api/client/project-created-later/tokens", {
            method: "POST",
            headers: { "x-api-key": secret },
          }),
        ),
      );
      assert.strictEqual(response.status, 200);
    }),
  ),
);

it.effect("cuts active SSE streams immediately when the minting key is disabled", () =>
  run(
    Effect.gen(function* () {
      const streamStarted = yield* Deferred.make<void>();
      const queue = yield* Queue.unbounded<HeadlessStreamEvent>();
      yield* Queue.offer(queue, { type: "run.started", threadId, runId });
      const { store, handler } = yield* makeTestHarness({
        streamRun: () =>
          Stream.unwrap(
            Deferred.succeed(streamStarted, undefined).pipe(Effect.as(Stream.fromQueue(queue))),
          ),
      });
      const { key, secret } = yield* store.createKey(sdkKeyInput());
      const minted = yield* mintToken(handler, secret);
      const sse = yield* Effect.promise(() =>
        handler(
          browserRequest("messages", minted.body.token, { method: "POST", body: '{"text":"go"}' }),
        ),
      );
      const reading = sse.text();
      yield* Deferred.await(streamStarted);
      yield* store.updateKey({ keyId: key.id, ...sdkKeyInput({ enabled: false }) });
      assert.include(yield* Effect.promise(() => reading), `"type":"run.started"`);
    }),
  ),
);
