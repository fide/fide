import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import { PluginEditGrants } from "./PluginEditGrants.ts";
import { hashViewHtml, makePluginViewWatcher } from "./PluginViewWatcher.ts";

const run = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | Scope.Scope>) =>
  Effect.runPromise(Effect.scoped(effect).pipe(Effect.provide(NodeServices.layer)));

it("watches open bundled entry files with ref-counting and ignores empty mid-write files", () =>
  run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const viewsDir = path.join(root, "views");
      const entry = "views/index.html";
      const file = path.join(root, entry);
      yield* fs.makeDirectory(viewsDir, { recursive: true });
      yield* fs.writeFileString(file, "<p>v1</p>");

      const watcher = makePluginViewWatcher({ debounceMs: 25 });
      const initialHash = hashViewHtml("<p>v1</p>");

      const fiberA = yield* watcher
        .watch(root, entry, initialHash)
        .pipe(Stream.take(1), Stream.runCollect, Effect.forkChild);
      const fiberB = yield* watcher
        .watch(root, entry, initialHash)
        .pipe(Stream.take(1), Stream.runCollect, Effect.forkChild);

      // Wait briefly for both stream acquisitions to attach to the same shared watcher.
      yield* Effect.sleep("20 millis");
      assert.equal(watcher.activeWatcherCount(), 1);

      // Empty intermediate write (as during a Vite rebuild) must not emit.
      yield* fs.writeFileString(file, "   ");
      yield* Effect.sleep("50 millis");

      // Valid replacement emits the new contentHash to both subscribers.
      yield* fs.writeFileString(file, "<p>v2</p>");
      const [hashesA, hashesB] = yield* Effect.all([Fiber.join(fiberA), Fiber.join(fiberB)]);
      const expected = hashViewHtml("<p>v2</p>");
      assert.deepEqual([...hashesA], [expected]);
      assert.deepEqual([...hashesB], [expected]);

      // Closing the last subscriber tears down the OS watcher.
      assert.equal(watcher.activeWatcherCount(), 0);
    }),
  ));

it("scopes plugin edit grants per thread and revokes on plugin removal", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const grants = yield* PluginEditGrants.make;
      const threadA = ThreadId.make("thread-a");
      const threadB = ThreadId.make("thread-b");

      yield* grants.grant(threadA, "dice", "/plugins/dice");
      assert.deepEqual(yield* grants.rootsForThread(threadA), [
        { plugin: "dice", root: "/plugins/dice" },
      ]);
      assert.deepEqual(yield* grants.rootsForThread(threadB), []);

      yield* grants.revokePlugin("dice");
      assert.deepEqual(yield* grants.rootsForThread(threadA), []);
    }),
  ));
