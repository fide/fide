import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  ProjectId,
  ProviderInstanceId,
  type FideCreateEnvironmentApiKeyInput,
  type FideProjectA2ACard,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as ServerConfig from "../../config.ts";
import * as FideDatabase from "../persistence/FideDatabase.ts";
import { normalizeAllowedOrigins } from "./ClientAccessRpc.ts";
import { ClientAccessStore, type ClientAccessRevocationEvent } from "./ClientAccessStore.ts";
import { makeKeyInput } from "./ClientAccessStore.testkit.ts";

const projectA = ProjectId.make("project-a");
const projectB = ProjectId.make("project-b");
const projectC = ProjectId.make("project-c");

const card = (projectId: ProjectId, enabled = true): FideProjectA2ACard => ({
  projectId,
  enabled,
  title: "Taylor",
  description: "Plans trips from a client brief.",
  requireAuthForCard: false,
});

const projectKeyInput = (
  projectIds: ReadonlyArray<ProjectId>,
  name: string,
  overrides?: Partial<FideCreateEnvironmentApiKeyInput>,
) =>
  makeKeyInput({
    name,
    scope: { kind: "projects", projectIds: [...projectIds] },
    ...overrides,
  });

// A fresh service instance over the same state directory, and so the same database file.
const makeStore = (base: string) =>
  Effect.gen(function* () {
    const context = yield* Layer.build(
      ClientAccessStore.layer.pipe(
        Layer.provideMerge(FideDatabase.layer),
        Layer.provideMerge(ServerConfig.ServerConfig.layerTest(process.cwd(), base)),
        Layer.provide(NodeServices.layer),
      ),
    );
    return {
      store: Context.get(context, ClientAccessStore),
      sql: Context.get(context, FideDatabase.FideDatabase).sql,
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

it.effect("verifies project, multi-project, and environment keys on matching scopes", () =>
  run(
    Effect.gen(function* () {
      const { store } = yield* setup;
      const verify = (presented: string, projectId?: ProjectId) =>
        store.verifyKey({ presented, protocol: "sdk", projectId });

      const { key: singleKey, secret: singleSecret } = yield* store.createKey(
        projectKeyInput([projectA], "Single"),
      );
      assert.strictEqual(singleKey.prefix, `fide_key_${singleKey.id}_`);
      assert.isTrue(singleSecret.startsWith(singleKey.prefix));
      assert.isTrue(singleKey.enabled);
      assert.deepStrictEqual(singleKey.protocols, ["mcp", "sdk", "a2a"]);
      assert.deepStrictEqual(yield* verify(singleSecret, projectA), {
        ok: true,
        key: { ...singleKey, lastUsedAt: singleKey.createdAt },
      });
      assert.strictEqual((yield* verify(singleSecret)).ok, true);
      assert.deepStrictEqual(yield* verify(singleSecret, projectB), {
        ok: false,
        reason: "out-of-scope",
      });
      assert.deepStrictEqual(yield* verify(`${singleSecret.slice(0, -1)}A`, projectA), {
        ok: false,
        reason: "invalid",
      });
      assert.deepStrictEqual(yield* verify("not-a-key", projectA), {
        ok: false,
        reason: "invalid",
      });

      const { secret: multiSecret } = yield* store.createKey(
        projectKeyInput([projectA, projectB], "Multi"),
      );
      assert.isTrue((yield* verify(multiSecret, projectA)).ok);
      assert.isTrue((yield* verify(multiSecret, projectB)).ok);
      assert.isFalse((yield* verify(multiSecret, projectC)).ok);

      // An environment key reaches projects created after it.
      const { key: envKey, secret: envSecret } = yield* store.createKey(
        makeKeyInput({ name: "Env", threadVisibility: "all-threads", accessLevel: "full-access" }),
      );
      assert.strictEqual(envKey.prefix, `fide_key_${envKey.id}_`);
      assert.isTrue((yield* verify(envSecret, projectC)).ok);
    }),
  ),
);

it.effect("gates keys by protocol and rejects disabled keys with a clear reason", () =>
  run(
    Effect.gen(function* () {
      const { store } = yield* setup;
      const { key, secret } = yield* store.createKey(
        projectKeyInput([projectA], "SDK only", { protocols: ["sdk"] }),
      );
      const verify = (protocol: "mcp" | "sdk" | "a2a") =>
        store.verifyKey({ presented: secret, protocol, projectId: projectA });
      assert.isTrue((yield* verify("sdk")).ok);
      assert.deepStrictEqual(yield* verify("mcp"), { ok: false, reason: "protocol-not-enabled" });
      assert.deepStrictEqual(yield* verify("a2a"), { ok: false, reason: "protocol-not-enabled" });

      yield* store.updateKey({
        keyId: key.id,
        ...projectKeyInput([projectA], "SDK only", { protocols: ["sdk"], enabled: false }),
      });
      assert.deepStrictEqual(yield* verify("sdk"), { ok: false, reason: "disabled" });
      // Disabling keeps the key and its secret; re-enabling restores access.
      yield* store.updateKey({
        keyId: key.id,
        ...projectKeyInput([projectA], "SDK only", { protocols: ["sdk"] }),
      });
      assert.isTrue((yield* verify("sdk")).ok);
    }),
  ),
);

it.effect("allows an origin only while an enabled sdk key covering the project lists it", () =>
  run(
    Effect.gen(function* () {
      const { store } = yield* setup;
      const origin = "https://app.example.com";
      const allowed = (projectId: ProjectId, candidate = origin) =>
        store.isOriginAllowedForProject(projectId, candidate);

      assert.isFalse(yield* allowed(projectA));
      const { key } = yield* store.createKey(
        projectKeyInput([projectA], "Browser", { allowedOrigins: [origin] }),
      );
      assert.isTrue(yield* allowed(projectA));
      assert.isFalse(yield* allowed(projectB));
      assert.isFalse(yield* allowed(projectA, "https://other.example.com"));

      yield* store.updateKey({
        keyId: key.id,
        ...projectKeyInput([projectA], "Browser", {
          allowedOrigins: [origin],
          protocols: ["a2a"],
        }),
      });
      assert.isFalse(yield* allowed(projectA));
      yield* store.updateKey({
        keyId: key.id,
        ...projectKeyInput([projectA], "Browser", { allowedOrigins: [origin], enabled: false }),
      });
      assert.isFalse(yield* allowed(projectA));

      // An environment key covers projects created later.
      yield* store.createKey(makeKeyInput({ name: "Env", allowedOrigins: [origin] }));
      assert.isTrue(yield* allowed(projectC));
    }),
  ),
);

it.effect("never stores the secret and keeps keys and Agent Cards across a restart", () =>
  run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const base = yield* fs.makeTempDirectoryScoped();
      const { key, secret } = yield* Effect.scoped(
        Effect.gen(function* () {
          const { store, sql } = yield* makeStore(base);
          const created = yield* store.createKey(
            projectKeyInput([projectA], "Catalina", {
              turnLimitSeconds: 120,
              allowedOrigins: ["https://app.example.com"],
              modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
            }),
          );
          yield* store.configureA2ACard(card(projectA));
          const rows = yield* sql`SELECT * FROM api_keys`;
          assert.notInclude(JSON.stringify(rows), created.secret.slice(created.key.prefix.length));
          return created;
        }),
      );

      const reopened = yield* makeStore(base);
      const verified = yield* reopened.store.verifyKey({
        presented: secret,
        protocol: "sdk",
        projectId: projectA,
      });
      assert.deepStrictEqual(verified, {
        ok: true,
        key: { ...key, lastUsedAt: key.createdAt },
      });
      const listed = yield* reopened.store.list();
      assert.strictEqual(listed.keys[0]?.turnLimitSeconds, 120);
      assert.deepStrictEqual(listed.keys[0]?.allowedOrigins, ["https://app.example.com"]);
      assert.deepStrictEqual(listed.keys[0]?.modelSelection, key.modelSelection);
      assert.deepStrictEqual(listed.a2aCards, [card(projectA)]);
      assert.deepStrictEqual(
        yield* reopened.store.getA2ACard(projectA),
        Option.some(card(projectA)),
      );
      assert.isTrue(Option.isNone(yield* reopened.store.getA2ACard(projectB)));
    }),
  ),
);

it.effect(
  "emits revocation events on revoke, disable, and access loss, and for deleted projects",
  () =>
    run(
      Effect.gen(function* () {
        const { store } = yield* setup;
        const events: ClientAccessRevocationEvent[] = [];
        const unsubscribe = store.onAccessRevoked((event) => events.push(event));
        const base = (keyId: string, name: string) => ({
          keyId,
          ...projectKeyInput([projectA, projectB], name),
        });

        const { key } = yield* store.createKey(projectKeyInput([projectA, projectB], "Catalina"));
        // Rename, turn limit, model, and widening access/visibility/origins keep open streams.
        yield* store.updateKey({
          ...base(key.id, "Renamed"),
          turnLimitSeconds: 90,
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
          allowedOrigins: ["https://app.example.com"],
          accessLevel: "full-access",
          threadVisibility: "all-threads",
        });
        assert.deepStrictEqual(events, []);

        const reductions: ReadonlyArray<Partial<FideCreateEnvironmentApiKeyInput>> = [
          { enabled: false },
          { protocols: ["mcp", "sdk"] },
          { protocols: ["mcp", "a2a"] },
          { scope: { kind: "projects", projectIds: [projectA] } },
          { accessLevel: "read-only" },
          { threadVisibility: "own-threads" },
        ];
        for (const reduction of reductions) {
          // Restore full access first so each change is one reduction.
          yield* store.updateKey({
            ...base(key.id, "Renamed"),
            allowedOrigins: ["https://app.example.com"],
            accessLevel: "auto",
            threadVisibility: "all-threads",
          });
          events.length = 0;
          yield* store.updateKey({
            ...base(key.id, "Renamed"),
            allowedOrigins: ["https://app.example.com"],
            accessLevel: "auto",
            threadVisibility: "all-threads",
            ...reduction,
          });
          assert.deepStrictEqual(
            events,
            [{ kind: "key-revoked", keyId: key.id }],
            JSON.stringify(reduction),
          );
        }

        events.length = 0;
        yield* store.updateKey({ ...base(key.id, "Renamed"), allowedOrigins: [] });
        assert.deepStrictEqual(events, [{ kind: "key-revoked", keyId: key.id }]);

        events.length = 0;
        yield* store.revokeKey({ keyId: key.id });
        assert.deepStrictEqual(events, [{ kind: "key-revoked", keyId: key.id }]);
        unsubscribe();
      }),
    ),
);

it.effect("drops Agent Cards of deleted projects and fails closed on emptied keys", () =>
  run(
    Effect.gen(function* () {
      const { store } = yield* setup;
      const events: ClientAccessRevocationEvent[] = [];
      const unsubscribe = store.onAccessRevoked((event) => events.push(event));

      yield* store.configureA2ACard(card(projectA));
      yield* store.configureA2ACard(card(projectB));
      const { key: keyB, secret: secretB } = yield* store.createKey(
        projectKeyInput([projectB], "OnlyB"),
      );
      yield* store.retainProjects([projectA]);
      unsubscribe();

      assert.deepStrictEqual(events, [
        { kind: "a2a-disabled", projectId: projectB },
        { kind: "key-revoked", keyId: keyB.id },
      ]);
      assert.deepStrictEqual((yield* store.list()).a2aCards, [card(projectA)]);
      // Deleting projectB emptied keyB's scope: it never becomes environment-wide.
      assert.deepStrictEqual(
        yield* store.verifyKey({ presented: secretB, protocol: "sdk", projectId: projectB }),
        { ok: false, reason: "out-of-scope" },
      );
      assert.deepStrictEqual(yield* store.verifyKey({ presented: secretB, protocol: "mcp" }), {
        ok: false,
        reason: "out-of-scope",
      });
    }),
  ),
);

it.effect(
  "emits a2a-disabled only when an enabled Agent Card is switched off, and keeps its metadata",
  () =>
    run(
      Effect.gen(function* () {
        const { store } = yield* setup;
        const events: ClientAccessRevocationEvent[] = [];
        const unsubscribe = store.onAccessRevoked((event) => events.push(event));

        yield* store.configureA2ACard(card(projectA));
        yield* store.configureA2ACard(card(projectA, false));
        // Already off: turning it off again emits nothing.
        yield* store.configureA2ACard(card(projectA, false));
        yield* store.configureA2ACard(card(projectA));
        yield* store.configureA2ACard({ ...card(projectA), enabled: false });
        unsubscribe();

        assert.deepStrictEqual(events, [
          { kind: "a2a-disabled", projectId: projectA },
          { kind: "a2a-disabled", projectId: projectA },
        ]);
        assert.deepStrictEqual((yield* store.list()).a2aCards, [card(projectA, false)]);
      }),
    ),
);

it.effect("removes an Agent Card and emits a2a-disabled only when it was enabled", () =>
  run(
    Effect.gen(function* () {
      const { store } = yield* setup;
      const events: ClientAccessRevocationEvent[] = [];
      const unsubscribe = store.onAccessRevoked((event) => events.push(event));

      yield* store.configureA2ACard(card(projectA));
      yield* store.configureA2ACard(card(projectB, false));
      yield* store.removeA2ACard({ projectId: projectA });
      yield* store.removeA2ACard({ projectId: projectB });
      // Removing a missing card is a no-op.
      yield* store.removeA2ACard({ projectId: projectA });
      unsubscribe();

      assert.deepStrictEqual(events, [{ kind: "a2a-disabled", projectId: projectA }]);
      assert.deepStrictEqual((yield* store.list()).a2aCards, []);
      assert.isTrue(Option.isNone(yield* store.getA2ACard(projectA)));
    }),
  ),
);

it.effect("revokes a key, and fails loudly for unknown keys and duplicate names", () =>
  run(
    Effect.gen(function* () {
      const { store } = yield* setup;
      const { key, secret } = yield* store.createKey(projectKeyInput([projectA], "Catalina"));
      const duplicate = yield* Effect.flip(
        store.createKey(projectKeyInput([projectA], "Catalina")),
      );
      assert.include(duplicate.message, "already exists");
      assert.strictEqual((yield* store.list()).keys.length, 1);

      yield* store.revokeKey({ keyId: key.id });
      assert.deepStrictEqual(
        yield* store.verifyKey({ presented: secret, protocol: "sdk", projectId: projectA }),
        { ok: false, reason: "invalid" },
      );
      assert.isTrue(Option.isNone(yield* store.lookupKey(key.id)));
      const again = yield* Effect.flip(store.revokeKey({ keyId: key.id }));
      assert.include(again.message, "may already be revoked");
    }),
  ),
);

it.effect(
  "updates a key's settings, preserving its secret and prefix, and clears the model override",
  () =>
    run(
      Effect.gen(function* () {
        const { store } = yield* setup;
        const { key, secret } = yield* store.createKey(
          projectKeyInput([projectA], "Catalina", {
            modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
          }),
        );
        yield* store.createKey(projectKeyInput([projectA], "Other"));

        const widened = yield* store.updateKey({
          keyId: key.id,
          ...makeKeyInput({
            name: "Catalina v2",
            accessLevel: "full-access",
            threadVisibility: "all-threads",
            turnLimitSeconds: 45,
            protocols: ["sdk", "sdk"],
          }),
        });
        assert.strictEqual(widened.prefix, key.prefix);
        assert.strictEqual(widened.name, "Catalina v2");
        assert.deepStrictEqual(widened.scope, { kind: "environment" });
        assert.strictEqual(widened.accessLevel, "full-access");
        assert.strictEqual(widened.threadVisibility, "all-threads");
        assert.strictEqual(widened.turnLimitSeconds, 45);
        assert.deepStrictEqual(widened.protocols, ["sdk"]);
        assert.isUndefined(widened.modelSelection);
        assert.strictEqual(widened.createdAt, key.createdAt);

        const verified = yield* store.verifyKey({
          presented: secret,
          protocol: "sdk",
          projectId: projectB,
        });
        assert.isTrue(verified.ok);

        const dup = yield* Effect.flip(
          store.updateKey({ keyId: key.id, ...makeKeyInput({ name: "Other" }) }),
        );
        assert.include(dup.message, "already exists");
        const missing = yield* Effect.flip(
          store.updateKey({ keyId: "0000000000000000", ...makeKeyInput({ name: "Missing" }) }),
        );
        assert.include(missing.message, "was not found");
      }),
    ),
);

it.effect("fails loudly on a malformed key row", () =>
  run(
    Effect.gen(function* () {
      const { store, sql } = yield* setup;
      yield* sql`
        INSERT INTO api_keys (
          key_id, name, salt, hash, enabled, scope_json, thread_visibility, access_level,
          protocols_json, turn_limit_seconds, allowed_origins_json, created_at
        ) VALUES (
          '0123456789abcdef', 'Broken', 'salt', 'hash', 1, '{ nope', 'own-threads', 'auto',
          '["sdk"]', 600, '[]', '2026-12-10T00:00:00.000Z'
        )
      `;
      const error = yield* Effect.flip(store.list());
      assert.include(error.message, "malformed");
      assert.include(error.message, "fide/state.sqlite");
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

it.effect("records and throttles lastUsedAt on key verification", () =>
  run(
    Effect.gen(function* () {
      const { store, sql } = yield* setup;
      const { key, secret } = yield* store.createKey(projectKeyInput([projectA], "Catalina"));
      assert.isUndefined(key.lastUsedAt);

      yield* sql`CREATE TABLE touches (last_used_at TEXT)`;
      yield* sql`CREATE TRIGGER count_touches AFTER UPDATE OF last_used_at ON api_keys
        BEGIN INSERT INTO touches VALUES (NEW.last_used_at); END`;
      const verify = store.verifyKey({ presented: secret, protocol: "mcp" });
      const [first, ...concurrent] = yield* Effect.all([verify, verify, verify, verify] as const, {
        concurrency: "unbounded",
      });
      assert.isTrue(first.ok);
      if (!first.ok) return;
      assert.isString(first.key.lastUsedAt);
      assert.deepStrictEqual(concurrent, [first, first, first]);
      assert.strictEqual((yield* store.list()).keys[0]?.lastUsedAt, first.key.lastUsedAt);

      // An immediate repeat is throttled and keeps the same timestamp.
      assert.deepStrictEqual(yield* verify, first);
      assert.deepStrictEqual(yield* sql`SELECT * FROM touches`, [
        { last_used_at: first.key.lastUsedAt },
      ]);
    }),
  ),
);
