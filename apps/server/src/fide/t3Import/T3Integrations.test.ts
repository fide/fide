// oxlint-disable effecttsgo/node-builtin-import -- Use an isolated on-disk SQLite source and its settings directory.
import * as NodeSqlite from "node:sqlite";
import * as NodePath from "node:path";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import * as Persistence from "../../persistence/Sqlite.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import * as Settings from "../../serverSettings.ts";
import { importIntegrations, inspectIntegrations } from "./T3Integrations.ts";

const layer = Settings.layer.pipe(
  Layer.provideMerge(ServerSecretStore.layer),
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provideMerge(Persistence.layerMemory),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-copy-settings-" })),
  Layer.provideMerge(Layer.merge(NodeCrypto.layer, NodeServices.layer)),
);

it.effect("imports only reviewed integrations, stores keys privately and keeps existing IDs", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped();
    const db = yield* Effect.acquireRelease(
      Effect.sync(() => new NodeSqlite.DatabaseSync(NodePath.join(dir, "statev2.sqlite"))),
      (db) => Effect.sync(() => db.close()),
    );
    const settings = yield* Settings.ServerSettingsService;
    const store = yield* ServerSecretStore.ServerSecretStore;
    const config = yield* ServerConfig.ServerConfig;
    const path = NodePath.join(dir, "settings.json");
    expect(yield* inspectIntegrations(db, yield* settings.getSettings)).toEqual({
      settings: null,
      settingsError: null,
    });
    yield* fs.writeFileString(path, "{");
    expect(yield* inspectIntegrations(db, yield* settings.getSettings)).toEqual({
      settings: null,
      settingsError: expect.stringContaining("settings.json"),
    });
    const raw = JSON.stringify({
      providerInstances: {
        work: {
          driver: "codex",
          environment: [{ name: "TOKEN", value: "", sensitive: true, valueRedacted: true }],
        },
      },
      mcpServers: {
        tools: {
          enabled: true,
          transport: {
            type: "stdio",
            command: "example",
            args: [],
            env: [{ name: "TOKEN", value: "", sensitive: true, valueRedacted: true }],
          },
        },
      },
      threadGroupsEnabled: true,
    });
    yield* fs.writeFileString(path, raw);
    const preview = yield* inspectIntegrations(db, yield* settings.getSettings);
    if (!("settings" in preview) || !preview.settings) throw new Error("No preview");
    const { revision } = preview.settings;
    const selection = { revision, providerIds: ["work"], serverIds: ["tools"] };
    expect(preview.settings.skipped).toMatchObject([
      { id: "work", kind: "provider", reason: expect.stringContaining("key") },
      { id: "tools", kind: "mcp", reason: expect.stringContaining("key") },
    ]);
    expect((yield* importIntegrations(db, selection, settings)).skippedSettings).toEqual(
      preview.settings.skipped,
    );
    const secrets = NodePath.join(dir, "secrets");
    yield* fs.makeDirectory(secrets);
    for (const name of [
      "provider-env-d29yaw-VE9LRU4",
      "mcp-env-dG9vbHM-env-VE9LRU4",
      "unrelated",
    ]) {
      yield* fs.writeFileString(NodePath.join(secrets, name + ".bin"), "test-private-value");
    }
    const ready = yield* inspectIntegrations(db, yield* settings.getSettings);
    expect(ready.settings).toEqual({
      providers: [{ id: "work", label: "work", driver: "codex" }],
      servers: [{ id: "tools", label: "tools" }],
      skipped: [],
      revision,
    });
    yield* fs.writeFileString(path, raw + " ");
    yield* Effect.flip(importIntegrations(db, selection, settings));
    yield* fs.writeFileString(path, raw);
    yield* importIntegrations(db, selection, settings);
    const saved = yield* settings.getSettings;
    const id = ProviderInstanceId.make("work");
    expect(saved.providerInstances[id]?.environment?.[0]?.value).toBe("test-private-value");
    expect(saved.mcpServers.tools?.transport).toMatchObject({
      env: [{ value: "test-private-value" }],
    });
    expect(saved.threadGroupsEnabled).toBe(false);
    expect((yield* inspectIntegrations(db, saved)).settings).toBeNull();
    expect((yield* store.get("unrelated"))._tag).toBe("None");
    expect(yield* fs.readFileString(config.settingsPath)).not.toContain("test-private-value");
    yield* fs.writeFileString(NodePath.join(secrets, "provider-env-d29yaw-VE9LRU4.bin"), "changed");
    yield* importIntegrations(db, selection, settings);
    expect((yield* settings.getSettings).providerInstances[id]?.environment?.[0]?.value).toBe(
      "test-private-value",
    );
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("isolates vault references and applies just the selected providers and MCP servers", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped();
    const db = yield* Effect.acquireRelease(
      Effect.sync(() => new NodeSqlite.DatabaseSync(NodePath.join(dir, "statev2.sqlite"))),
      (db) => Effect.sync(() => db.close()),
    );
    const settings = yield* Settings.ServerSettingsService;
    const secret = { provider: "private", reference: "hidden-reference" };
    const command = "private-command";
    const transport = { type: "stdio", command };
    yield* fs.writeFileString(
      NodePath.join(dir, "settings.json"),
      JSON.stringify({
        providerInstances: {
          work: { driver: "codex", displayName: "Work" },
          personal: { driver: "codex" },
          locked: { driver: "codex", environment: [{ name: "TOKEN", value: "", secret }] },
        },
        mcpServers: {
          tools: { name: "My tools", transport },
          other: { transport },
          locked: { transport: { ...transport, env: [{ name: "TOKEN", value: secret }] } },
        },
      }),
    );
    const { settings: preview, settingsError } = yield* inspectIntegrations(
      db,
      yield* settings.getSettings,
    );
    expect(settingsError).toBeNull();
    if (!preview) throw new Error("Missing settings");
    expect(preview.providers).toEqual([
      { id: "work", label: "Work", driver: "codex" },
      { id: "personal", label: "personal", driver: "codex" },
    ]);
    expect(preview.servers).toEqual([
      { id: "tools", label: "My tools" },
      { id: "other", label: "other" },
    ]);
    expect(preview.skipped).toMatchObject([
      { kind: "provider", id: "locked", reason: expect.stringContaining("vault") },
      { kind: "mcp", id: "locked", reason: expect.stringContaining("vault") },
    ]);
    expect(JSON.stringify(preview)).not.toContain(command);
    expect(JSON.stringify(preview)).not.toContain(secret.reference);
    const stale = yield* settings.getSettings;
    const skipped = yield* importIntegrations(
      db,
      {
        revision: preview.revision,
        providerIds: ["work", "locked"],
        serverIds: ["tools", "locked"],
      },
      settings,
    );
    expect(skipped.skippedSettings).toEqual(preview.skipped);
    // Another writer added work and tools after our initial settings read.
    const raced = yield* importIntegrations(
      db,
      {
        revision: preview.revision,
        providerIds: ["work", "personal"],
        serverIds: ["tools", "other"],
      },
      { ...settings, getSettings: Effect.succeed(stale) },
    );
    expect(raced).toMatchObject({ importedProviders: 1, importedServers: 1 });
    const saved = yield* settings.getSettings;
    expect(Object.keys(saved.providerInstances).sort()).toEqual(["personal", "work"]);
    expect(Object.keys(saved.mcpServers).sort()).toEqual(["other", "tools"]);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);
