import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProjectId, ThreadId, type FideClientProjectSettings } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import { ClientAccessStore } from "./ClientAccessStore.ts";
import { ClientTokenService } from "./ClientTokenService.ts";

const projectA = ProjectId.make("project-a");
const projectB = ProjectId.make("project-b");
const thread1 = ThreadId.make("thread-1");
const thread2 = ThreadId.make("thread-2");

const settings: FideClientProjectSettings = {
  enabled: true,
  runtimeMode: "approval-required",
  turnLimitSeconds: 600,
  allowedOrigins: ["https://app.example.com"],
};

const setup = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const base = yield* fs.makeTempDirectoryScoped();
  const baseLayer = ServerConfig.ServerConfig.layerTest(process.cwd(), base).pipe(
    Layer.provideMerge(NodeServices.layer),
  );
  const storeLayer = ClientAccessStore.layer.pipe(Layer.provideMerge(baseLayer));
  const fullLayer = ClientTokenService.layer.pipe(
    Layer.provide(ServerSecretStore.layer.pipe(Layer.provide(NodeCrypto.layer))),
    Layer.provideMerge(storeLayer),
  );
  const ctx = yield* Layer.build(fullLayer);
  return {
    store: Context.get(ctx, ClientAccessStore),
    tokens: Context.get(ctx, ClientTokenService),
  };
});

const run = <A, E>(
  effect: Effect.Effect<A, E, FileSystem.FileSystem | import("effect/Scope").Scope>,
) => effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer));

it.effect(
  "mints and verifies a thread-scoped token, rejecting wrong project/thread and revoked keys",
  () =>
    run(
      Effect.gen(function* () {
        const { store, tokens } = yield* setup;
        yield* store.configure({ ...settings, projectId: projectA });
        const { key } = yield* store.createKey({
          name: "Catalina",
          scope: { kind: "projects", projectIds: [projectA] },
          threadVisibility: "own-threads",
          accessLevel: "auto",
        });

        const minted = yield* tokens.mintThreadToken({
          projectId: projectA,
          keyId: key.id,
          threadId: thread1,
          metadata: { itinerary_id: "itin_123" },
        });
        assert.isTrue(minted.token.startsWith("fclt_"));

        const claims = yield* tokens.verifyThreadToken({
          token: minted.token,
          projectId: projectA,
          threadId: thread1,
        });
        assert.strictEqual(claims.projectId, projectA);
        assert.strictEqual(claims.keyId, key.id);
        assert.strictEqual(claims.threadId, thread1);
        assert.deepStrictEqual(claims.metadata, { itinerary_id: "itin_123" });

        // Cross-project and cross-thread rejected
        const wrongProject = yield* Effect.flip(
          tokens.verifyThreadToken({ token: minted.token, projectId: projectB, threadId: thread1 }),
        );
        assert.strictEqual(wrongProject.code, "INVALID_TOKEN");

        const wrongThread = yield* Effect.flip(
          tokens.verifyThreadToken({ token: minted.token, projectId: projectA, threadId: thread2 }),
        );
        assert.strictEqual(wrongThread.code, "INVALID_TOKEN");

        // Tampered signature rejected
        const lastChar = minted.token.slice(-1);
        const tamperedChar = lastChar === "A" ? "B" : "A";
        const tampered = yield* Effect.flip(
          tokens.verifyThreadToken({
            token: `${minted.token.slice(0, -1)}${tamperedChar}`,
            projectId: projectA,
            threadId: thread1,
          }),
        );
        assert.strictEqual(tampered.code, "INVALID_TOKEN");

        // Revoking the minting key immediately invalidates existing thread tokens
        yield* store.revokeKey({ keyId: key.id });
        const revoked = yield* Effect.flip(
          tokens.verifyThreadToken({ token: minted.token, projectId: projectA, threadId: thread1 }),
        );
        assert.strictEqual(revoked.code, "KEY_REVOKED");
      }),
    ),
);

it.effect("rejects tokens when the project is disabled", () =>
  run(
    Effect.gen(function* () {
      const { store, tokens } = yield* setup;
      yield* store.configure({ ...settings, projectId: projectA });
      const { key } = yield* store.createKey({
        name: "Catalina",
        scope: { kind: "projects", projectIds: [projectA] },
        threadVisibility: "own-threads",
        accessLevel: "auto",
      });
      const minted = yield* tokens.mintThreadToken({
        projectId: projectA,
        keyId: key.id,
        threadId: thread1,
      });

      yield* store.configure({ ...settings, enabled: false, projectId: projectA });
      const disabled = yield* Effect.flip(
        tokens.verifyThreadToken({ token: minted.token, projectId: projectA, threadId: thread1 }),
      );
      assert.strictEqual(disabled.code, "KEY_REVOKED");
    }),
  ),
);
