import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProjectId, type FideClientProjectSettings } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as ServerConfig from "../../config.ts";
import { normalizeAllowedOrigins } from "./ClientAccessRpc.ts";
import { ClientAccessStore, type ClientAccessRevocationEvent } from "./ClientAccessStore.ts";

const projectA = ProjectId.make("project-a");
const projectB = ProjectId.make("project-b");

const settings: FideClientProjectSettings = {
  enabled: true,
  runtimeMode: "approval-required",
  turnLimitSeconds: 600,
  allowedOrigins: ["https://app.example.com"],
};

// A fresh service instance over the same state directory.
const makeStore = (base: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const context = yield* Layer.build(
      ClientAccessStore.layer.pipe(
        Layer.provideMerge(ServerConfig.ServerConfig.layerTest(process.cwd(), base)),
        Layer.provide(NodeServices.layer),
      ),
    );
    const config = Context.get(context, ServerConfig.ServerConfig);
    return {
      store: Context.get(context, ClientAccessStore),
      recordFile: path.join(config.stateDir, "fide", "client-access.json"),
    };
  });

const setup = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const base = yield* fs.makeTempDirectoryScoped();
  return { base, ...(yield* makeStore(base)) };
});

const run = <A, E>(
  effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | import("effect/Scope").Scope>,
) => effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer));

it.effect("authenticates only a created key, only on its own enabled project", () =>
  run(
    Effect.gen(function* () {
      const { store } = yield* setup;
      yield* store.configure({ ...settings, projectId: projectA });
      yield* store.configure({ ...settings, projectId: projectB });
      const { key, secret } = yield* store.createKey({ projectId: projectA, name: "Catalina" });

      assert.strictEqual(key.prefix, `fide_proj_${key.id}_`);
      assert.isTrue(secret.startsWith(key.prefix));
      assert.deepStrictEqual(yield* store.authenticate(projectA, secret), Option.some(key));
      assert.isTrue(yield* store.isKeyActive(projectA, key.id));
      assert.isFalse(yield* store.isKeyActive(projectB, key.id));
      assert.isTrue(Option.isNone(yield* store.authenticate(projectB, secret)));
      assert.isTrue(Option.isNone(yield* store.authenticate(projectA, `${secret.slice(0, -1)}A`)));
      assert.isTrue(Option.isNone(yield* store.authenticate(projectA, "not-a-key")));

      yield* store.configure({ ...settings, enabled: false, projectId: projectA });
      assert.isTrue(Option.isNone(yield* store.authenticate(projectA, secret)));
      assert.isFalse(yield* store.isKeyActive(projectA, key.id));
    }),
  ),
);

it.effect("never writes the secret and keeps keys across a fresh service instance", () =>
  run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { base, store, recordFile } = yield* setup;
      yield* store.configure({ ...settings, projectId: projectA });
      const { key, secret } = yield* store.createKey({ projectId: projectA, name: "Catalina" });

      const text = yield* fs.readFileString(recordFile);
      assert.notInclude(text, secret.slice(key.prefix.length));
      assert.strictEqual((yield* fs.stat(recordFile)).mode & 0o777, 0o600);

      const reopened = yield* makeStore(base);
      assert.deepStrictEqual(
        yield* reopened.store.authenticate(projectA, secret),
        Option.some(key),
      );
      const [entry] = yield* reopened.store.list();
      assert.deepStrictEqual(entry?.keys, [key]);
      assert.deepStrictEqual(entry?.allowedOrigins, ["https://app.example.com"]);
      assert.strictEqual(entry?.turnLimitSeconds, 600);
    }),
  ),
);

it.effect(
  "emits revocation events immediately on key revoke, project disable, and retainProjects",
  () =>
    run(
      Effect.gen(function* () {
        const { store } = yield* setup;
        const events: ClientAccessRevocationEvent[] = [];
        const unsubscribe = store.onAccessRevoked((event) => events.push(event));

        yield* store.configure({ ...settings, projectId: projectA });
        yield* store.configure({ ...settings, projectId: projectB });
        const { key } = yield* store.createKey({ projectId: projectA, name: "Catalina" });

        yield* store.revokeKey({ projectId: projectA, keyId: key.id });
        yield* store.configure({ ...settings, enabled: false, projectId: projectA });
        yield* store.retainProjects([projectA]);
        unsubscribe();

        assert.deepStrictEqual(events, [
          { kind: "key-revoked", projectId: projectA, keyId: key.id },
          { kind: "project-disabled", projectId: projectA },
          { kind: "project-disabled", projectId: projectB },
        ]);
      }),
    ),
);

const a2a = {
  title: "Taylor",
  description: "Plans trips from a client brief.",
  requireAuthForCard: false,
} as const;

it.effect("loads a record written before A2A settings existed with A2A off", () =>
  run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { store, recordFile } = yield* setup;
      yield* fs.makeDirectory(path.dirname(recordFile), { recursive: true });
      yield* fs.writeFileString(
        recordFile,
        JSON.stringify({ version: 1, projects: [{ ...settings, projectId: projectA, keys: [] }] }),
      );
      const [entry] = yield* store.list();
      assert.strictEqual(entry?.enabled, true);
      assert.isFalse(entry !== undefined && "a2a" in entry);
    }),
  ),
);

it.effect("keeps A2A settings across a fresh service instance", () =>
  run(
    Effect.gen(function* () {
      const { base, store } = yield* setup;
      yield* store.configure({ ...settings, a2a, projectId: projectA });
      const reopened = yield* makeStore(base);
      const entry = yield* reopened.store.get(projectA);
      assert.deepStrictEqual(
        Option.map(entry, (value) => value.a2a),
        Option.some(a2a),
      );
    }),
  ),
);

it.effect("emits a2a-disabled when A2A is removed, and project-disabled when the project is", () =>
  run(
    Effect.gen(function* () {
      const { store } = yield* setup;
      const events: ClientAccessRevocationEvent[] = [];
      const unsubscribe = store.onAccessRevoked((event) => events.push(event));

      yield* store.configure({ ...settings, a2a, projectId: projectA });
      yield* store.configure({ ...settings, projectId: projectA });
      // Already off: removing it again emits nothing.
      yield* store.configure({ ...settings, projectId: projectA });
      yield* store.configure({ ...settings, a2a, projectId: projectA });
      // Disabling the project ends every stream, so it is reported once, as project-disabled.
      yield* store.configure({ ...settings, enabled: false, projectId: projectA });
      unsubscribe();

      assert.deepStrictEqual(events, [
        { kind: "a2a-disabled", projectId: projectA },
        { kind: "project-disabled", projectId: projectA },
      ]);
    }),
  ),
);

it.effect("revokes a key, and fails loudly for unknown keys, projects, and duplicate names", () =>
  run(
    Effect.gen(function* () {
      const { store } = yield* setup;
      const notConfigured = yield* Effect.flip(
        store.createKey({ projectId: projectA, name: "Catalina" }),
      );
      assert.include(notConfigured.message, "configure it before creating keys");

      yield* store.configure({ ...settings, projectId: projectA });
      const { key, secret } = yield* store.createKey({ projectId: projectA, name: "Catalina" });
      const duplicate = yield* Effect.flip(
        store.createKey({ projectId: projectA, name: "Catalina" }),
      );
      assert.include(duplicate.message, "already has a Client API key named");

      yield* store.revokeKey({ projectId: projectA, keyId: key.id });
      assert.isTrue(Option.isNone(yield* store.authenticate(projectA, secret)));
      assert.isFalse(yield* store.isKeyActive(projectA, key.id));
      const again = yield* Effect.flip(store.revokeKey({ projectId: projectA, keyId: key.id }));
      assert.include(again.message, "may already be revoked");
    }),
  ),
);

it.effect("fails loudly naming a corrupt record file", () =>
  run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { store, recordFile } = yield* setup;
      yield* fs.makeDirectory(path.dirname(recordFile), { recursive: true });
      yield* fs.writeFileString(recordFile, "{ nope");
      const error = yield* Effect.flip(store.list());
      assert.include(error.message, recordFile);
      assert.include(error.message, "Fix or delete the file");
    }),
  ),
);

it("validates and deduplicates allowedOrigins", () => {
  assert.deepStrictEqual(
    normalizeAllowedOrigins([
      "https://app.example.com/",
      "http://localhost:5173",
      "https://app.example.com",
    ]),
    { ok: true, origins: ["https://app.example.com", "http://localhost:5173"] },
  );
  const withPath = normalizeAllowedOrigins(["https://app.example.com/chat"]);
  assert.isFalse(withPath.ok);
  const badProto = normalizeAllowedOrigins(["ftp://app.example.com"]);
  assert.isFalse(badProto.ok);
  const notUrl = normalizeAllowedOrigins(["not-a-url"]);
  assert.isFalse(notUrl.ok);
});
