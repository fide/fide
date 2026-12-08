import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type * as Scope from "effect/Scope";

import * as ServerConfig from "../../config.ts";
import { BuiltinToolPolicyStore } from "./BuiltinToolPolicyStore.ts";

const projectA = ProjectId.make("project-a");

// A fresh service instance over the same state directory.
const makeStore = (base: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const context = yield* Layer.build(
      BuiltinToolPolicyStore.layer.pipe(
        Layer.provideMerge(ServerConfig.ServerConfig.layerTest(process.cwd(), base)),
        Layer.provide(NodeServices.layer),
      ),
    );
    const config = Context.get(context, ServerConfig.ServerConfig);
    return {
      store: Context.get(context, BuiltinToolPolicyStore),
      recordFile: path.join(config.stateDir, "fide", "core-mcp-tools.json"),
    };
  });

const run = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | Scope.Scope>) =>
  effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer));

it.effect("starts empty, keeps patches across instances, and clears a project with null", () =>
  run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const base = yield* fs.makeTempDirectoryScoped();
      const { store } = yield* makeStore(base);

      assert.deepStrictEqual(yield* store.get(), { environment: {}, projects: {} });

      yield* store.set({ patch: { disabledGroups: ["html", "html"] } });
      yield* store.set({ projectId: projectA, patch: { restrictToProject: true } });
      yield* store.set({ projectId: projectA, patch: { disabledGroups: [] } });

      const reopened = (yield* makeStore(base)).store;
      assert.deepStrictEqual(yield* reopened.get(), {
        environment: { disabledGroups: ["html"] },
        projects: { [projectA]: { restrictToProject: true, disabledGroups: [] } },
      });

      yield* reopened.set({
        projectId: projectA,
        patch: { restrictToProject: null, disabledGroups: null },
      });
      assert.deepStrictEqual(yield* reopened.get(), {
        environment: { disabledGroups: ["html"] },
        projects: {},
      });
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
      yield* fs.writeFileString(
        recordFile,
        JSON.stringify({ version: 1, environment: { disabledGroups: ["nope"] }, projects: {} }),
      );

      const error = yield* Effect.flip(store.get());
      assert.include(error.problem, "is not a valid built-in tool policy");
    }),
  ),
);
