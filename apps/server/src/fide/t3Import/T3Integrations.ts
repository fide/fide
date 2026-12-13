// oxlint-disable effecttsgo/node-builtin-import -- Read only files next to the open T3 database.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import type * as NodeSqlite from "node:sqlite";
import {
  DEFAULT_SERVER_SETTINGS,
  type ServerSettings,
  containsSecretReference,
  type FideT3ImportProviderEntry,
  type FideT3ImportMcpServerEntry,
  type FideT3ImportSettingsPreview,
  type FideT3ImportSettingsSelection,
  type FideT3ImportSkippedSetting,
  ProviderInstanceId,
  ProviderInstanceConfig,
  McpServerName,
  McpServerConfig,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import { fromLenientJson } from "@t3tools/shared/schemaJson";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { ServerSettingsService } from "../../serverSettings.ts";
import { mapSettingsSecrets } from "../../settingsSecrets.ts";
import { materializeMcpServerSecrets, mcpServerSecretNames } from "../../mcpServerSecrets.ts";
import { T3ReadError } from "./T3StateReader.ts";

// Check references before decoding transports, whose schema only accepts literal keys.
const extras = Schema.Record(Schema.String, Schema.Unknown);
const decode = Schema.decodeUnknownSync(
  fromLenientJson(
    Schema.Struct({
      providerInstances: Schema.optionalKey(
        Schema.Record(
          ProviderInstanceId,
          Schema.StructWithRest(
            Schema.Struct({
              driver: ProviderInstanceConfig.fields.driver,
              displayName: Schema.optional(TrimmedNonEmptyString),
            }),
            [extras],
          ),
        ),
      ),
      mcpServers: Schema.optionalKey(
        Schema.Record(
          McpServerName,
          Schema.StructWithRest(Schema.Struct({ name: Schema.optional(TrimmedNonEmptyString) }), [
            extras,
          ]),
        ),
      ),
    }),
  ),
);

const failure = () =>
  new T3ReadError({
    message:
      "Couldn’t copy provider or MCP settings. Check the source settings and saved keys, or uncheck providers and import history only.",
  });

async function read(db: NodeSqlite.DatabaseSync) {
  const file = db.location();
  if (!file) return null;
  const dir = NodePath.dirname(file);
  let raw: string;
  try {
    raw = await NodeFSP.readFile(NodePath.join(dir, "settings.json"), "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
  const source = decode(raw);
  const entries = [
    ...Object.entries(source.providerInstances ?? {}).map(([id, value]) => ({
      kind: "provider" as const,
      id,
      label: value.displayName || id,
      value,
    })),
    ...Object.entries(source.mcpServers ?? {}).map(([id, value]) => ({
      kind: "mcp" as const,
      id,
      label: value.name || id,
      value,
    })),
  ];
  if (!entries.length) return null;
  return { dir, revision: NodeCrypto.createHash("sha256").update(raw).digest("hex"), entries };
}

async function materialize(dir: string, entries: ServerSettings) {
  const names = new Set(mcpServerSecretNames(entries));
  mapSettingsSecrets(entries, (secret) => {
    if (secret.sensitive && secret.redacted) names.add(secret.secretName);
    return secret;
  });
  const values = new Map<string, string>();
  const secrets = NodePath.join(dir, "secrets");
  for (const name of names) {
    if (!/^(provider-config-|provider-env-|mcp-env-)[a-zA-Z0-9_-]+$/.test(name)) throw failure();
    const file = NodePath.join(secrets, name + ".bin");
    if (!(await NodeFSP.lstat(secrets)).isDirectory() || !(await NodeFSP.lstat(file)).isFile())
      throw failure();
    const value = await NodeFSP.readFile(file, "utf8");
    if (!value) throw failure();
    values.set(name, value);
  }
  const resolved = materializeMcpServerSecrets(
    mapSettingsSecrets(entries, (secret) => ({
      value: values.get(secret.secretName) ?? secret.value,
      redacted: false,
    })),
    values,
  );
  return { providerInstances: resolved.providerInstances, mcpServers: resolved.mcpServers };
}

const decodeProvider = Schema.decodeUnknownSync(ProviderInstanceConfig);
const decodeServer = Schema.decodeUnknownSync(McpServerConfig);

async function collect(
  source: NonNullable<Awaited<ReturnType<typeof read>>>,
  current: ServerSettings,
  selection?: FideT3ImportSettingsSelection,
) {
  const providers: FideT3ImportProviderEntry[] = [];
  const servers: FideT3ImportMcpServerEntry[] = [];
  const skipped: FideT3ImportSkippedSetting[] = [];
  const providerInstances = new Map<string, ProviderInstanceConfig>();
  const mcpServers = new Map<string, McpServerConfig>();
  for (const entry of source.entries) {
    const { id, label, kind, value } = entry;
    if (
      selection &&
      !(kind === "provider" ? selection.providerIds : selection.serverIds).includes(id)
    )
      continue;
    if (kind === "provider" && Object.hasOwn(current.providerInstances, id)) {
      continue;
    }
    if (kind === "mcp" && Object.hasOwn(current.mcpServers, id)) {
      continue;
    }
    if (containsSecretReference(value)) {
      skipped.push({ id, label, kind, reason: "Uses an external vault. Reconnect it in Fide." });
      continue;
    }
    try {
      const patch = await materialize(source.dir, {
        ...DEFAULT_SERVER_SETTINGS,
        providerInstances: kind === "provider" ? { [id]: decodeProvider(value) } : {},
        mcpServers: kind === "mcp" ? { [id]: decodeServer(value) } : {},
      });
      if (kind === "provider") {
        providers.push({ id, label, driver: value.driver });
        for (const [name, provider] of Object.entries(patch.providerInstances))
          providerInstances.set(name, provider);
      } else {
        servers.push({ id, label });
        for (const [name, server] of Object.entries(patch.mcpServers)) mcpServers.set(name, server);
      }
    } catch (error) {
      skipped.push({
        id,
        label,
        kind,
        reason: Schema.isSchemaError(error)
          ? "This configuration could not be read."
          : "A saved key is missing or unreadable.",
      });
    }
  }
  const preview: FideT3ImportSettingsPreview = {
    revision: source.revision,
    providers,
    servers,
    skipped,
  };
  return {
    preview,
    patch: {
      providerInstances: Object.fromEntries(providerInstances),
      mcpServers: Object.fromEntries(mcpServers),
    },
  };
}

// No secret values or executable configuration cross the scan RPC.
export const inspectIntegrations = (db: NodeSqlite.DatabaseSync, current: ServerSettings) =>
  Effect.tryPromise({
    try: async () => {
      const source = await read(db);
      const preview = source ? (await collect(source, current)).preview : null;
      return {
        settings:
          preview && (preview.providers.length || preview.servers.length || preview.skipped.length)
            ? preview
            : null,
        settingsError: null,
      };
    },
    catch: failure,
  }).pipe(
    Effect.catchTags({
      T3ReadError: () =>
        Effect.succeed({
          settings: null,
          settingsError: "Couldn’t read T3 Code settings.json. Check the file and its permissions.",
        }),
    }),
  );

export const importIntegrations = Effect.fn("T3Import.integrations")(function* (
  db: NodeSqlite.DatabaseSync,
  selection: FideT3ImportSettingsSelection,
  settings: ServerSettingsService["Service"],
) {
  const current = yield* settings.getSettings;
  const source = yield* Effect.tryPromise({ try: () => read(db), catch: failure });
  if (!source || source.revision !== selection.revision)
    return yield* new T3ReadError({
      message: "T3 Code settings changed. Rescan and review them again.",
    });
  const { preview, patch } = yield* Effect.tryPromise({
    try: () => collect(source, current, selection),
    catch: failure,
  });
  let importedProviders = 0;
  let importedServers = 0;
  if (preview.providers.length || preview.servers.length) {
    // Only the settings inside the write lock can tell us which entries we added.
    yield* settings
      .updateSettings(patch, (latest, requested) => {
        const providers = Object.entries(requested.providerInstances ?? {}).filter(
          ([id]) => !Object.hasOwn(latest.providerInstances, id),
        );
        const servers = Object.entries(requested.mcpServers ?? {}).filter(
          ([id]) => !Object.hasOwn(latest.mcpServers, id),
        );
        importedProviders = providers.length;
        importedServers = servers.length;
        return applyServerSettingsPatch(latest, {
          providerInstances: { ...latest.providerInstances, ...Object.fromEntries(providers) },
          mcpServers: Object.fromEntries(servers),
        });
      })
      .pipe(Effect.mapError(failure));
  }
  return { skippedSettings: preview.skipped, importedProviders, importedServers };
});
