import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProjectId, type FideProjectA2ACard } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import { HttpRouter } from "effect/http";

import * as ServerConfig from "../../config.ts";
import * as ServerHttp from "../../http.ts";
// `../client/*` is reserved for forge UI entries by lint, so name the folder from `src/`.
import * as FideDatabase from "../../fide/persistence/FideDatabase.ts";
import { ClientAccessStore } from "../../fide/client/ClientAccessStore.ts";
import { makeKeyInput } from "../../fide/client/ClientAccessStore.testkit.ts";
import { HeadlessTurnRunner } from "../../fide/client/HeadlessTurnRunner.ts";
import * as A2AServer from "./A2AServer.ts";

const projectA = ProjectId.make("project-a");
const projectB = ProjectId.make("project-b");

const agentCard = (
  projectId: ProjectId,
  overrides?: Partial<FideProjectA2ACard>,
): FideProjectA2ACard => ({
  projectId,
  enabled: true,
  title: "Taylor",
  description: "Plans trips.",
  requireAuthForCard: false,
  ...overrides,
});
const a2aKey = (projectId: ProjectId, name = "Caller") =>
  makeKeyInput({
    name,
    scope: { kind: "projects", projectIds: [projectId] },
    protocols: ["a2a"],
  });

const makeHarness = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const base = yield* fs.makeTempDirectoryScoped();
  const ctx = yield* Layer.build(
    ClientAccessStore.layer.pipe(
      Layer.provide(FideDatabase.layerMemory),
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

it.effect("hides projects without an enabled Agent Card, and refuses browsers before CORS", () =>
  run(
    Effect.gen(function* () {
      const { store, send } = yield* makeHarness;
      const cardPath = `/a2a/${projectA}/.well-known/agent-card.json`;

      assert.strictEqual((yield* send(cardPath)).status, 404);
      assert.strictEqual((yield* send(`/a2a/${projectA}`)).status, 404);
      // A key that covers the project does not serve A2A without an Agent Card.
      const { secret } = yield* store.createKey(a2aKey(projectA));
      assert.strictEqual((yield* send(cardPath)).status, 404);
      assert.strictEqual(
        (yield* send(`/a2a/${projectA}`, rpc({ "x-api-key": secret, "a2a-version": "1.0" })))
          .status,
        404,
      );
      // A disabled Agent Card keeps its metadata but serves nothing.
      yield* store.configureA2ACard(agentCard(projectA, { enabled: false }));
      assert.strictEqual((yield* send(cardPath)).status, 404);
      assert.strictEqual((yield* send(`/a2a/${projectA}`)).status, 404);

      yield* store.configureA2ACard(agentCard(projectA));
      for (const response of [
        yield* send(
          `/a2a/${projectA}`,
          rpc({ origin: "https://app.example.com", "x-api-key": secret, "a2a-version": "1.0" }),
        ),
        yield* send(cardPath, { headers: { origin: "https://app.example.com" } }),
        yield* send(`/a2a/${projectA}`, { headers: { origin: "https://app.example.com" } }),
        yield* send(`/a2a/${projectA}`, {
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

it.effect("serves A2A without any Client SDK key, and an SDK key does not serve A2A", () =>
  run(
    Effect.gen(function* () {
      const { store, send } = yield* makeHarness;
      yield* store.configureA2ACard(agentCard(projectA));
      const { secret: a2aSecret } = yield* store.createKey(a2aKey(projectA));
      const { secret: sdkSecret } = yield* store.createKey({
        ...a2aKey(projectA, "SDK"),
        protocols: ["sdk"],
        allowedOrigins: ["https://app.example.com"],
      });
      const call = (secret: string) =>
        send(`/a2a/${projectA}`, rpc({ "x-api-key": secret, "a2a-version": "1.0" }));

      assert.strictEqual((yield* call(a2aSecret)).status, 200);
      assert.strictEqual((yield* call(sdkSecret)).status, 403);

      // Turning the Agent Card off does not touch the SDK key, and back on restores A2A.
      yield* store.configureA2ACard(agentCard(projectA, { enabled: false }));
      assert.strictEqual((yield* call(a2aSecret)).status, 404);
      assert.isTrue(yield* store.isOriginAllowedForProject(projectA, "https://app.example.com"));
      yield* store.configureA2ACard(agentCard(projectA));
      assert.strictEqual((yield* call(a2aSecret)).status, 200);
    }),
  ),
);

it.effect("rejects keys that are disabled, lack a2a, or do not cover the project", () =>
  run(
    Effect.gen(function* () {
      const { store, send } = yield* makeHarness;
      yield* store.configureA2ACard(agentCard(projectA));
      const { key, secret } = yield* store.createKey(a2aKey(projectA));
      const { secret: mcpOnly } = yield* store.createKey({
        ...a2aKey(projectA, "MCP"),
        protocols: ["mcp", "sdk"],
      });
      const { secret: elsewhere } = yield* store.createKey(a2aKey(projectB, "Other"));
      const call = (presented: string) =>
        send(`/a2a/${projectA}`, rpc({ "x-api-key": presented, "a2a-version": "1.0" }));

      assert.strictEqual((yield* call(mcpOnly)).status, 403);
      assert.strictEqual((yield* call(elsewhere)).status, 403);
      assert.strictEqual((yield* call("fide_key_0123456789abcdef_bad")).status, 401);

      assert.strictEqual((yield* call(secret)).status, 200);
      yield* store.updateKey({ keyId: key.id, ...a2aKey(projectA), enabled: false });
      const disabled = yield* call(secret);
      assert.strictEqual(disabled.status, 401);
      yield* store.updateKey({ keyId: key.id, ...a2aKey(projectA) });
      assert.strictEqual((yield* call(secret)).status, 200);
    }),
  ),
);

it.effect("authenticates per project and requires A2A-Version 1.0 on JSON-RPC calls", () =>
  run(
    Effect.gen(function* () {
      const { store, send } = yield* makeHarness;
      yield* store.configureA2ACard(agentCard(projectA));
      yield* store.configureA2ACard(agentCard(projectB));
      const { secret } = yield* store.createKey(a2aKey(projectA));
      const { secret: otherSecret } = yield* store.createKey(a2aKey(projectB, "Caller B"));
      const endpoint = `/a2a/${projectA}`;

      assert.strictEqual((yield* send(endpoint, rpc({ "a2a-version": "1.0" }))).status, 401);
      assert.strictEqual(
        (yield* send(endpoint, rpc({ "x-api-key": otherSecret, "a2a-version": "1.0" }))).status,
        403,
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
      yield* store.configureA2ACard(agentCard(projectA));
      const { secret } = yield* store.createKey(a2aKey(projectA));
      const cardPath = `/a2a/${projectA}/.well-known/agent-card.json`;

      const wrongUrl = yield* send(`/a2a/${projectA}`);
      assert.strictEqual(wrongUrl.status, 405);
      assert.strictEqual(wrongUrl.headers.get("allow"), "POST, OPTIONS");
      assert.match(wrongUrl.headers.get("content-type") ?? "", /^application\/json\b/);
      assert.deepInclude(yield* json(wrongUrl), {
        error: {
          code: "METHOD_NOT_ALLOWED",
          message: `This is the A2A JSON-RPC endpoint. To fetch the Agent Card, use GET ${cardPath}.`,
        },
      });

      const response = yield* send(cardPath, {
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
          url: `https://env.example.com/a2a/${projectA}`,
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

      yield* store.configureA2ACard(agentCard(projectA, { requireAuthForCard: true }));
      assert.strictEqual((yield* send(cardPath)).status, 401);
      assert.strictEqual((yield* send(cardPath, { headers: { "x-api-key": secret } })).status, 200);
    }),
  ),
);
