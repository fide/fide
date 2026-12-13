// oxlint-disable-next-line effecttsgo/node-builtin-import -- Streaming SHA-256 folder digest for install verification.
import * as NodeCrypto from "node:crypto";
import * as PlatformNodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  type FidePluginHook,
  FidePluginSource,
  FidePluginToolOverrides,
  FidePluginServerSettings,
  pluginServerEnabled,
  type FidePluginsSetServerEnabledInput,
  type FidePluginsSetToolOverrideInput,
  ProjectId,
  isFidePluginInputActive,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Equal from "effect/Equal";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type * as SqlError from "effect/sql/SqlError";
import * as SqlSchema from "effect/sql/SqlSchema";
import * as Stream from "effect/Stream";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import * as FideDatabase from "../persistence/FideDatabase.ts";
import {
  PluginManifestError,
  readPluginFolder,
  type InputSpec,
  type PluginDefinition,
} from "./PluginManifest.ts";
import { summarizeHook } from "./PluginHookEvents.ts";

export class PluginRecordError extends Schema.TaggedError<PluginRecordError>()(
  "PluginRecordError",
  {
    /** What is wrong and what to change; names the file or input when there is one. */
    problem: Schema.String,
  },
) {
  override get message(): string {
    return this.problem;
  }
}

export type PluginError = PluginRecordError | PluginManifestError;

const InputValue = Schema.Union([Schema.String, Schema.Number, Schema.Boolean]);
export type InputValues = Readonly<Record<string, typeof InputValue.Type>>;

/** Where Fide keeps the checkouts it fetches; a plugin with a `source` lives under here. */
export const pluginSourcesDir = (stateDir: string, path: Path.Path) =>
  path.join(stateDir, "fide", "plugin-sources");

const PluginRow = Schema.Struct({
  name: Schema.String,
  root: Schema.String,
  source_json: Schema.NullOr(Schema.fromJsonString(FidePluginSource)),
  digest: Schema.NullOr(Schema.String),
  version: Schema.NullOr(Schema.String),
  view_grants_json: Schema.fromJsonString(Schema.Record(Schema.String, Schema.String)),
  connection_revision: Schema.NullOr(Schema.String),
  approved_hooks_fingerprint: Schema.NullOr(Schema.String),
  inputs_json: Schema.fromJsonString(Schema.Record(Schema.String, InputValue)),
  enabled_project_ids_json: Schema.fromJsonString(Schema.Array(ProjectId)),
  server_settings_json: Schema.NullOr(Schema.fromJsonString(FidePluginServerSettings)),
  disabled_tools_json: Schema.NullOr(Schema.fromJsonString(Schema.Array(Schema.String))),
  tool_overrides_json: Schema.NullOr(Schema.fromJsonString(FidePluginToolOverrides)),
  installed_at: Schema.String,
});

interface StoredPlugin {
  readonly name: string;
  readonly root: string;
  readonly source?: FidePluginSource;
  readonly digest?: string;
  readonly version?: string;
  readonly viewGrants?: Readonly<Record<string, string>>;
  readonly connectionRevision?: string;
  readonly approvedHooksFingerprint?: string;
  readonly inputs: InputValues;
  readonly enabledProjectIds: ReadonlyArray<ProjectId>;
  readonly serverSettings?: typeof FidePluginServerSettings.Type;
  readonly disabledTools?: ReadonlyArray<string>;
  readonly toolOverrides?: typeof FidePluginToolOverrides.Type;
  readonly installedAt: string;
}

const fromPluginRow = (row: typeof PluginRow.Type): StoredPlugin => ({
  name: row.name,
  root: row.root,
  ...(row.source_json === null ? {} : { source: row.source_json }),
  ...(row.digest === null ? {} : { digest: row.digest }),
  ...(row.version === null ? {} : { version: row.version }),
  ...(row.approved_hooks_fingerprint === null
    ? {}
    : { approvedHooksFingerprint: row.approved_hooks_fingerprint }),
  viewGrants: row.view_grants_json,
  ...(row.connection_revision === null ? {} : { connectionRevision: row.connection_revision }),
  inputs: row.inputs_json,
  enabledProjectIds: row.enabled_project_ids_json,
  ...(row.server_settings_json === null ? {} : { serverSettings: row.server_settings_json }),
  ...(row.disabled_tools_json === null ? {} : { disabledTools: row.disabled_tools_json }),
  ...(row.tool_overrides_json === null ? {} : { toolOverrides: row.tool_overrides_json }),
  installedAt: row.installed_at,
});

const toPluginRow = (plugin: StoredPlugin): typeof PluginRow.Type => ({
  name: plugin.name,
  root: plugin.root,
  source_json: plugin.source ?? null,
  digest: plugin.digest ?? null,
  version: plugin.version ?? null,
  approved_hooks_fingerprint: plugin.approvedHooksFingerprint ?? null,
  view_grants_json: plugin.viewGrants ?? {},
  connection_revision: plugin.connectionRevision ?? null,
  inputs_json: plugin.inputs,
  enabled_project_ids_json: plugin.enabledProjectIds,
  server_settings_json: plugin.serverSettings ?? null,
  disabled_tools_json: plugin.disabledTools ?? null,
  tool_overrides_json: plugin.toolOverrides ?? null,
  installed_at: plugin.installedAt,
});

const decodeSecretInputs = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, InputValue)),
);
const secretEncoder = new TextEncoder();
const secretDecoder = new TextDecoder();
const secretKey = (pluginName: string) => `fide-plugin-inputs-${pluginName}`;
/** Secret store key holding a plugin's per-server OAuth grants (`PluginOAuth.ts`). */
export const pluginOAuthSecretKey = (pluginName: string) => `fide-plugin-oauth-${pluginName}`;

/**
 * Identifies a plugin's hooks as the user reviews them: each hook's event, server, tool, event
 * fields it sends, and for `turn.completed` its statuses and subagent setting, in any order.
 * Undefined when the manifest declares none. Literal values in a hook's `input` are not part of
 * it; the destination and the data leaving Fide are.
 */
export const hooksFingerprint = (hooks: ReadonlyArray<FidePluginHook>): string | undefined =>
  hooks.length === 0
    ? undefined
    : `sha256:${NodeCrypto.createHash("sha256")
        .update(
          hooks
            .map((hook) => JSON.stringify(summarizeHook(hook)))
            .toSorted()
            .join("\n"),
        )
        .digest("hex")}`;

export interface InstalledPlugin extends StoredPlugin {
  readonly viewFingerprint?: string;
  /** Fingerprint of the hooks the manifest declares now; undefined when it declares none. */
  readonly hooksFingerprint: string | undefined;
  /** The manifest declares hooks that differ from what the user approved, so none run. */
  readonly hooksPendingReview: boolean;
  /** Keys of sensitive inputs with a saved value; the values never leave the server. */
  readonly redactedInputs: ReadonlyArray<string>;
  /** Re-read from the folder; fails when the folder is missing, moved, or no longer valid. */
  readonly definition: Result.Result<PluginDefinition, PluginManifestError>;
}

// Bind the review to declared privileges and actual installations. Rebuilding HTML or
// changing a display title alone must not invalidate a project's grants.
const viewFingerprint = (plugin: InstalledPlugin, plugins: readonly InstalledPlugin[]) => {
  if (Result.isFailure(plugin.definition)) return undefined;
  const views = plugin.definition.success.views;
  if (!views?.length) return undefined;
  const connection = (owner: string, name: string) => {
    const target = owner === plugin.name ? plugin : plugins.find((p) => p.name === owner);
    if (!target || Result.isFailure(target.definition)) return [owner, name, null];
    const def = target.definition.success;
    return [
      owner,
      name,
      target.installedAt,
      target.connectionRevision,
      def.mcpServers.find((server) => server.name === name),
      def.serverUrls[name],
      def.serverHeaders[name],
      def.serverEnv[name],
      def.serverAuth[name],
      def.inputs,
    ];
  };
  const capabilities = views
    .map((view) =>
      JSON.stringify({
        id: view.id,
        source: view.source,
        resource: "server" in view.source ? connection(plugin.name, view.source.server) : undefined,
        tools: view.tools
          ?.map((tool) =>
            JSON.stringify([tool.name, connection(tool.plugin ?? plugin.name, tool.connection)]),
          )
          .toSorted(),
        actions: view.actions?.toSorted(),
        csp: view.csp,
        opening: view.openingTool,
      }),
    )
    .toSorted();
  return NodeCrypto.createHash("sha256")
    .update(JSON.stringify([plugin.installedAt, capabilities]))
    .digest("hex");
};

/** A plugin's hooks for one project, as the dispatcher needs them. */
export interface ProjectPluginHooks {
  readonly plugin: string;
  readonly hooks: ReadonlyArray<FidePluginHook>;
  readonly fingerprint: string;
  /** The manifest's hooks differ from what the user approved, so none of them run. */
  readonly pendingReview: boolean;
}

export interface EnabledPlugin {
  readonly definition: PluginDefinition;
  readonly inputs: InputValues;
}

/**
 * Validates inputs and splits sensitive ones out for the secret store. Omitted inputs keep their
 * `existing` value (a blank sensitive string counts as omitted, so a form can leave a saved
 * secret untouched); `clearInputs` resets an input to its manifest default.
 */
const partitionInputs = (
  specs: Readonly<Record<string, InputSpec>>,
  given: InputValues,
  pluginName: string,
  options?: {
    readonly existing?: InputValues;
    readonly clearInputs?: ReadonlyArray<string>;
    /** Agents never pass secrets: refuse any, and let a missing required one wait for Settings. */
    readonly withoutSecrets?: boolean;
  },
): Effect.Effect<
  { readonly plain: InputValues; readonly secret: InputValues },
  PluginRecordError
> => {
  const fail = (problem: string) =>
    Effect.fail(new PluginRecordError({ problem: `Plugin "${pluginName}": ${problem}` }));
  const declared = Object.keys(specs);
  const clearSet = new Set(options?.clearInputs ?? []);
  const unknown = [
    ...new Set([...Object.keys(given), ...clearSet].filter((key) => !Object.hasOwn(specs, key))),
  ];
  if (unknown.length > 0) {
    return fail(
      `unknown input ${unknown.map((key) => `"${key}"`).join(", ")}; ${
        declared.length === 0
          ? "this plugin declares no inputs"
          : `declared inputs are ${declared.map((key) => `"${key}"`).join(", ")}`
      }. Remove the unknown input.`,
    );
  }
  const existing = options?.existing ?? {};
  return Effect.gen(function* () {
    const candidate: Record<string, typeof InputValue.Type> = {};
    for (const [key, spec] of Object.entries(specs)) {
      const sensitive = spec.sensitive === true;
      if (sensitive && options?.withoutSecrets === true && Object.hasOwn(given, key)) {
        return yield* fail(
          `input "${key}" (${spec.title}) is secret, so it can't be passed here; leave it out and have the user set it in Settings → Plugins.`,
        );
      }
      const provided = Object.hasOwn(given, key) && !(sensitive && given[key] === "");
      if (provided && clearSet.has(key)) {
        return yield* fail(`input "${key}" cannot be both set and cleared.`);
      }
      const value = provided
        ? given[key]
        : !clearSet.has(key) && Object.hasOwn(existing, key)
          ? existing[key]
          : spec.default;

      if (
        value === undefined ||
        (spec.required === true && spec.type === "string" && value === "")
      ) {
        continue;
      }
      if (typeof value !== spec.type) {
        return yield* fail(
          `input "${key}" must be a ${spec.type} but is a ${typeof value}; provide a ${spec.type}.`,
        );
      }
      if (typeof value === "number") {
        if (!Number.isFinite(value)) {
          return yield* fail(`input "${key}" must be a finite number.`);
        }
        if (spec.min !== undefined && value < spec.min) {
          return yield* fail(
            `input "${key}" is ${value}, below the minimum ${spec.min}; raise it.`,
          );
        }
        if (spec.max !== undefined && value > spec.max) {
          return yield* fail(
            `input "${key}" is ${value}, above the maximum ${spec.max}; lower it.`,
          );
        }
      }
      if (spec.options !== undefined && !spec.options.some((option) => option.value === value)) {
        return yield* fail(
          `input "${key}" must be one of ${spec.options.map((option) => `"${option.value}"`).join(", ")}.`,
        );
      }
      candidate[key] = value;
    }

    const plain: Record<string, typeof InputValue.Type> = {};
    const secret: Record<string, typeof InputValue.Type> = {};
    for (const [key, spec] of Object.entries(specs)) {
      const sensitive = spec.sensitive === true;
      const active = isFidePluginInputActive(specs, candidate, key);
      if (!Object.hasOwn(candidate, key)) {
        // The plugin installs anyway; its servers report the missing input until it is set.
        if (active && spec.required === true && !(sensitive && options?.withoutSecrets === true)) {
          return yield* fail(`input "${key}" (${spec.title}) is required; provide a ${spec.type}.`);
        }
        continue;
      }
      const value = candidate[key]!;
      if (sensitive) secret[key] = value;
      else plain[key] = value;
    }
    return { plain, secret };
  });
};

/** The checkout folder inside `sourcesDir` that holds `root`, or undefined when `root` is elsewhere. */
export const checkoutOf = (
  sourcesDir: string,
  root: string,
  path: Path.Path,
): string | undefined => {
  const relative = path.relative(sourcesDir, root);
  if (
    relative === "" ||
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    return undefined;
  }
  const [first = ""] = relative.split(path.sep);
  return path.join(sourcesDir, first);
};

/**
 * Fide deletes and sweeps what is under `sourcesDir`, so a folder there is installed only through
 * the GitHub URL that fetched it, never as a path.
 */
export const managedFolderProblem = (
  sourcesDir: string,
  root: string,
  path: Path.Path,
): string | undefined =>
  checkoutOf(sourcesDir, root, path) === undefined
    ? undefined
    : `${root} is inside the folder where Fide keeps plugins it downloaded, which Fide cleans up. Install that plugin from its GitHub URL, or from a folder outside ${sourcesDir}.`;

/** Canonical `sha256:<hex>` digest over sorted relative paths and contents of a plugin folder (excluding `.git`). */
export const hashPluginFolder = Effect.fn("PluginRecord.hashPluginFolder")(function* (
  root: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const entries: Array<{
    readonly rel: string;
    readonly full: string;
    readonly kind: "file" | "link";
  }> = [];
  const walk = Effect.fn("PluginRecord.hashPluginFolder.walk")(function* (
    dir: string,
    prefix: string,
  ): Effect.fn.Return<void, PluginRecordError> {
    const names = yield* fs.readDirectory(dir).pipe(
      Effect.mapError(
        (cause) =>
          new PluginRecordError({
            problem: `Plugin folder "${dir}" could not be read (${cause.message}).`,
          }),
      ),
    );
    for (const name of names) {
      if (prefix === "" && name === ".git") continue;
      const full = path.join(dir, name);
      const rel = prefix === "" ? name : `${prefix}/${name}`;
      const info = yield* fs.lstat(full).pipe(
        Effect.mapError(
          (cause) =>
            new PluginRecordError({
              problem: `Plugin entry "${full}" could not be inspected (${cause.message}).`,
            }),
        ),
      );
      if (info.type === "Directory") {
        yield* walk(full, rel);
      } else if (info.type === "SymbolicLink") {
        entries.push({ rel, full, kind: "link" });
      } else if (info.type === "File") {
        entries.push({ rel, full, kind: "file" });
      }
    }
  });
  yield* walk(root, "");
  entries.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  const hash = NodeCrypto.createHash("sha256");
  for (const entry of entries) {
    if (entry.kind === "link") {
      const target = yield* fs.readLink(entry.full).pipe(
        Effect.mapError(
          (cause) =>
            new PluginRecordError({
              problem: `Plugin link "${entry.full}" could not be read (${cause.message}).`,
            }),
        ),
      );
      hash.update(`link\0${entry.rel}\0${target}\0\n`);
    } else {
      const bytes = yield* fs.readFile(entry.full).pipe(
        Effect.mapError(
          (cause) =>
            new PluginRecordError({
              problem: `Plugin file "${entry.full}" could not be read (${cause.message}).`,
            }),
        ),
      );
      hash.update(`file\0${entry.rel}\0${bytes.byteLength}\0`);
      hash.update(bytes);
      hash.update("\n");
    }
  }
  return `sha256:${hash.digest("hex")}`;
});

export class PluginRecord extends Context.Service<
  PluginRecord,
  {
    readonly list: () => Effect.Effect<ReadonlyArray<InstalledPlugin>, PluginError>;
    readonly install: (input: {
      readonly root: string;
      /** Passed only for a checkout under `pluginSourcesDir`; uninstalling deletes it. */
      readonly source?: FidePluginSource | undefined;
      /** True when `PluginSource` staged `root` inside `pluginSourcesDir` (e.g. a cloned bundle). */
      readonly managed?: boolean;
      /** Precomputed folder digest from `PluginSource.prepare`; computed when omitted. */
      readonly digest?: string;
      /** Expected `sha256:<hex>` digest from preview; fails if the folder changed since. */
      readonly expectedDigest?: string;
      readonly inputs?: InputValues;
      readonly enabledProjectIds?: ReadonlyArray<ProjectId>;
      /** The user reviewed the plugin's hooks as part of installing; agents leave them for review. */
      readonly approveHooks?: boolean;
      readonly approveViews?: boolean;
      /** For agents: refuse secret values and install without required secrets. */
      readonly withoutSecrets?: boolean;
    }) => Effect.Effect<InstalledPlugin, PluginError>;
    readonly uninstall: (name: string) => Effect.Effect<void, PluginError>;
    readonly connectionChanged: (name: string) => Effect.Effect<void, PluginError>;
    readonly setProjectEnabled: (input: {
      readonly viewFingerprint?: string;
      readonly reviewOnly?: boolean;
      readonly name: string;
      readonly projectId: ProjectId;
      readonly enabled: boolean;
    }) => Effect.Effect<InstalledPlugin, PluginError>;
    readonly setToolOverride: (
      input: FidePluginsSetToolOverrideInput,
    ) => Effect.Effect<InstalledPlugin, PluginError>;
    readonly setServerEnabled: (
      input: FidePluginsSetServerEnabledInput,
    ) => Effect.Effect<InstalledPlugin, PluginError>;
    readonly setToolEnabled: (input: {
      readonly name: string;
      readonly toolName: string;
      readonly enabled: boolean;
    }) => Effect.Effect<InstalledPlugin, PluginError>;
    readonly updateInputs: (input: {
      readonly name: string;
      readonly inputs: InputValues;
      readonly clearInputs?: ReadonlyArray<string>;
    }) => Effect.Effect<InstalledPlugin, PluginError>;
    /** Approves the hooks `fingerprint` names; fails when the manifest's hooks changed since. */
    readonly approveHooks: (input: {
      readonly name: string;
      readonly fingerprint: string;
    }) => Effect.Effect<InstalledPlugin, PluginError>;
    /** Hooks of the plugins on in a project; a plugin whose folder cannot be read has none. */
    readonly hooksForProject: (
      projectId: ProjectId,
    ) => Effect.Effect<ReadonlyArray<ProjectPluginHooks>, PluginError>;
    /** Resolves plain and secret inputs for server-side MCP launch only; never return to clients. */
    readonly resolveInputs: (name: string) => Effect.Effect<InputValues, PluginError>;
    /** Fails if an enabled plugin's folder is missing or invalid, so a project never silently loses one. */
    readonly enabledForProject: (
      projectId: ProjectId,
    ) => Effect.Effect<ReadonlyArray<EnabledPlugin>, PluginError>;
    /** Emits after each install, uninstall, input update, or enablement change is saved. */
    readonly changes: Stream.Stream<void>;
  }
>()("t3/fide/plugins/PluginRecord") {
  // Provides its own secret store so upstream layers that build PluginSkills need no edits.
  static readonly layer = Layer.effect(
    PluginRecord,
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const { sql } = yield* FideDatabase.FideDatabase;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const secrets = yield* ServerSecretStore.ServerSecretStore;
      const io = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
      const sourcesDir = pluginSourcesDir(config.stateDir, path);
      // Plugin edits also touch manifests and secrets, which are outside the SQLite transaction.
      const lock = yield* Semaphore.make(1);
      const changed = yield* PubSub.unbounded<void>();

      const db = <A, R>(
        effect: Effect.Effect<A, SqlError.SqlError | Schema.SchemaError, R>,
      ): Effect.Effect<A, PluginRecordError, R> =>
        effect.pipe(
          Effect.mapError(
            (cause) =>
              new PluginRecordError({
                problem: Schema.isSchemaError(cause)
                  ? `A plugin record in Fide's database (fide-state.sqlite) is malformed (${cause.message}). Fix or delete that plugins row; deleting it uninstalls that plugin.`
                  : `Fide's database (fide-state.sqlite) could not be used for plugin records (${cause.message}).`,
              }),
          ),
        );

      const listRows = SqlSchema.findAll({
        Request: Schema.Void,
        Result: PluginRow,
        execute: () => sql`SELECT * FROM plugins ORDER BY rowid`,
      });
      const insertRow = SqlSchema.void({
        Request: PluginRow,
        execute: (row) => sql`
          INSERT INTO plugins (
            name, root, source_json, digest, version, approved_hooks_fingerprint, inputs_json,
            view_grants_json, connection_revision, enabled_project_ids_json, server_settings_json, disabled_tools_json, tool_overrides_json, installed_at
          ) VALUES (
            ${row.name}, ${row.root}, ${row.source_json}, ${row.digest}, ${row.version},
            ${row.approved_hooks_fingerprint}, ${row.inputs_json}, ${row.view_grants_json}, ${row.connection_revision}, ${row.enabled_project_ids_json},
            ${row.server_settings_json}, ${row.disabled_tools_json}, ${row.tool_overrides_json}, ${row.installed_at}
          )
        `,
      });
      const updateRow = SqlSchema.void({
        Request: PluginRow,
        execute: (row) => sql`
          UPDATE plugins SET
            root = ${row.root},
            source_json = ${row.source_json},
            digest = ${row.digest},
            version = ${row.version},
            approved_hooks_fingerprint = ${row.approved_hooks_fingerprint},
            inputs_json = ${row.inputs_json},
            view_grants_json = ${row.view_grants_json},
            connection_revision = ${row.connection_revision},
            enabled_project_ids_json = ${row.enabled_project_ids_json},
            server_settings_json = ${row.server_settings_json},
            disabled_tools_json = ${row.disabled_tools_json},
            tool_overrides_json = ${row.tool_overrides_json},
            installed_at = ${row.installed_at}
          WHERE name = ${row.name}
        `,
      });
      const deleteRow = SqlSchema.void({
        Request: Schema.String,
        execute: (name) => sql`DELETE FROM plugins WHERE name = ${name}`,
      });

      const readSecrets = (name: string): Effect.Effect<InputValues, PluginRecordError> =>
        secrets.get(secretKey(name)).pipe(
          Effect.tapError((error) =>
            Effect.logWarning("Plugin secret operation failed", error._tag),
          ),
          Effect.mapError(
            () =>
              new PluginRecordError({
                problem: `Plugin "${name}": stored sensitive inputs could not be read from the secret store.`,
              }),
          ),
          Effect.flatMap(
            Option.match({
              onNone: () => Effect.succeed({} as InputValues),
              onSome: (bytes) =>
                decodeSecretInputs(secretDecoder.decode(bytes)).pipe(
                  Effect.tapError((error) =>
                    Effect.logWarning("Plugin secret operation failed", error._tag),
                  ),
                  Effect.mapError(
                    () =>
                      new PluginRecordError({
                        problem: `Plugin "${name}": stored sensitive inputs are unreadable; reconfigure or reinstall the plugin.`,
                      }),
                  ),
                ),
            }),
          ),
        );

      const writeSecrets = (
        name: string,
        values: InputValues,
      ): Effect.Effect<void, PluginRecordError> =>
        Object.keys(values).length === 0
          ? removeSecrets(name)
          : secrets.set(secretKey(name), secretEncoder.encode(JSON.stringify(values))).pipe(
              Effect.tapError((error) =>
                Effect.logWarning("Plugin secret operation failed", error._tag),
              ),
              Effect.mapError(
                () =>
                  new PluginRecordError({
                    problem: `Plugin "${name}": sensitive inputs could not be saved to the secret store.`,
                  }),
              ),
            );

      const removeSecrets = (name: string): Effect.Effect<void, PluginRecordError> =>
        secrets.remove(secretKey(name)).pipe(
          Effect.tapError((error) =>
            Effect.logWarning("Plugin secret operation failed", error._tag),
          ),
          Effect.mapError(
            () =>
              new PluginRecordError({
                problem: `Plugin "${name}": sensitive inputs could not be removed from the secret store.`,
              }),
          ),
        );

      const load = db(listRows()).pipe(Effect.map((rows) => rows.map(fromPluginRow)));

      const notify = PubSub.publish(changed, undefined);

      const insert = (plugin: StoredPlugin) =>
        db(insertRow(toPluginRow(plugin))).pipe(Effect.andThen(notify));
      const update = (plugin: StoredPlugin) =>
        db(updateRow(toPluginRow(plugin))).pipe(Effect.andThen(notify));
      const remove = (name: string) => db(deleteRow(name)).pipe(Effect.andThen(notify));

      const read = (root: string) => Effect.result(readPluginFolder(root)).pipe(Effect.provide(io));

      const toInstalled = (
        stored: StoredPlugin,
        definition: Result.Result<PluginDefinition, PluginManifestError>,
        storedSecrets: InputValues,
      ): InstalledPlugin => {
        const specs = Result.isSuccess(definition) ? definition.success.inputs : {};
        // A manifest may mark an input sensitive after install; its value stays in the plugins row
        // until the next updateInputs moves it, but clients still see it only as saved.
        const redacted = new Set(Object.keys(storedSecrets));
        for (const key of Object.keys(stored.inputs)) {
          if (specs[key]?.sensitive === true) redacted.add(key);
        }
        const current = Result.isSuccess(definition)
          ? hooksFingerprint(definition.success.hooks)
          : undefined;
        return {
          ...stored,
          hooksFingerprint: current,
          hooksPendingReview: current !== undefined && current !== stored.approvedHooksFingerprint,
          inputs: Object.fromEntries(
            Object.entries(stored.inputs).filter(([key]) => !redacted.has(key)),
          ),
          redactedInputs: [...redacted].toSorted(),
          definition,
        };
      };

      const withDefinition = Effect.fn("PluginRecord.withDefinition")(function* (
        stored: StoredPlugin,
      ) {
        const [definition, storedSecrets] = yield* Effect.all([
          read(stored.root),
          readSecrets(stored.name),
        ]);
        return toInstalled(stored, definition, storedSecrets);
      });

      const find = (plugins: ReadonlyArray<StoredPlugin>, name: string) => {
        const stored = plugins.find((plugin) => plugin.name === name);
        return stored === undefined
          ? Effect.fail(
              new PluginRecordError({
                problem: `Plugin "${name}" is not installed${
                  plugins.length === 0
                    ? ""
                    : `; installed plugins are ${plugins.map((plugin) => plugin.name).join(", ")}`
                }.`,
              }),
            )
          : Effect.succeed(stored);
      };

      const currentViewFingerprint = Effect.fn("PluginRecord.currentViewFingerprint")(function* (
        plugin: InstalledPlugin,
        stored: readonly StoredPlugin[],
      ) {
        if (Result.isFailure(plugin.definition)) return undefined;
        const owners = new Set(
          plugin.definition.success.views?.flatMap(
            (v) => v.tools?.map((t) => t.plugin ?? plugin.name) ?? [],
          ),
        );
        const dependencies = yield* Effect.forEach(
          stored.filter((p) => p.name !== plugin.name && owners.has(p.name)),
          withDefinition,
        );
        return viewFingerprint(plugin, dependencies);
      });

      return PluginRecord.of({
        connectionChanged: Effect.fn("PluginRecord.connectionChanged")(function* (name) {
          yield* lock.withPermits(1)(
            Effect.gen(function* () {
              const stored = yield* find(yield* load, name);
              yield* update({ ...stored, connectionRevision: NodeCrypto.randomUUID() });
            }),
          );
        }),
        changes: Stream.fromPubSub(changed),
        list: Effect.fn("PluginRecord.list")(function* () {
          const plugins = yield* lock.withPermits(1)(load);
          const installed = yield* Effect.forEach(plugins, withDefinition);
          return installed.map((plugin) => {
            const fingerprint = viewFingerprint(plugin, installed);
            return fingerprint ? { ...plugin, viewFingerprint: fingerprint } : plugin;
          });
        }),

        install: Effect.fn("PluginRecord.install")(function* (input) {
          if (!path.isAbsolute(input.root)) {
            return yield* new PluginRecordError({
              problem: `Plugin folder "${input.root}" must be an absolute path on this environment; give the full path.`,
            });
          }
          const root = path.resolve(input.root);
          if (input.source === undefined && input.managed !== true) {
            const problem = managedFolderProblem(sourcesDir, root, path);
            if (problem !== undefined) return yield* new PluginRecordError({ problem });
          }
          const definition = yield* readPluginFolder(root).pipe(Effect.provide(io));
          const digest = input.digest ?? (yield* hashPluginFolder(root).pipe(Effect.provide(io)));
          if (input.expectedDigest !== undefined && input.expectedDigest !== digest) {
            return yield* new PluginRecordError({
              problem: `Plugin "${definition.name}" changed since it was previewed. Run preview again before installing.`,
            });
          }
          const { plain, secret } = yield* partitionInputs(
            definition.inputs,
            input.inputs ?? {},
            definition.name,
            input.withoutSecrets === true ? { withoutSecrets: true } : undefined,
          );
          return yield* lock.withPermits(1)(
            Effect.gen(function* () {
              const plugins = yield* load;
              const existing = plugins.find((plugin) => plugin.name === definition.name);
              if (existing !== undefined) {
                return yield* new PluginRecordError({
                  problem: `Plugin "${definition.name}" is already installed from ${existing.root}; uninstall it first to install it again.`,
                });
              }
              const stored: StoredPlugin = {
                name: definition.name,
                root,
                ...(input.source === undefined ? {} : { source: input.source }),
                digest,
                ...(definition.version === undefined ? {} : { version: definition.version }),
                ...(input.approveHooks === true && hooksFingerprint(definition.hooks) !== undefined
                  ? { approvedHooksFingerprint: hooksFingerprint(definition.hooks)! }
                  : {}),
                inputs: plain,
                enabledProjectIds: [...new Set(input.enabledProjectIds ?? [])],
                installedAt: DateTime.formatIso(yield* DateTime.now),
              };
              const fingerprint =
                input.approveViews && definition.views?.length
                  ? yield* currentViewFingerprint(
                      toInstalled(stored, Result.succeed(definition), secret),
                      plugins,
                    )
                  : undefined;
              const reviewed = fingerprint
                ? {
                    ...stored,
                    viewGrants: Object.fromEntries(
                      stored.enabledProjectIds.map((id) => [id, fingerprint]),
                    ),
                  }
                : stored;
              yield* writeSecrets(definition.name, secret);
              yield* insert(reviewed).pipe(
                Effect.onError(() => removeSecrets(definition.name).pipe(Effect.ignore)),
              );
              return toInstalled(reviewed, Result.succeed(definition), secret);
            }),
          );
        }),

        updateInputs: Effect.fn("PluginRecord.updateInputs")(function* (input) {
          return yield* lock.withPermits(1)(
            Effect.gen(function* () {
              const plugins = yield* load;
              const stored = yield* find(plugins, input.name);
              const definition = yield* readPluginFolder(stored.root).pipe(Effect.provide(io));
              const existingSecrets = yield* readSecrets(stored.name);
              // Partitioning against the current manifest also moves an input it newly marks
              // sensitive out of the plugins table.
              const { plain, secret } = yield* partitionInputs(
                definition.inputs,
                input.inputs,
                definition.name,
                {
                  existing: { ...stored.inputs, ...existingSecrets },
                  ...(input.clearInputs === undefined ? {} : { clearInputs: input.clearInputs }),
                },
              );
              const next: StoredPlugin = {
                ...stored,
                inputs: plain,
                ...(!Equal.equals(secret, existingSecrets) ||
                (definition.mcpServers.some((server) => server.transport !== "stdio") &&
                  !Equal.equals(plain, stored.inputs))
                  ? { connectionRevision: NodeCrypto.randomUUID() }
                  : {}),
              };
              yield* writeSecrets(stored.name, secret);
              yield* update(next).pipe(
                Effect.onError(() =>
                  writeSecrets(stored.name, existingSecrets).pipe(Effect.ignore),
                ),
              );
              return toInstalled(next, Result.succeed(definition), secret);
            }),
          );
        }),

        approveHooks: Effect.fn("PluginRecord.approveHooks")(function* (input) {
          return yield* lock.withPermits(1)(
            Effect.gen(function* () {
              const plugins = yield* load;
              const stored = yield* find(plugins, input.name);
              const definition = yield* readPluginFolder(stored.root).pipe(Effect.provide(io));
              const current = hooksFingerprint(definition.hooks);
              if (current === undefined) {
                return yield* new PluginRecordError({
                  problem: `Plugin "${input.name}" declares no hooks to approve.`,
                });
              }
              if (current !== input.fingerprint) {
                return yield* new PluginRecordError({
                  problem: `The hooks of plugin "${input.name}" changed since you reviewed them. Review them again, then approve.`,
                });
              }
              const next: StoredPlugin = { ...stored, approvedHooksFingerprint: current };
              const storedSecrets = yield* readSecrets(stored.name);
              yield* update(next);
              return toInstalled(next, Result.succeed(definition), storedSecrets);
            }),
          );
        }),

        hooksForProject: Effect.fn("PluginRecord.hooksForProject")(function* (projectId) {
          const plugins = yield* lock.withPermits(1)(load);
          const found = yield* Effect.forEach(
            plugins.filter((plugin) => plugin.enabledProjectIds.includes(projectId)),
            (stored) =>
              read(stored.root).pipe(
                Effect.map((definition): ReadonlyArray<ProjectPluginHooks> => {
                  if (Result.isFailure(definition)) return [];
                  const fingerprint = hooksFingerprint(definition.success.hooks);
                  return fingerprint === undefined
                    ? []
                    : [
                        {
                          plugin: stored.name,
                          hooks: definition.success.hooks,
                          fingerprint,
                          pendingReview: fingerprint !== stored.approvedHooksFingerprint,
                        },
                      ];
                }),
              ),
          );
          return found.flat();
        }),

        uninstall: Effect.fn("PluginRecord.uninstall")(function* (name) {
          yield* lock.withPermits(1)(
            Effect.gen(function* () {
              const plugins = yield* load;
              const stored = yield* find(plugins, name);
              // Only a checkout Fide fetched into its own folder; never a folder the user chose.
              const checkout =
                stored.source === undefined ? undefined : checkoutOf(sourcesDir, stored.root, path);
              if (checkout !== undefined) {
                yield* fs.remove(checkout, { recursive: true, force: true }).pipe(
                  Effect.mapError(
                    (cause) =>
                      new PluginRecordError({
                        problem: `Could not delete the files of plugin "${name}" at ${checkout} (${cause.message}); delete the folder yourself or fix its permissions, then uninstall again.`,
                      }),
                  ),
                );
              }
              yield* remove(name);
              // After saving, so a failed save never leaves an installed plugin without its secrets.
              yield* removeSecrets(name).pipe(
                Effect.tapError((error) =>
                  Effect.logWarning("Plugin secret operation failed", error._tag),
                ),
                Effect.mapError(
                  () =>
                    new PluginRecordError({
                      problem: `Plugin "${name}" was uninstalled, but its sensitive inputs could not be removed from the secret store; installing it again overwrites them.`,
                    }),
                ),
              );
              yield* secrets.remove(pluginOAuthSecretKey(name)).pipe(
                Effect.tapError((error) =>
                  Effect.logWarning("Plugin secret operation failed", error._tag),
                ),
                Effect.mapError(
                  () =>
                    new PluginRecordError({
                      problem: `Plugin "${name}" was uninstalled, but its saved OAuth tokens could not be removed from the secret store.`,
                    }),
                ),
              );
            }),
          );
        }),

        setProjectEnabled: Effect.fn("PluginRecord.setProjectEnabled")(function* (input) {
          return yield* lock.withPermits(1)(
            Effect.gen(function* () {
              const plugins = yield* load;
              const stored = yield* find(plugins, input.name);
              const [definition, storedSecrets] = yield* Effect.all([
                read(stored.root),
                readSecrets(stored.name),
              ]);
              if (input.enabled && Result.isFailure(definition)) return yield* definition.failure;
              if (
                input.reviewOnly &&
                (!input.enabled ||
                  !input.viewFingerprint ||
                  !stored.enabledProjectIds.includes(input.projectId))
              )
                return yield* new PluginRecordError({
                  problem: "This plugin is no longer enabled for the project.",
                });
              const grants = new Map(Object.entries(stored.viewGrants ?? {}));
              if (!input.enabled) grants.delete(input.projectId);
              else if (input.viewFingerprint) {
                const actual = yield* currentViewFingerprint(
                  toInstalled(stored, definition, storedSecrets),
                  plugins,
                );
                if (actual !== input.viewFingerprint)
                  return yield* new PluginRecordError({
                    problem: "Plugin permissions changed. Reopen the view to review them.",
                  });
                grants.set(input.projectId, actual);
              }
              const others = stored.enabledProjectIds.filter((id) => id !== input.projectId);
              const next: StoredPlugin = {
                ...stored,
                viewGrants: Object.fromEntries(grants),
                enabledProjectIds: input.enabled ? [...others, input.projectId] : others,
              };
              yield* update(next);
              return toInstalled(next, definition, storedSecrets);
            }),
          );
        }),

        setServerEnabled: Effect.fn("PluginRecord.setServerEnabled")(function* ({
          name,
          server,
          projectId,
          enabled,
        }) {
          return yield* lock.withPermits(1)(
            Effect.gen(function* () {
              const stored = yield* find(yield* load, name);
              const definition = yield* read(stored.root);
              if (Result.isFailure(definition)) return yield* definition.failure;
              if (
                !definition.success.mcpServers.some((s) => s.name === server) ||
                (projectId !== null && !stored.enabledProjectIds.includes(projectId))
              )
                return yield* new PluginRecordError({
                  problem: "This plugin server is no longer available in the selected scope.",
                });
              const { serverSettings, ...rest } = stored;
              const settings = (serverSettings ?? []).filter(
                (s) => s.server !== server || s.projectId !== projectId,
              );
              if (enabled !== pluginServerEnabled(settings, server, null))
                settings.push({ server, projectId, enabled });
              const next = { ...rest, ...(settings.length ? { serverSettings: settings } : {}) };
              yield* update(next);
              return toInstalled(next, definition, yield* readSecrets(name));
            }),
          );
        }),
        setToolEnabled: Effect.fn("PluginRecord.setToolEnabled")(function* (input) {
          return yield* lock.withPermits(1)(
            Effect.gen(function* () {
              const plugins = yield* load;
              const stored = yield* find(plugins, input.name);
              const { disabledTools, ...rest } = stored;
              const disabled = new Set(disabledTools);
              if (input.enabled) disabled.delete(input.toolName);
              else disabled.add(input.toolName);
              const next: StoredPlugin = {
                ...rest,
                ...(disabled.size === 0 ? {} : { disabledTools: [...disabled].sort() }),
              };
              const [definition, storedSecrets] = yield* Effect.all([
                read(stored.root),
                readSecrets(stored.name),
              ]);
              yield* update(next);
              return toInstalled(next, definition, storedSecrets);
            }),
          );
        }),

        setToolOverride: Effect.fn("PluginRecord.setToolOverride")(function* (input) {
          return yield* lock.withPermits(1)(
            Effect.gen(function* () {
              const plugins = yield* load;
              const stored = yield* find(plugins, input.name);
              const { toolOverrides, ...rest } = stored;
              const overrides = new Map(
                Object.entries(toolOverrides ?? {}).filter(
                  ([, override]) => override.description !== undefined,
                ),
              );
              if (input.description === null) overrides.delete(input.toolName);
              else overrides.set(input.toolName, { description: input.description });
              const next: StoredPlugin = {
                ...rest,
                ...(overrides.size === 0 ? {} : { toolOverrides: Object.fromEntries(overrides) }),
              };
              const [definition, storedSecrets] = yield* Effect.all([
                read(stored.root),
                readSecrets(stored.name),
              ]);
              yield* update(next);
              return toInstalled(next, definition, storedSecrets);
            }),
          );
        }),

        resolveInputs: Effect.fn("PluginRecord.resolveInputs")(function* (name) {
          return yield* lock.withPermits(1)(
            Effect.gen(function* () {
              const plugins = yield* load;
              const stored = yield* find(plugins, name);
              const storedSecrets = yield* readSecrets(stored.name);
              return { ...stored.inputs, ...storedSecrets };
            }),
          );
        }),

        enabledForProject: Effect.fn("PluginRecord.enabledForProject")(function* (projectId) {
          const plugins = yield* lock.withPermits(1)(load);
          return yield* Effect.forEach(
            plugins.filter((plugin) => plugin.enabledProjectIds.includes(projectId)),
            (stored) =>
              readPluginFolder(stored.root).pipe(
                Effect.provide(io),
                Effect.map((definition): EnabledPlugin => ({ definition, inputs: stored.inputs })),
              ),
          );
        }),
      });
    }),
  ).pipe(
    Layer.provide(ServerSecretStore.layer.pipe(Layer.provide(PlatformNodeCrypto.layer))),
    // Unpiped, so every consumer shares one client.
    Layer.provide(FideDatabase.layer),
  );
}
