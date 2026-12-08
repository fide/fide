import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import { ClientTokenService } from "./ClientTokenService.ts";

const projectA = ProjectId.make("project-a");
const projectB = ProjectId.make("project-b");
const thread1 = ThreadId.make("thread-1");
const thread2 = ThreadId.make("thread-2");

const setup = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const base = yield* fs.makeTempDirectoryScoped();
  const baseLayer = ServerConfig.ServerConfig.layerTest(process.cwd(), base).pipe(
    Layer.provideMerge(NodeServices.layer),
  );
  const context = yield* Layer.build(
    ClientTokenService.layer.pipe(
      Layer.provide(ServerSecretStore.layer.pipe(Layer.provide(NodeCrypto.layer))),
      Layer.provideMerge(baseLayer),
    ),
  );
  return { tokens: Context.get(context, ClientTokenService) };
});

const run = <A, E>(
  effect: Effect.Effect<A, E, FileSystem.FileSystem | import("effect/Scope").Scope>,
) => effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer));

it.effect(
  "mints and verifies a thread-scoped token, rejecting wrong project/thread and tampering",
  () =>
    run(
      Effect.gen(function* () {
        const { tokens } = yield* setup;
        const minted = yield* tokens.mintThreadToken({
          projectId: projectA,
          keyId: "key-1",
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
        assert.strictEqual(claims.keyId, "key-1");
        assert.strictEqual(claims.threadId, thread1);
        assert.deepStrictEqual(claims.metadata, { itinerary_id: "itin_123" });
        // The key's current access is read per request, never carried in the token.
        assert.notProperty(claims, "accessLevel");
        assert.notProperty(claims, "threadVisibility");

        const wrongProject = yield* Effect.flip(
          tokens.verifyThreadToken({ token: minted.token, projectId: projectB, threadId: thread1 }),
        );
        assert.strictEqual(wrongProject.code, "INVALID_TOKEN");

        const wrongThread = yield* Effect.flip(
          tokens.verifyThreadToken({ token: minted.token, projectId: projectA, threadId: thread2 }),
        );
        assert.strictEqual(wrongThread.code, "INVALID_TOKEN");

        const lastChar = minted.token.slice(-1);
        const tampered = yield* Effect.flip(
          tokens.verifyThreadToken({
            token: `${minted.token.slice(0, -1)}${lastChar === "A" ? "B" : "A"}`,
            projectId: projectA,
            threadId: thread1,
          }),
        );
        assert.strictEqual(tampered.code, "INVALID_TOKEN");
      }),
    ),
);
