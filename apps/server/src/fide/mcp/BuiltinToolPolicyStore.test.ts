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
import * as FideDatabase from "../persistence/FideDatabase.ts";
import { BuiltinToolPolicyStore } from "./BuiltinToolPolicyStore.ts";

const projectA = ProjectId.make("project-a");

// A fresh service instance over the same state directory, and so the same database file.
const makeStore = (base: string) =>
  Effect.gen(function* () {
    const context = yield* Layer.build(
      BuiltinToolPolicyStore.layer.pipe(
        Layer.provideMerge(FideDatabase.layer),
        Layer.provideMerge(ServerConfig.ServerConfig.layerTest(process.cwd(), base)),
        Layer.provide(NodeServices.layer),
      ),
    );
    return {
      store: Context.get(context, BuiltinToolPolicyStore),
      sql: Context.get(context, FideDatabase.FideDatabase).sql,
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

it.effect("keeps the environment policy independent of a project named environment", () =>
  run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const base = yield* fs.makeTempDirectoryScoped();
      const { store } = yield* makeStore(base);
      const named = ProjectId.make("environment");

      yield* store.set({ patch: { disabledGroups: ["html"] } });
      yield* store.set({ projectId: named, patch: { restrictToProject: true } });
      assert.deepStrictEqual(yield* store.get(), {
        environment: { disabledGroups: ["html"] },
        projects: { [named]: { restrictToProject: true } },
      });

      yield* store.set({ projectId: named, patch: { restrictToProject: null } });
      assert.deepStrictEqual(yield* store.get(), {
        environment: { disabledGroups: ["html"] },
        projects: {},
      });

      yield* store.set({ patch: { disabledGroups: null } });
      yield* store.set({ projectId: named, patch: { disabledGroups: ["html"] } });
      assert.deepStrictEqual(yield* store.get(), {
        environment: {},
        projects: { [named]: { disabledGroups: ["html"] } },
      });
    }),
  ),
);

it.effect("fails loudly on a malformed policy row", () =>
  run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const base = yield* fs.makeTempDirectoryScoped();
      const { store, sql } = yield* makeStore(base);
      yield* sql`
        INSERT INTO builtin_tool_policies (scope_key, policy_json)
        VALUES ('environment', ${JSON.stringify({ disabledGroups: ["nope"] })})
      `;

      const error = yield* Effect.flip(store.get());
      assert.include(error.problem, "builtin_tool_policies row");
      yield* sql`DELETE FROM builtin_tool_policies`;
      yield* sql`INSERT INTO builtin_tool_policies (scope_key, policy_json)
                 VALUES ('project:', '{}')`;
      const scopeError = yield* Effect.flip(store.get());
      assert.include(scopeError.problem, "builtin_tool_policies row");
    }),
  ),
);
