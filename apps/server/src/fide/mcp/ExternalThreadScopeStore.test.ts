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
import * as FideDatabase from "../persistence/FideDatabase.ts";
import { ExternalThreadScopeStore } from "./ExternalThreadScopeStore.ts";

const external = ThreadId.make("thread-external");
const child = ThreadId.make("thread-child");
const interactive = ThreadId.make("thread-interactive");
const other = ThreadId.make("thread-other");

// A fresh service instance over the same state directory, and so the same database file.
const makeStore = (base: string) =>
  Effect.gen(function* () {
    const context = yield* Layer.build(
      ExternalThreadScopeStore.layer.pipe(
        Layer.provideMerge(FideDatabase.layer),
        Layer.provideMerge(ServerConfig.ServerConfig.layerTest(process.cwd(), base)),
        Layer.provide(NodeServices.layer),
      ),
    );
    return {
      store: Context.get(context, ExternalThreadScopeStore),
      sql: Context.get(context, FideDatabase.FideDatabase).sql,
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

it.effect("fails loudly on a malformed thread row", () =>
  run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const base = yield* fs.makeTempDirectoryScoped();
      const { store, sql } = yield* makeStore(base);
      yield* sql`
        INSERT INTO external_threads (thread_id, externally_scoped, project_ids_json)
        VALUES (${external}, 1, '{ nope')
      `;

      const error = yield* Effect.flip(store.isExternal(external));
      assert.include(error.problem, "malformed");
      assert.include(error.problem, "fide/state.sqlite");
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

it.effect("keeps each fact independent and survives a restart with all four intact", () =>
  run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const base = yield* fs.makeTempDirectoryScoped();
      const projA = ProjectId.make("proj-a");
      yield* Effect.scoped(
        Effect.gen(function* () {
          const { store } = yield* makeStore(base);
          // Restricted but not external, and an empty scope stays distinct from none.
          yield* store.markScopedProjects(interactive, []);
          // External without an owner.
          yield* store.markExternal(other);
          // Every fact on one thread, recorded in any order, then re-marked without an owner.
          yield* store.markDetachedWorkRefused(external);
          yield* store.markScopedProjects(external, [projA, projA]);
          yield* store.markExternal(external, "key:a");
          yield* store.markExternal(external);
          yield* store.markDetachedWorkRefused(child);
        }),
      );

      const { store } = yield* makeStore(base);
      assert.isFalse(yield* store.isExternal(interactive));
      assert.deepEqual(Option.getOrUndefined(yield* store.getScopedProjects(interactive)), []);
      assert.isTrue(Option.isNone(yield* store.getOwner(interactive)));
      assert.isFalse(yield* store.refusesDetachedWork(interactive));

      assert.isTrue(yield* store.isExternal(other));
      assert.isTrue(Option.isNone(yield* store.getOwner(other)));
      assert.isTrue(Option.isNone(yield* store.getScopedProjects(other)));
      assert.isFalse(yield* store.refusesDetachedWork(other));

      assert.isTrue(yield* store.isExternal(external));
      assert.isTrue(yield* store.isOwnedBy(external, "key:a"));
      assert.deepEqual(Option.getOrUndefined(yield* store.getScopedProjects(external)), [projA]);
      assert.isTrue(yield* store.refusesDetachedWork(external));

      assert.isFalse(yield* store.isExternal(child));
      assert.isTrue(yield* store.refusesDetachedWork(child));
      assert.isTrue(Option.isNone(yield* store.getScopedProjects(child)));

      // A restricted parent that is not external still passes its restriction on.
      assert.isFalse(
        yield* store.inheritIfExternal(interactive, ThreadId.make("thread-grandchild")),
      );
      assert.deepEqual(
        Option.getOrUndefined(yield* store.getScopedProjects(ThreadId.make("thread-grandchild"))),
        [],
      );
    }),
  ),
);
