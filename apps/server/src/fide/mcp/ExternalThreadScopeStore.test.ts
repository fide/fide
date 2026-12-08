import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as Scope from "effect/Scope";

import * as ServerConfig from "../../config.ts";
import { ExternalThreadScopeStore } from "./ExternalThreadScopeStore.ts";

const external = ThreadId.make("thread-external");
const child = ThreadId.make("thread-child");
const interactive = ThreadId.make("thread-interactive");
const other = ThreadId.make("thread-other");

// A fresh service instance over the same state directory.
const makeStore = (base: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const context = yield* Layer.build(
      ExternalThreadScopeStore.layer.pipe(
        Layer.provideMerge(ServerConfig.ServerConfig.layerTest(process.cwd(), base)),
        Layer.provide(NodeServices.layer),
      ),
    );
    const config = Context.get(context, ServerConfig.ServerConfig);
    return {
      store: Context.get(context, ExternalThreadScopeStore),
      recordFile: path.join(config.stateDir, "fide", "external-thread-scopes.json"),
    };
  });

const run = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | Scope.Scope>) =>
  effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer));

it.effect("marks threads, passes the mark only to children of marked threads, and keeps it", () =>
  run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const base = yield* fs.makeTempDirectoryScoped();
      const { store } = yield* makeStore(base);

      assert.isFalse(yield* store.isExternal(external));
      yield* store.markExternal(external);
      assert.isTrue(yield* store.inheritIfExternal(external, child));
      assert.isFalse(yield* store.inheritIfExternal(interactive, other));

      const reopened = (yield* makeStore(base)).store;
      assert.isTrue(yield* reopened.isExternal(external));
      assert.isTrue(yield* reopened.isExternal(child));
      assert.isFalse(yield* reopened.isExternal(interactive));
      assert.isFalse(yield* reopened.isExternal(other));
    }),
  ),
);

it.effect("fails loudly on a record it cannot decode", () =>
  run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const base = yield* fs.makeTempDirectoryScoped();
      const { store, recordFile } = yield* makeStore(base);
      yield* fs.makeDirectory(path.dirname(recordFile), { recursive: true });
      yield* fs.writeFileString(recordFile, "{");

      const error = yield* Effect.flip(store.isExternal(external));
      assert.include(error.problem, "is not a valid external thread record");
    }),
  ),
);

it.effect("isolates thread ownership by credentialId and inherits owner + project scope", () =>
  run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const base = yield* fs.makeTempDirectoryScoped();
      const { store } = yield* makeStore(base);
      const projA = ProjectId.make("proj-a");

      yield* store.markExternal(external, "key:a");
      yield* store.markScopedProjects(external, [projA]);
      assert.isTrue(yield* store.isOwnedBy(external, "key:a"));
      assert.isFalse(yield* store.isOwnedBy(external, "key:b"));

      assert.isTrue(yield* store.inheritIfExternal(external, child));
      const reopened = (yield* makeStore(base)).store;
      assert.isTrue(yield* reopened.isOwnedBy(child, "key:a"));
      assert.isFalse(yield* reopened.isOwnedBy(child, "key:b"));
      assert.deepEqual(Option.getOrUndefined(yield* reopened.getScopedProjects(child)), [projA]);

      // Legacy external threads without a recorded owner fail closed on credential checks.
      yield* reopened.markExternal(other);
      assert.isTrue(yield* reopened.isExternal(other));
      assert.isFalse(yield* reopened.isOwnedBy(other, "key:a"));
    }),
  ),
);

it.effect("keeps the detached-work refusal apart from external status, and passes it on", () =>
  run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const base = yield* fs.makeTempDirectoryScoped();
      const { store } = yield* makeStore(base);

      yield* store.markDetachedWorkRefused(external);
      assert.isFalse(yield* store.isExternal(external));
      // A refusing parent passes the refusal on even though it is not external.
      assert.isFalse(yield* store.inheritIfExternal(external, child));

      const reopened = (yield* makeStore(base)).store;
      assert.isTrue(yield* reopened.refusesDetachedWork(external));
      assert.isTrue(yield* reopened.refusesDetachedWork(child));
      assert.isFalse(yield* reopened.isExternal(child));
      assert.isFalse(yield* reopened.refusesDetachedWork(interactive));
    }),
  ),
);
