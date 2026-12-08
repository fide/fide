import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  ProjectId,
  type FideCreateEnvironmentApiKeyInput,
  type FideClientProjectSettings,
} from "@t3tools/contracts";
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
const projectC = ProjectId.make("project-c");

const settings: FideClientProjectSettings = {
  enabled: true,
  runtimeMode: "approval-required",
  turnLimitSeconds: 600,
  allowedOrigins: ["https://app.example.com"],
};

const projectKeyInput = (
  projectIds: ReadonlyArray<ProjectId>,
  name: string,
  overrides?: Partial<Pick<FideCreateEnvironmentApiKeyInput, "threadVisibility" | "accessLevel">>,
): FideCreateEnvironmentApiKeyInput => ({
  name,
  scope: { kind: "projects", projectIds: [...projectIds] },
  threadVisibility: overrides?.threadVisibility ?? "own-threads",
  accessLevel: overrides?.accessLevel ?? "auto",
});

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

it.effect("authenticates project, multi-project, and environment keys on matching scopes", () =>
  run(
    Effect.gen(function* () {
      const { store } = yield* setup;
      yield* store.configure({ ...settings, projectId: projectA });
      yield* store.configure({ ...settings, projectId: projectB });
      yield* store.configure({ ...settings, projectId: projectC });

      const { key: singleKey, secret: singleSecret } = yield* store.createKey(
        projectKeyInput([projectA], "Single"),
      );
      assert.strictEqual(singleKey.prefix, `fide_proj_${singleKey.id}_`);
      assert.isTrue(singleSecret.startsWith(singleKey.prefix));
      assert.deepStrictEqual(
        yield* store.authenticate(projectA, singleSecret),
        Option.some(singleKey),
      );
      assert.deepStrictEqual(yield* store.authenticateAny(singleSecret), Option.some(singleKey));
      assert.isTrue(yield* store.isKeyActive(projectA, singleKey.id));
      assert.isFalse(yield* store.isKeyActive(projectB, singleKey.id));
      assert.isTrue(Option.isNone(yield* store.authenticate(projectB, singleSecret)));
      assert.isTrue(
        Option.isNone(yield* store.authenticate(projectA, `${singleSecret.slice(0, -1)}A`)),
      );
      assert.isTrue(Option.isNone(yield* store.authenticate(projectA, "not-a-key")));

      const { key: multiKey, secret: multiSecret } = yield* store.createKey(
        projectKeyInput([projectA, projectB], "Multi"),
      );
      assert.deepStrictEqual(
        yield* store.authenticate(projectA, multiSecret),
        Option.some(multiKey),
      );
      assert.deepStrictEqual(
        yield* store.authenticate(projectB, multiSecret),
        Option.some(multiKey),
      );
      assert.isTrue(Option.isNone(yield* store.authenticate(projectC, multiSecret)));

      const { key: envKey, secret: envSecret } = yield* store.createKey({
        name: "Env",
        scope: { kind: "environment" },
        threadVisibility: "all-threads",
        accessLevel: "full-access",
      });
      assert.strictEqual(envKey.prefix, `fide_env_${envKey.id}_`);
      assert.deepStrictEqual(yield* store.authenticate(projectC, envSecret), Option.some(envKey));
      assert.deepStrictEqual(yield* store.authenticateAny(envSecret), Option.some(envKey));

      yield* store.configure({ ...settings, enabled: false, projectId: projectA });
      assert.isTrue(Option.isNone(yield* store.authenticate(projectA, singleSecret)));
      assert.isFalse(yield* store.isKeyActive(projectA, singleKey.id));
      // MCP key auth still works when a project's Client API is disabled.
      assert.deepStrictEqual(yield* store.authenticateAny(singleSecret), Option.some(singleKey));
    }),
  ),
);

it.effect("never writes the secret and keeps keys across a fresh service instance", () =>
  run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { base, store, recordFile } = yield* setup;
      yield* store.configure({ ...settings, projectId: projectA });
      const { key, secret } = yield* store.createKey(projectKeyInput([projectA], "Catalina"));

      const text = yield* fs.readFileString(recordFile);
      assert.notInclude(text, secret.slice(key.prefix.length));
      assert.strictEqual((yield* fs.stat(recordFile)).mode & 0o777, 0o600);

      const reopened = yield* makeStore(base);
      assert.deepStrictEqual(
        yield* reopened.store.authenticate(projectA, secret),
        Option.some(key),
      );
      const { projects, keys } = yield* reopened.store.list();
      assert.deepStrictEqual(projects[0]?.keys, [key]);
      assert.deepStrictEqual(keys, [key]);
      assert.deepStrictEqual(projects[0]?.allowedOrigins, ["https://app.example.com"]);
      assert.strictEqual(projects[0]?.turnLimitSeconds, 600);
    }),
  ),
);

it.effect(
  "emits revocation events on key revoke, project disable, and retainProjects (failing closed on empty project set)",
  () =>
    run(
      Effect.gen(function* () {
        const { store } = yield* setup;
        const events: ClientAccessRevocationEvent[] = [];
        const unsubscribe = store.onAccessRevoked((event) => events.push(event));

        yield* store.configure({ ...settings, projectId: projectA });
        yield* store.configure({ ...settings, projectId: projectB });
        const { key: keyA } = yield* store.createKey(projectKeyInput([projectA], "Catalina"));
        const { key: keyB, secret: secretB } = yield* store.createKey(
          projectKeyInput([projectB], "OnlyB"),
        );

        yield* store.revokeKey({ keyId: keyA.id });
        yield* store.configure({ ...settings, enabled: false, projectId: projectA });
        yield* store.retainProjects([projectA]);
        unsubscribe();

        assert.deepStrictEqual(events, [
          { kind: "key-revoked", keyId: keyA.id },
          { kind: "project-disabled", projectId: projectA },
          { kind: "project-disabled", projectId: projectB },
          { kind: "key-revoked", keyId: keyB.id },
        ]);
        // Deleting projectB emptied keyB's scope -> fails closed (never becomes environment-wide).
        assert.isTrue(Option.isNone(yield* store.authenticateAny(secretB)));
        assert.isFalse(yield* store.isKeyActiveAny(keyB.id));
      }),
    ),
);

const a2a = {
  title: "Taylor",
  description: "Plans trips from a client brief.",
  requireAuthForCard: false,
} as const;

it.effect("migrates a v1 record file (existing keys become single-project own-threads keys)", () =>
  run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { store, recordFile } = yield* setup;
      yield* fs.makeDirectory(path.dirname(recordFile), { recursive: true });
      yield* fs.writeFileString(
        recordFile,
        JSON.stringify({
          version: 1,
          projects: [
            {
              ...settings,
              projectId: projectA,
              keys: [
                {
                  id: "0123456789abcdef",
                  name: "Legacy",
                  salt: "AAAAAAAAAAAAAAAAAAAAAA",
                  hash: "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB",
                  createdAt: "2026-12-01T00:00:00.000Z",
                },
              ],
            },
          ],
        }),
      );
      const { projects, keys } = yield* store.list();
      assert.strictEqual(projects[0]?.enabled, true);
      assert.isFalse(projects[0] !== undefined && "a2a" in projects[0]);
      assert.strictEqual(keys.length, 1);
      assert.deepStrictEqual(keys[0]?.scope, { kind: "projects", projectIds: [projectA] });
      assert.strictEqual(keys[0]?.threadVisibility, "own-threads");
      assert.strictEqual(keys[0]?.accessLevel, settings.runtimeMode);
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

it.effect("revokes a key, and fails loudly for unknown keys and duplicate names", () =>
  run(
    Effect.gen(function* () {
      const { store } = yield* setup;
      yield* store.configure({ ...settings, projectId: projectA });
      const { key, secret } = yield* store.createKey(projectKeyInput([projectA], "Catalina"));
      const duplicate = yield* Effect.flip(
        store.createKey(projectKeyInput([projectA], "Catalina")),
      );
      assert.include(duplicate.message, "already exists");

      yield* store.revokeKey({ keyId: key.id });
      assert.isTrue(Option.isNone(yield* store.authenticate(projectA, secret)));
      assert.isFalse(yield* store.isKeyActive(projectA, key.id));
      const again = yield* Effect.flip(store.revokeKey({ keyId: key.id }));
      assert.include(again.message, "may already be revoked");
    }),
  ),
);

it.effect(
  "updates key name, scope, permissions, and thread visibility while keeping the secret valid",
  () =>
    run(
      Effect.gen(function* () {
        const { store } = yield* setup;
        yield* store.configure({ ...settings, projectId: projectA });
        yield* store.configure({ ...settings, projectId: projectB });
        const { key, secret } = yield* store.createKey(projectKeyInput([projectA], "Catalina"));
        yield* store.createKey(projectKeyInput([projectA], "Other"));

        const events: ClientAccessRevocationEvent[] = [];
        const unsubscribe = store.onAccessRevoked((event) => events.push(event));

        // Pure rename keeps active streams untouched.
        const renamed = yield* store.updateKey({
          keyId: key.id,
          name: "Catalina v2",
          scope: { kind: "projects", projectIds: [projectA] },
          accessLevel: "auto",
          threadVisibility: "own-threads",
        });
        assert.strictEqual(renamed.name, "Catalina v2");
        assert.strictEqual(renamed.prefix, key.prefix);
        assert.deepStrictEqual(events, []);

        // Switching from project-scoped to environment-scoped preserves prefix and keeps the original secret working.
        const widened = yield* store.updateKey({
          keyId: key.id,
          name: "Catalina v2",
          scope: { kind: "environment" },
          accessLevel: "full-access",
          threadVisibility: "all-threads",
        });
        assert.strictEqual(widened.prefix, key.prefix);
        assert.deepStrictEqual(widened.scope, { kind: "environment" });
        assert.strictEqual(widened.accessLevel, "full-access");
        assert.strictEqual(widened.threadVisibility, "all-threads");
        assert.deepStrictEqual(events, [{ kind: "key-revoked", keyId: key.id }]);

        const authB = yield* store.authenticate(projectB, secret);
        assert.isTrue(Option.isSome(authB));
        if (Option.isSome(authB)) {
          assert.strictEqual(authB.value.id, key.id);
          assert.strictEqual(authB.value.accessLevel, "full-access");
          assert.strictEqual(authB.value.threadVisibility, "all-threads");
        }

        // Duplicate name against another key fails loudly.
        const dup = yield* Effect.flip(
          store.updateKey({
            keyId: key.id,
            name: "Other",
            scope: { kind: "environment" },
            accessLevel: "full-access",
            threadVisibility: "all-threads",
          }),
        );
        assert.include(dup.message, "already exists");

        // Unknown key fails loudly.
        const missing = yield* Effect.flip(
          store.updateKey({
            keyId: "0000000000000000",
            name: "Missing",
            scope: { kind: "environment" },
            accessLevel: "auto",
            threadVisibility: "own-threads",
          }),
        );
        assert.include(missing.message, "was not found");

        unsubscribe();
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
