import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProjectId, type FideClientProjectSettings } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import { HttpRouter } from "effect/http";

import * as ServerConfig from "../../config.ts";
import * as ServerHttp from "../../http.ts";
// `../client/*` is reserved for forge UI entries by lint, so name the folder from `src/`.
import { ClientAccessStore } from "../../fide/client/ClientAccessStore.ts";
import { HeadlessTurnRunner } from "../../fide/client/HeadlessTurnRunner.ts";
import * as A2AServer from "./A2AServer.ts";

const projectA = ProjectId.make("project-a");
const projectB = ProjectId.make("project-b");

const settings: FideClientProjectSettings = {
  enabled: true,
  runtimeMode: "approval-required",
  turnLimitSeconds: 600,
  allowedOrigins: ["https://app.example.com"],
};
const a2a = { title: "Taylor", description: "Plans trips.", requireAuthForCard: false };

const makeHarness = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const base = yield* fs.makeTempDirectoryScoped();
  const ctx = yield* Layer.build(
    ClientAccessStore.layer.pipe(
      // These cases are answered before any method runs a turn.
      Layer.merge(Layer.mock(HeadlessTurnRunner)({})),
      Layer.provideMerge(ServerConfig.ServerConfig.layerTest(process.cwd(), base)),
      Layer.provideMerge(NodeServices.layer),
    ),
  );
  // Production wraps every route in the global browser CORS middleware, so the test does too.
  const { handler, dispose } = HttpRouter.toWebHandler(
    Layer.merge(A2AServer.routeLayer, ServerHttp.layerBrowserApiCors).pipe(
      Layer.provide(Layer.succeedContext(ctx)),
    ),
  );
  yield* Effect.addFinalizer(() => Effect.promise(() => dispose()));
  const send = (path: string, init?: RequestInit) =>
    Effect.promise(() => handler(new Request(`http://localhost${path}`, init)));
  return { store: Context.get(ctx, ClientAccessStore), send };
});

const run = <A, E>(
  effect: Effect.Effect<A, E, FileSystem.FileSystem | import("effect/Scope").Scope>,
) => effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer));

const rpc = (
  headers: Record<string, string>,
  body: unknown = { jsonrpc: "2.0", id: 7, method: "GetTask", params: { id: "t" } },
) => ({
  method: "POST",
  headers: { "content-type": "application/json", ...headers },
  body: JSON.stringify(body),
});

const json = (response: Response) => Effect.promise(() => response.json() as Promise<unknown>);

it.effect("hides projects without A2A, and refuses browsers before CORS", () =>
  run(
    Effect.gen(function* () {
      const { store, send } = yield* makeHarness;
      const card = `/api/a2a/${projectA}/.well-known/agent-card.json`;

      assert.strictEqual((yield* send(card)).status, 404);
      // Client API on, A2A off.
      yield* store.configure({ ...settings, projectId: projectA });
      const { secret } = yield* store.createKey({
        name: "Caller",
        scope: { kind: "projects", projectIds: [projectA] },
        threadVisibility: "own-threads",
        accessLevel: "auto",
      });
      assert.strictEqual((yield* send(card)).status, 404);
      assert.strictEqual(
        (yield* send(`/api/a2a/${projectA}`, rpc({ "x-api-key": secret, "a2a-version": "1.0" })))
          .status,
        404,
      );
      // A2A settings kept while the project is disabled.
      yield* store.configure({ ...settings, enabled: false, a2a, projectId: projectA });
      assert.strictEqual((yield* send(card)).status, 404);

      yield* store.configure({ ...settings, a2a, projectId: projectA });
      for (const response of [
        yield* send(
          `/api/a2a/${projectA}`,
          rpc({ origin: "https://app.example.com", "x-api-key": secret, "a2a-version": "1.0" }),
        ),
        yield* send(card, { headers: { origin: "https://app.example.com" } }),
        yield* send(`/api/a2a/${projectA}`, {
          method: "OPTIONS",
          headers: {
            origin: "https://app.example.com",
            "access-control-request-method": "POST",
            "access-control-request-headers": "x-api-key, content-type",
          },
        }),
      ]) {
        assert.strictEqual(response.status, 403);
        assert.isNull(response.headers.get("access-control-allow-origin"));
        assert.isNull(response.headers.get("access-control-allow-headers"));
      }
    }),
  ),
);

it.effect("authenticates per project and requires A2A-Version 1.0 on JSON-RPC calls", () =>
  run(
    Effect.gen(function* () {
      const { store, send } = yield* makeHarness;
      yield* store.configure({ ...settings, a2a, projectId: projectA });
      yield* store.configure({ ...settings, a2a, projectId: projectB });
      const { secret } = yield* store.createKey({
        name: "Caller",
        scope: { kind: "projects", projectIds: [projectA] },
        threadVisibility: "own-threads",
        accessLevel: "auto",
      });
      const { secret: otherSecret } = yield* store.createKey({
        name: "Caller B",
        scope: { kind: "projects", projectIds: [projectB] },
        threadVisibility: "own-threads",
        accessLevel: "auto",
      });
      const endpoint = `/api/a2a/${projectA}`;

      assert.strictEqual((yield* send(endpoint, rpc({ "a2a-version": "1.0" }))).status, 401);
      assert.strictEqual(
        (yield* send(endpoint, rpc({ "x-api-key": otherSecret, "a2a-version": "1.0" }))).status,
        401,
      );

      for (const headers of [
        { "x-api-key": secret },
        { "x-api-key": secret, "a2a-version": "0.3" },
      ]) {
        const response = yield* send(endpoint, rpc(headers));
        assert.strictEqual(response.status, 200);
        const body = (yield* json(response)) as { id: unknown; error: { code: number } };
        assert.strictEqual(body.id, 7);
        assert.strictEqual(body.error.code, -32009);
      }

      // Bearer auth and the query-parameter version are accepted; unhandled methods get -32601.
      for (const [path, headers] of [
        [endpoint, { authorization: `Bearer ${secret}`, "a2a-version": "1.0" }],
        [`${endpoint}?A2A-Version=1.0`, { "x-api-key": secret }],
      ] as const) {
        const response = yield* send(
          path,
          rpc(headers, { jsonrpc: "2.0", id: "x", method: "message/send" }),
        );
        const body = (yield* json(response)) as { id: unknown; error: { code: number } };
        assert.strictEqual(body.id, "x");
        assert.strictEqual(body.error.code, -32601);
      }

      const malformed = yield* send(endpoint, {
        method: "POST",
        headers: { "x-api-key": secret, "a2a-version": "1.0" },
        body: "{ nope",
      });
      assert.strictEqual(
        ((yield* json(malformed)) as { error: { code: number } }).error.code,
        -32700,
      );

      const tooLarge = yield* send(endpoint, {
        method: "POST",
        headers: { "x-api-key": secret, "a2a-version": "1.0" },
        body: "x".repeat(300 * 1024),
      });
      assert.strictEqual(tooLarge.status, 413);
    }),
  ),
);

it.effect("serves a v1.0 Agent Card without A2A-Version, keyed when the project asks", () =>
  run(
    Effect.gen(function* () {
      const { store, send } = yield* makeHarness;
      yield* store.configure({ ...settings, a2a, projectId: projectA });
      const { secret } = yield* store.createKey({
        name: "Caller",
        scope: { kind: "projects", projectIds: [projectA] },
        threadVisibility: "own-threads",
        accessLevel: "auto",
      });
      const card = `/api/a2a/${projectA}/.well-known/agent-card.json`;

      const response = yield* send(card, {
        headers: { host: "env.example.com", "x-forwarded-proto": "https" },
      });
      assert.strictEqual(response.status, 200);
      const body = (yield* json(response)) as {
        name: string;
        description: string;
        supportedInterfaces: unknown;
        capabilities: { streaming: boolean };
        securitySchemes: Record<string, unknown>;
        securityRequirements: unknown;
      };
      assert.strictEqual(body.name, "Taylor");
      assert.strictEqual(body.description, "Plans trips.");
      assert.deepStrictEqual(body.supportedInterfaces, [
        {
          url: `https://env.example.com/api/a2a/${projectA}`,
          protocolBinding: "JSONRPC",
          protocolVersion: "1.0",
        },
      ]);
      assert.isTrue(body.capabilities.streaming);
      assert.deepStrictEqual(body.securitySchemes.apiKey, {
        apiKeySecurityScheme: {
          description: "An Environment API key for this project.",
          location: "header",
          name: "x-api-key",
        },
      });
      assert.property(body.securitySchemes.bearer, "httpAuthSecurityScheme");
      assert.property(body.securitySchemes.oauth2, "oauth2SecurityScheme");
      assert.deepStrictEqual(body.securityRequirements, [
        { schemes: { apiKey: { list: [] } } },
        { schemes: { bearer: { list: [] } } },
        { schemes: { oauth2: { list: [] } } },
      ]);

      yield* store.configure({
        ...settings,
        a2a: { ...a2a, requireAuthForCard: true },
        projectId: projectA,
      });
      assert.strictEqual((yield* send(card)).status, 401);
      assert.strictEqual((yield* send(card, { headers: { "x-api-key": secret } })).status, 200);
    }),
  ),
);
