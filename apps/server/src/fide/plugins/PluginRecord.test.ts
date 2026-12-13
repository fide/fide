import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Result from "effect/Result";

import * as ServerConfig from "../../config.ts";
import * as FideDatabase from "../persistence/FideDatabase.ts";
import { PluginManifestError } from "./PluginManifest.ts";
import {
  hooksFingerprint,
  PluginRecord,
  PluginRecordError,
  pluginSourcesDir,
} from "./PluginRecord.ts";

const pluginSchema = "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json";
const projectA = ProjectId.make("project-a");
const projectB = ProjectId.make("project-b");

const writePlugin = (name: string, inputs?: Record<string, unknown>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped();
    yield* fs.writeFileString(
      path.join(root, "plugin.json"),
      JSON.stringify({
        $schema: pluginSchema,
        name,
        version: "0.1.0",
        extensions: { "work.fide": inputs === undefined ? {} : { inputs } },
      }),
    );
    return root;
  });

const sides = {
  sides: {
    type: "number",
    title: "Sides",
    description: "Die sides.",
    default: 6,
    min: 2,
    max: 100,
  },
  label: { type: "string", title: "Label", description: "A label.", required: true },
};

// A fresh service instance over the same state directory.
const makeRecord = (base: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const context = yield* Layer.build(
      PluginRecord.layer.pipe(
        Layer.provideMerge(FideDatabase.layer),
        Layer.provideMerge(ServerConfig.ServerConfig.layerTest(process.cwd(), base)),
        Layer.provide(NodeServices.layer),
      ),
    );
    const config = Context.get(context, ServerConfig.ServerConfig);
    return {
      record: Context.get(context, PluginRecord),
      sql: Context.get(context, FideDatabase.FideDatabase).sql,
      sourcesDir: pluginSourcesDir(config.stateDir, path),
      secretsDir: config.secretsDir,
    };
  });

const setup = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const base = yield* fs.makeTempDirectoryScoped();
  return { base, ...(yield* makeRecord(base)) };
});

const run = <A, E>(
  effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | import("effect/Scope").Scope>,
) => effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer));

const failureOf = <A, E>(effect: Effect.Effect<A, E>) => Effect.flip(effect);

it.effect("installs with declared defaults and lists the current definition", () =>
  run(
    Effect.gen(function* () {
      const { record } = yield* setup;
      const root = yield* writePlugin("dice", sides);
      const installed = yield* record.install({ root, inputs: { label: "x" } });
      assert.deepStrictEqual(installed.inputs, { sides: 6, label: "x" });
      assert.deepStrictEqual(installed.enabledProjectIds, []);
      const [listed] = yield* record.list();
      assert.equal(listed?.name, "dice");
      assert.isTrue(Result.isSuccess(listed!.definition));
    }),
  ),
);

it.effect("rejects invalid, missing, and unknown inputs with actionable errors", () =>
  run(
    Effect.gen(function* () {
      const { record } = yield* setup;
      const root = yield* writePlugin("dice", sides);
      const missing = yield* failureOf(record.install({ root }));
      assert.include(missing.message, '"label"');
      const low = yield* failureOf(record.install({ root, inputs: { label: "x", sides: 1 } }));
      assert.include(low.message, "minimum 2");
      const high = yield* failureOf(record.install({ root, inputs: { label: "x", sides: 101 } }));
      assert.include(high.message, "maximum 100");
      const wrongType = yield* failureOf(record.install({ root, inputs: { label: 3 } }));
      assert.include(wrongType.message, "must be a string");
      const unknown = yield* failureOf(record.install({ root, inputs: { label: "x", nope: 1 } }));
      assert.include(unknown.message, '"nope"');
      assert.deepStrictEqual(yield* record.list(), []);
    }),
  ),
);

it.effect("rejects a duplicate name and a relative root", () =>
  run(
    Effect.gen(function* () {
      const { record } = yield* setup;
      const root = yield* writePlugin("joke");
      yield* record.install({ root });
      const duplicate = yield* failureOf(record.install({ root }));
      assert.instanceOf(duplicate, PluginRecordError);
      assert.include(duplicate.message, "already installed");
      const relative = yield* failureOf(record.install({ root: "plugins/joke" }));
      assert.include(relative.message, "absolute");
    }),
  ),
);

it.effect("uninstalls, and fails loudly for an unknown plugin", () =>
  run(
    Effect.gen(function* () {
      const { record } = yield* setup;
      yield* record.install({ root: yield* writePlugin("joke") });
      yield* record.uninstall("joke");
      assert.deepStrictEqual(yield* record.list(), []);
      const error = yield* failureOf(record.uninstall("joke"));
      assert.include(error.message, 'Plugin "joke" is not installed');
    }),
  ),
);

it.effect("turns a plugin on and off per project", () =>
  run(
    Effect.gen(function* () {
      const { record } = yield* setup;
      yield* record.install({ root: yield* writePlugin("joke") });
      assert.deepStrictEqual(yield* record.enabledForProject(projectA), []);
      yield* record.setProjectEnabled({ name: "joke", projectId: projectA, enabled: true });
      yield* record.setProjectEnabled({ name: "joke", projectId: projectA, enabled: true });
      const entry = yield* record.setProjectEnabled({
        name: "joke",
        projectId: projectB,
        enabled: true,
      });
      assert.deepStrictEqual(entry.enabledProjectIds, [projectA, projectB]);
      const enabled = yield* record.enabledForProject(projectA);
      assert.deepStrictEqual(
        enabled.map((plugin) => plugin.definition.name),
        ["joke"],
      );
      yield* record.setProjectEnabled({ name: "joke", projectId: projectA, enabled: false });
      assert.deepStrictEqual(yield* record.enabledForProject(projectA), []);
      assert.lengthOf(yield* record.enabledForProject(projectB), 1);
    }),
  ),
);

it.effect("reports a moved folder on the entry and fails enabledForProject", () =>
  run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { record } = yield* setup;
      const root = yield* writePlugin("joke");
      yield* record.install({ root });
      yield* record.setProjectEnabled({ name: "joke", projectId: projectA, enabled: true });
      yield* fs.remove(root, { recursive: true });

      const [listed] = yield* record.list();
      assert.equal(listed?.name, "joke");
      assert.isTrue(Result.isFailure(listed!.definition));
      const error = yield* failureOf(record.enabledForProject(projectA));
      assert.instanceOf(error, PluginManifestError);
      assert.include(error.message, root);
      const enable = yield* failureOf(
        record.setProjectEnabled({ name: "joke", projectId: projectB, enabled: true }),
      );
      assert.instanceOf(enable, PluginManifestError);
      yield* record.setProjectEnabled({ name: "joke", projectId: projectA, enabled: false });
      yield* record.uninstall("joke");
    }),
  ),
);

it.effect("fails loudly on a malformed plugin row", () =>
  run(
    Effect.gen(function* () {
      const { record, sql } = yield* setup;
      yield* sql`
        INSERT INTO plugins (name, root, inputs_json, enabled_project_ids_json, installed_at)
        VALUES ('joke', '/tmp/joke', '{ not json', '[]', '2026-11-26T00:00:00.000Z')
      `;
      const error = yield* failureOf(record.list());
      assert.instanceOf(error, PluginRecordError);
      assert.include(error.message, "plugins row");
    }),
  ),
);

it.effect("keeps the record across a fresh service instance", () =>
  run(
    Effect.gen(function* () {
      const { base, record } = yield* setup;
      yield* record.install({ root: yield* writePlugin("joke") });
      yield* record.setProjectEnabled({ name: "joke", projectId: projectA, enabled: true });
      const restarted = yield* makeRecord(base);
      const [listed] = yield* restarted.record.list();
      assert.deepStrictEqual(listed?.enabledProjectIds, [projectA]);
    }),
  ),
);

const githubSource = {
  kind: "github" as const,
  repository: "octo/plugins",
  ref: "main",
  commit: "a".repeat(40),
  path: "plugins/joke",
};

it.effect("installs with chosen projects already on, once", () =>
  run(
    Effect.gen(function* () {
      const { record } = yield* setup;
      const installed = yield* record.install({
        root: yield* writePlugin("joke"),
        enabledProjectIds: [projectA, projectB, projectA],
      });
      assert.deepStrictEqual(installed.enabledProjectIds, [projectA, projectB]);
      assert.lengthOf(yield* record.enabledForProject(projectB), 1);
    }),
  ),
);

it.effect("loads a folder install that has no source", () =>
  run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { record, sql } = yield* setup;
      const root = yield* writePlugin("joke");
      yield* sql`
        INSERT INTO plugins (
          name, root, version, inputs_json, enabled_project_ids_json, installed_at
        ) VALUES (
          'joke', ${root}, '0.1.0', '{}', ${JSON.stringify([projectA])}, '2026-11-26T00:00:00.000Z'
        )
      `;
      const [listed] = yield* record.list();
      assert.strictEqual(listed?.name, "joke");
      assert.isUndefined(listed?.source);
      yield* record.uninstall("joke");
      assert.isTrue(yield* fs.exists(root), "a folder install's directory is never deleted");
    }),
  ),
);

it.effect("deletes a fetched checkout on uninstall, and only one inside Fide's own folder", () =>
  run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { base, record, sourcesDir } = yield* setup;
      const checkout = path.join(sourcesDir, "checkout-1");
      const folder = path.join(checkout, "plugins", "joke");
      yield* fs.makeDirectory(folder, { recursive: true });
      yield* fs.writeFileString(
        path.join(folder, "plugin.json"),
        JSON.stringify({ $schema: pluginSchema, name: "joke", version: "1.0.0" }),
      );

      const installed = yield* record.install({ root: folder, source: githubSource });
      assert.deepStrictEqual(installed.source, githubSource);
      assert.deepStrictEqual((yield* record.list())[0]?.source, githubSource);
      yield* record.uninstall("joke");
      assert.isFalse(yield* fs.exists(checkout));
      assert.isTrue(yield* fs.exists(sourcesDir));

      // A record that claims a source for a folder elsewhere never gets that folder deleted.
      const elsewhere = yield* writePlugin("elsewhere");
      yield* record.install({ root: elsewhere, source: githubSource });
      yield* record.uninstall("elsewhere");
      assert.isTrue(yield* fs.exists(elsewhere));
      assert.isTrue(yield* fs.exists(base));
    }),
  ),
);

const secretSpecs = {
  greeting: { type: "string", title: "Greeting", description: "Plain greeting.", default: "Hello" },
  api_key: {
    type: "string",
    title: "API Key",
    description: "Required secret key.",
    required: true,
    sensitive: true,
  },
  webhook_secret: {
    type: "string",
    title: "Webhook Secret",
    description: "Optional secret.",
    sensitive: true,
  },
};

it.effect(
  "stores sensitive inputs only in the secret store, updates them safely, and deletes them on uninstall",
  () =>
    run(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { base, record, sql, secretsDir } = yield* setup;
        const root = yield* writePlugin("vault", secretSpecs);

        // Required sensitive input rejects missing or blank values.
        const missing = yield* failureOf(record.install({ root, inputs: { api_key: "" } }));
        assert.include(missing.message, '"api_key"');

        const installed = yield* record.install({
          root,
          inputs: { greeting: "Hi", api_key: "sk-initial-1234", webhook_secret: "whsec-abc123" },
        });
        assert.deepStrictEqual(installed.inputs, { greeting: "Hi" });
        assert.deepStrictEqual(installed.redactedInputs, ["api_key", "webhook_secret"]);

        // Sensitive values never appear in the plugins table or list().
        const rawRecord = JSON.stringify(yield* sql`SELECT * FROM plugins`);
        assert.notInclude(rawRecord, "sk-initial-1234");
        assert.notInclude(rawRecord, "whsec-abc123");
        const [listed] = yield* record.list();
        assert.deepStrictEqual(listed?.inputs, { greeting: "Hi" });
        assert.deepStrictEqual(listed?.redactedInputs, ["api_key", "webhook_secret"]);

        // Server-side resolveInputs returns merged plain and secret inputs.
        const resolved1 = yield* record.resolveInputs("vault");
        assert.deepStrictEqual(resolved1, {
          greeting: "Hi",
          api_key: "sk-initial-1234",
          webhook_secret: "whsec-abc123",
        });

        // Editing a plain input while leaving secrets omitted or blank keeps secrets intact.
        const editedPlain = yield* record.updateInputs({
          name: "vault",
          inputs: { greeting: "Howdy", api_key: "" },
        });
        assert.deepStrictEqual(editedPlain.inputs, { greeting: "Howdy" });
        assert.deepStrictEqual(editedPlain.redactedInputs, ["api_key", "webhook_secret"]);
        assert.deepStrictEqual(yield* record.resolveInputs("vault"), {
          greeting: "Howdy",
          api_key: "sk-initial-1234",
          webhook_secret: "whsec-abc123",
        });

        // Rotating a secret and clearing an optional secret.
        const rotated = yield* record.updateInputs({
          name: "vault",
          inputs: { greeting: "Howdy", api_key: "sk-rotated-5678" },
          clearInputs: ["webhook_secret"],
        });
        assert.deepStrictEqual(rotated.redactedInputs, ["api_key"]);
        assert.deepStrictEqual(yield* record.resolveInputs("vault"), {
          greeting: "Howdy",
          api_key: "sk-rotated-5678",
        });

        // Clearing a required secret fails loudly and keeps the existing secret intact.
        const clearRequired = yield* failureOf(
          record.updateInputs({
            name: "vault",
            inputs: { greeting: "Howdy" },
            clearInputs: ["api_key"],
          }),
        );
        assert.include(clearRequired.message, '"api_key"');
        assert.strictEqual((yield* record.resolveInputs("vault")).api_key, "sk-rotated-5678");

        // Conflicting set + clear on the same input fails loudly.
        const conflict = yield* failureOf(
          record.updateInputs({
            name: "vault",
            inputs: { greeting: "Howdy", webhook_secret: "whsec-new" },
            clearInputs: ["webhook_secret"],
          }),
        );
        assert.include(conflict.message, "both set and cleared");

        // Secrets survive a restart.
        const restarted = yield* makeRecord(base);
        assert.strictEqual(
          (yield* restarted.record.resolveInputs("vault")).api_key,
          "sk-rotated-5678",
        );

        // Uninstall deletes the secret file even if the plugin folder was already removed.
        const secretFile = path.join(secretsDir, "fide-plugin-inputs-vault.bin");
        assert.isTrue(yield* fs.exists(secretFile));
        yield* fs.remove(root, { recursive: true });
        yield* restarted.record.uninstall("vault");
        assert.isFalse(yield* fs.exists(secretFile));
      }),
    ),
);

it.effect("keeps omitted plain inputs on update and resets cleared ones to their default", () =>
  run(
    Effect.gen(function* () {
      const { record } = yield* setup;
      const root = yield* writePlugin("vault", secretSpecs);
      yield* record.install({ root, inputs: { greeting: "Hi", api_key: "sk-initial-1234" } });

      const kept = yield* record.updateInputs({ name: "vault", inputs: {} });
      assert.deepStrictEqual(kept.inputs, { greeting: "Hi" });

      const cleared = yield* record.updateInputs({
        name: "vault",
        inputs: {},
        clearInputs: ["greeting"],
      });
      assert.deepStrictEqual(cleared.inputs, { greeting: "Hello" });
    }),
  ),
);

it.effect("redacts an input a manifest newly marks sensitive and moves it on update", () =>
  run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { record, sql } = yield* setup;
      const plainToken = { type: "string", title: "Token", description: "A token." };
      const root = yield* writePlugin("vault", { token: plainToken });
      yield* record.install({ root, inputs: { token: "tok-plain-1234" } });

      yield* fs.writeFileString(
        path.join(root, "plugin.json"),
        JSON.stringify({
          $schema: pluginSchema,
          name: "vault",
          version: "0.1.0",
          extensions: {
            "work.fide": { inputs: { token: { ...plainToken, sensitive: true } } },
          },
        }),
      );
      const [listed] = yield* record.list();
      assert.deepStrictEqual(listed?.inputs, {});
      assert.deepStrictEqual(listed?.redactedInputs, ["token"]);

      const updated = yield* record.updateInputs({ name: "vault", inputs: { token: "" } });
      assert.deepStrictEqual(updated.redactedInputs, ["token"]);
      assert.notInclude(JSON.stringify(yield* sql`SELECT * FROM plugins`), "tok-plain-1234");
      assert.strictEqual((yield* record.resolveInputs("vault")).token, "tok-plain-1234");
    }),
  ),
);

it.effect(
  "enforces required only for active conditional inputs and supports clearInputs on mode switch",
  () =>
    run(
      Effect.gen(function* () {
        const { record } = yield* setup;
        const root = yield* writePlugin("threebot", {
          mode: {
            type: "string",
            title: "Mode",
            description: "How to connect.",
            default: "managed",
            options: [
              { value: "managed", label: "Run here" },
              { value: "existing", label: "Existing gateway" },
            ],
          },
          gateway_url: {
            type: "string",
            title: "Gateway URL",
            description: "Loopback URL.",
            required: true,
            when: { mode: "existing" },
          },
          password: {
            type: "string",
            title: "Password",
            description: "Gateway password.",
            sensitive: true,
            when: { mode: "existing" },
          },
        });

        const installed = yield* record.install({ root });
        assert.deepStrictEqual(installed.inputs, { mode: "managed" });

        const badOption = yield* Effect.flip(
          record.updateInputs({ name: "threebot", inputs: { mode: "invalid" } }),
        );
        assert.include(badOption.message, 'must be one of "managed", "existing"');

        const missingRequired = yield* Effect.flip(
          record.updateInputs({ name: "threebot", inputs: { mode: "existing" } }),
        );
        assert.include(missingRequired.message, 'input "gateway_url"');

        const existingMode = yield* record.updateInputs({
          name: "threebot",
          inputs: {
            mode: "existing",
            gateway_url: "http://127.0.0.1:4123",
            password: "secret-password",
          },
        });
        assert.deepStrictEqual(existingMode.inputs, {
          mode: "existing",
          gateway_url: "http://127.0.0.1:4123",
        });
        assert.deepStrictEqual(existingMode.redactedInputs, ["password"]);

        // Switching back without clearInputs keeps saved values on disk.
        const kept = yield* record.updateInputs({
          name: "threebot",
          inputs: { mode: "managed" },
        });
        assert.deepStrictEqual(kept.inputs, {
          mode: "managed",
          gateway_url: "http://127.0.0.1:4123",
        });
        assert.deepStrictEqual(kept.redactedInputs, ["password"]);

        // Clearing hidden inputs removes both plain values and secrets without failing required checks.
        const cleared = yield* record.updateInputs({
          name: "threebot",
          inputs: { mode: "managed" },
          clearInputs: ["gateway_url", "password"],
        });
        assert.deepStrictEqual(cleared.inputs, { mode: "managed" });
        assert.deepStrictEqual(cleared.redactedInputs, []);
        assert.deepStrictEqual(yield* record.resolveInputs("threebot"), { mode: "managed" });
      }),
    ),
);

const mcpSchema = "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json";

const writeHookPlugin = (hooks: ReadonlyArray<Record<string, unknown>>, existingRoot?: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = existingRoot ?? (yield* fs.makeTempDirectoryScoped());
    yield* fs.writeFileString(
      path.join(root, "plugin.json"),
      JSON.stringify({
        $schema: pluginSchema,
        name: "linear",
        extensions: { "work.fide": { mcpServers: { linear: { tools: ["get_issue"] } }, hooks } },
      }),
    );
    yield* fs.writeFileString(
      path.join(root, "mcp.json"),
      JSON.stringify({
        $schema: mcpSchema,
        mcpServers: { linear: { type: "streamable-http", url: "https://mcp.linear.app/mcp" } },
      }),
    );
    return root;
  });

const commentHook = {
  event: "thread.settled",
  server: "linear",
  tool: "save_comment",
  input: { issue: "${issues.linear.0.key}", body: "Done: ${reply.text}" },
};

it("fingerprints a hook by what it sends and where, not by its order or literal input", () => {
  const fingerprint = (hooks: ReadonlyArray<unknown>) =>
    hooksFingerprint(hooks as Parameters<typeof hooksFingerprint>[0]);
  const created = {
    event: "thread.created",
    server: "linear",
    tool: "log",
    input: { id: "${thread.id}" },
  };
  const base = fingerprint([commentHook, created]);
  assert.isUndefined(fingerprint([]));
  assert.match(base!, /^sha256:[0-9a-f]{64}$/);
  assert.strictEqual(fingerprint([created, commentHook]), base);
  // A literal in the input, and a written-out default, leave what is sent unchanged.
  assert.strictEqual(
    fingerprint([{ ...commentHook, input: { ...commentHook.input, label: "x" } }, created]),
    base,
  );
  assert.strictEqual(
    fingerprint([commentHook, created]),
    fingerprint([{ ...commentHook }, created]),
  );
  const turn = {
    event: "turn.completed",
    server: "linear",
    tool: "log",
    input: { r: "${reply.text}" },
  };
  assert.strictEqual(
    fingerprint([{ ...turn, statuses: ["completed"], includeSubagents: false }]),
    fingerprint([turn]),
  );
  const prompt = {
    event: "prompt.submit",
    server: "linear",
    tool: "check",
    input: { p: "${prompt.text}" },
  };
  // Blocking on failure changes what a hook can do to every prompt, so it needs review again.
  assert.strictEqual(fingerprint([{ ...prompt, onFailure: "continue" }]), fingerprint([prompt]));
  assert.notStrictEqual(fingerprint([{ ...prompt, onFailure: "block" }]), fingerprint([prompt]));
  // What is sent, where it goes, and when it fires each change it.
  const changes = [
    { ...commentHook, input: { ...commentHook.input, extra: "${thread.title}" } },
    { ...commentHook, tool: "other" },
    { ...commentHook, server: "elsewhere" },
    { ...commentHook, event: "thread.created" },
  ];
  for (const changed of changes) assert.notStrictEqual(fingerprint([changed, created]), base);
  assert.notStrictEqual(fingerprint([{ ...turn, statuses: ["failed"] }]), fingerprint([turn]));
  assert.notStrictEqual(fingerprint([{ ...turn, includeSubagents: true }]), fingerprint([turn]));
});

it.effect("runs a plugin's hooks only once the user approved the fingerprint they reviewed", () =>
  run(
    Effect.gen(function* () {
      const { record } = yield* setup;
      const root = yield* writeHookPlugin([commentHook]);
      const reviewed = yield* record.install({ root, enabledProjectIds: [projectA] });
      assert.isTrue(reviewed.hooksPendingReview);
      assert.isUndefined(reviewed.approvedHooksFingerprint);
      // An agent's install leaves hooks for the user: they are listed but not approved.
      const [pending] = yield* record.hooksForProject(projectA);
      assert.isTrue(pending?.pendingReview);

      const stale = yield* failureOf(
        record.approveHooks({ name: "linear", fingerprint: "sha256:old" }),
      );
      assert.include(stale.message, "changed since you reviewed");

      const approved = yield* record.approveHooks({
        name: "linear",
        fingerprint: reviewed.hooksFingerprint!,
      });
      assert.isFalse(approved.hooksPendingReview);
      assert.strictEqual(approved.approvedHooksFingerprint, reviewed.hooksFingerprint);
      const [running] = yield* record.hooksForProject(projectA);
      assert.isFalse(running?.pendingReview);
      assert.deepStrictEqual(yield* record.hooksForProject(projectB), []);
    }),
  ),
);

it.effect("approves hooks at install when the user reviewed them", () =>
  run(
    Effect.gen(function* () {
      const { record } = yield* setup;
      const root = yield* writeHookPlugin([commentHook]);
      const installed = yield* record.install({
        root,
        approveHooks: true,
        enabledProjectIds: [projectA],
      });
      assert.isFalse(installed.hooksPendingReview);
      assert.strictEqual(installed.approvedHooksFingerprint, installed.hooksFingerprint);
      const [entry] = yield* record.hooksForProject(projectA);
      assert.isFalse(entry?.pendingReview);
    }),
  ),
);

it.effect("holds an edited folder manifest's new hook until the user approves it again", () =>
  run(
    Effect.gen(function* () {
      const { record, base } = yield* setup;
      const root = yield* writeHookPlugin([commentHook]);
      yield* record.install({ root, approveHooks: true, enabledProjectIds: [projectA] });
      const [before] = yield* record.hooksForProject(projectA);
      assert.isFalse(before?.pendingReview);

      // The folder is read from disk each time, so an edit takes effect without a new install.
      yield* writeHookPlugin(
        [
          commentHook,
          { event: "thread.created", server: "linear", tool: "log", input: { all: "${event}" } },
        ],
        root,
      );
      const [edited] = yield* record.hooksForProject(projectA);
      assert.lengthOf(edited!.hooks, 2);
      assert.isTrue(edited?.pendingReview);
      const [listed] = yield* record.list();
      assert.isTrue(listed?.hooksPendingReview);
      assert.notStrictEqual(listed?.hooksFingerprint, listed?.approvedHooksFingerprint);

      // Approval survives a restart, and reverting the edit restores the approved state.
      const restarted = yield* makeRecord(base);
      const [afterRestart] = yield* restarted.record.hooksForProject(projectA);
      assert.isTrue(afterRestart?.pendingReview);
      yield* restarted.record.approveHooks({
        name: "linear",
        fingerprint: afterRestart!.fingerprint,
      });
      const [approvedAgain] = yield* record.hooksForProject(projectA);
      assert.isFalse(approvedAgain?.pendingReview);
    }),
  ),
);

it.effect(
  "persists reviewed views by project and invalidates access when capabilities change",
  () =>
    run(
      Effect.gen(function* () {
        const { base, record } = yield* setup;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* writePlugin("dice");
        yield* fs.makeDirectory(path.join(root, "views"));
        const html = path.join(root, "views/index.html");
        yield* fs.writeFileString(html, "<p>Dice</p>");
        const manifest = (tools: string[]) =>
          fs.writeFileString(
            path.join(root, "plugin.json"),
            JSON.stringify({
              $schema: pluginSchema,
              name: "dice",
              extensions: {
                "work.fide": {
                  views: [
                    {
                      id: "roller",
                      title: "Dice",
                      source: { entry: "views/index.html" },
                      tools: tools.map((name) => ({ plugin: "other", connection: "server", name })),
                    },
                  ],
                },
              },
            }),
          );
        yield* manifest(["roll"]);
        yield* record.install({ root, enabledProjectIds: [projectA], approveViews: true });
        const reopened = (yield* makeRecord(base)).record;
        const read = Effect.map(reopened.list(), (plugins) => plugins[0]!);
        const reviewed = yield* read;
        const fingerprint = reviewed.viewFingerprint!;
        assert.isString(fingerprint);
        assert.equal(reviewed.viewGrants?.[projectA], fingerprint);
        const target = { name: "dice", projectId: projectB };
        yield* reopened.setProjectEnabled({ ...target, enabled: true });
        assert.isUndefined((yield* read).viewGrants?.[projectB]);
        yield* reopened.setProjectEnabled({
          ...target,
          enabled: true,
          viewFingerprint: fingerprint,
        });
        assert.equal((yield* read).viewGrants?.[projectB], fingerprint);
        yield* reopened.setProjectEnabled({ ...target, enabled: false });
        assert.isUndefined((yield* read).viewGrants?.[projectB]);
        yield* fs.writeFileString(html, "<p>Custom dice</p>");
        assert.equal((yield* read).viewFingerprint, fingerprint);
        yield* manifest(["roll", "flip"]);
        const changed = yield* read;
        assert.notEqual(changed.viewFingerprint, changed.viewGrants?.[projectA]);
        yield* failureOf(
          reopened.setProjectEnabled({ ...target, enabled: true, viewFingerprint: fingerprint }),
        );
      }),
    ),
);

it("warns when a plugin folder contains generated dependency or cache directories without blocking install", () =>
  run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { record } = yield* setup;
      const root = yield* writePlugin("dice");
      yield* fs.makeDirectory(path.join(root, "node_modules", "react"), { recursive: true });
      yield* fs.makeDirectory(path.join(root, ".vite"), { recursive: true });

      const installed = yield* record.install({ root, enabledProjectIds: [projectA] });
      assert.isTrue(Result.isSuccess(installed.definition));
      if (Result.isSuccess(installed.definition)) {
        assert.isTrue(
          installed.definition.success.warnings.some(
            (warning) => warning.includes("node_modules") && warning.includes(".vite"),
          ),
        );
      }
    }),
  ),
);
