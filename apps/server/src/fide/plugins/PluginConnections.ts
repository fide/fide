// oxlint-disable effecttsgo/node-builtin-import -- Deterministic SHA-256 config fingerprints and opaque UUID connection ids.
import * as NodeCrypto from "node:crypto";
import {
  FidePluginError,
  mcpServerTransportSummary,
  type FideManagedConnection,
  type FidePluginConnectionBinding,
  type FidePluginOAuthState,
  type McpServerConfig,
  type ProjectId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SqlSchema from "effect/sql/SqlSchema";

import * as FideDatabase from "../persistence/FideDatabase.ts";
import type { InstalledPlugin } from "./PluginRecord.ts";
import type { PluginToolCatalog } from "./PluginToolCatalog.ts";

const ConnectionRow = Schema.Struct({
  id: Schema.String,
  owner_kind: Schema.Literals(["standalone", "plugin"]),
  owner_plugin: Schema.String,
  server_name: Schema.String,
  config_fingerprint: Schema.String,
  account_label: Schema.NullOr(Schema.String),
  created_at: Schema.String,
  updated_at: Schema.String,
});
type ConnectionRow = typeof ConnectionRow.Type;

const BindingRow = Schema.Struct({
  project_id: Schema.String,
  plugin_name: Schema.String,
  dependency_id: Schema.String,
  connection_id: Schema.String,
  approved_tools_json: Schema.String,
  created_at: Schema.String,
  updated_at: Schema.String,
});
type BindingRow = typeof BindingRow.Type;

export interface StandaloneConnectionOAuthInfo {
  readonly state: FidePluginOAuthState;
  /** Verified account identity if known; undefined when the service supplies no identity. */
  readonly accountLabel?: string | undefined;
  /** Stable authorization server issuer (never a short-lived access/refresh token). */
  readonly issuer?: string | undefined;
}

export interface ReconcileConnectionsInput {
  readonly standaloneServers: Readonly<Record<string, McpServerConfig>>;
  readonly plugins: ReadonlyArray<InstalledPlugin>;
  readonly standaloneOAuth?: Readonly<Record<string, StandaloneConnectionOAuthInfo>> | undefined;
  readonly catalog?: PluginToolCatalog["Service"] | undefined;
}

export interface ResolvedConnectionTarget {
  readonly connection: FideManagedConnection;
  readonly approvedTools: ReadonlyArray<string>;
}

const sha256 = (value: unknown): string =>
  NodeCrypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");

const standaloneConfigFingerprint = (
  serverName: string,
  config: McpServerConfig,
  oauth?: StandaloneConnectionOAuthInfo,
): string => {
  const transport = config.transport;
  if (transport.type === "stdio") {
    return sha256([
      "standalone",
      serverName,
      "stdio",
      transport.command,
      transport.args,
      transport.env.map((entry) => entry.name).toSorted(),
    ]);
  }
  return sha256([
    "standalone",
    serverName,
    "http",
    transport.url,
    transport.headers.map((entry) => entry.name).toSorted(),
    transport.oauth?.clientId ?? "",
    oauth?.issuer ?? "",
    oauth?.accountLabel ?? "",
  ]);
};

const pluginConfigFingerprint = (plugin: InstalledPlugin, serverName: string): string => {
  if (Result.isFailure(plugin.definition)) {
    return sha256(["plugin", plugin.name, serverName, plugin.installedAt, "unavailable"]);
  }
  const def = plugin.definition.success;
  const server = def.mcpServers.find((entry) => entry.name === serverName);
  return sha256([
    "plugin",
    plugin.name,
    serverName,
    plugin.installedAt,
    plugin.connectionRevision,
    server ?? null,
    def.serverUrls[serverName] ?? null,
    Object.keys(def.serverHeaders[serverName] ?? {}).toSorted(),
    Object.keys(def.serverEnv[serverName] ?? {}).toSorted(),
    def.serverAuth[serverName]?.clientId ?? null,
  ]);
};

const dbError = (operation: string) => (cause: { readonly message: string }) =>
  new FidePluginError({
    message: `Could not ${operation} plugin connections (${cause.message}).`,
  });

const ApprovedToolsJson = Schema.fromJsonString(Schema.Array(Schema.String));
const encodeApprovedTools = Schema.encodeSync(ApprovedToolsJson);
const decodeApprovedTools = Schema.decodeUnknownOption(ApprovedToolsJson);

const parseApprovedTools = (raw: string): ReadonlyArray<string> => {
  const decoded = decodeApprovedTools(raw);
  return decoded._tag === "Some" ? decoded.value : [];
};

export class PluginConnections extends Context.Service<
  PluginConnections,
  {
    readonly reconcile: (
      input: ReconcileConnectionsInput,
    ) => Effect.Effect<ReadonlyArray<FideManagedConnection>, FidePluginError>;
    readonly bind: (input: {
      readonly projectId: ProjectId;
      readonly plugin: string;
      readonly dependencyId: string;
      readonly connectionId: string;
      readonly approvedTools: ReadonlyArray<string>;
    }) => Effect.Effect<void, FidePluginError>;
    readonly unbind: (input: {
      readonly projectId: ProjectId;
      readonly plugin: string;
      readonly dependencyId: string;
    }) => Effect.Effect<void, FidePluginError>;
    readonly unbindPlugin: (plugin: string) => Effect.Effect<void, FidePluginError>;
    readonly listBindings: (
      plugins: ReadonlyArray<InstalledPlugin>,
      liveConnectionIds: ReadonlySet<string>,
    ) => Effect.Effect<ReadonlyArray<FidePluginConnectionBinding>, FidePluginError>;
    readonly resolveBinding: (input: {
      readonly projectId: ProjectId;
      readonly plugin: string;
      readonly dependencyId: string;
      readonly liveConnections: ReadonlyArray<FideManagedConnection>;
    }) => Effect.Effect<ResolvedConnectionTarget | null, FidePluginError>;
  }
>()("t3/fide/plugins/PluginConnections") {
  static readonly layer = Layer.effect(
    PluginConnections,
    Effect.gen(function* () {
      const { sql } = yield* FideDatabase.FideDatabase;

      const listRows = SqlSchema.findAll({
        Request: Schema.Void,
        Result: ConnectionRow,
        execute: () => sql`SELECT * FROM fide_mcp_connections`,
      });
      const upsertRow = SqlSchema.void({
        Request: Schema.Struct({
          id: Schema.String,
          owner_kind: Schema.Literals(["standalone", "plugin"]),
          owner_plugin: Schema.String,
          server_name: Schema.String,
          config_fingerprint: Schema.String,
          account_label: Schema.NullOr(Schema.String),
          now: Schema.String,
        }),
        execute: (row) => sql`
          INSERT INTO fide_mcp_connections (
            id, owner_kind, owner_plugin, server_name, config_fingerprint, account_label, created_at, updated_at
          ) VALUES (
            ${row.id}, ${row.owner_kind}, ${row.owner_plugin}, ${row.server_name},
            ${row.config_fingerprint}, ${row.account_label}, ${row.now}, ${row.now}
          )
          ON CONFLICT(owner_kind, owner_plugin, server_name) DO UPDATE SET
            id = excluded.id,
            config_fingerprint = excluded.config_fingerprint,
            account_label = excluded.account_label,
            updated_at = excluded.updated_at
        `,
      });
      const deleteConnection = SqlSchema.void({
        Request: Schema.String,
        execute: (id) => sql`DELETE FROM fide_mcp_connections WHERE id = ${id}`,
      });
      const findConnectionById = SqlSchema.findOneOption({
        Request: Schema.String,
        Result: ConnectionRow,
        execute: (id) => sql`SELECT * FROM fide_mcp_connections WHERE id = ${id}`,
      });
      const listBindingRows = SqlSchema.findAll({
        Request: Schema.Void,
        Result: BindingRow,
        execute: () => sql`SELECT * FROM fide_plugin_connection_bindings`,
      });
      const findBindingRow = SqlSchema.findOneOption({
        Request: Schema.Struct({
          project_id: Schema.String,
          plugin_name: Schema.String,
          dependency_id: Schema.String,
        }),
        Result: BindingRow,
        execute: (req) => sql`
          SELECT * FROM fide_plugin_connection_bindings
          WHERE project_id = ${req.project_id}
            AND plugin_name = ${req.plugin_name}
            AND dependency_id = ${req.dependency_id}
        `,
      });
      const upsertBinding = SqlSchema.void({
        Request: Schema.Struct({
          project_id: Schema.String,
          plugin_name: Schema.String,
          dependency_id: Schema.String,
          connection_id: Schema.String,
          approved_tools_json: Schema.String,
          now: Schema.String,
        }),
        execute: (row) => sql`
          INSERT INTO fide_plugin_connection_bindings (
            project_id, plugin_name, dependency_id, connection_id, approved_tools_json, created_at, updated_at
          ) VALUES (
            ${row.project_id}, ${row.plugin_name}, ${row.dependency_id},
            ${row.connection_id}, ${row.approved_tools_json}, ${row.now}, ${row.now}
          )
          ON CONFLICT(project_id, plugin_name, dependency_id) DO UPDATE SET
            connection_id = excluded.connection_id,
            approved_tools_json = excluded.approved_tools_json,
            updated_at = excluded.updated_at
        `,
      });
      const deleteBinding = SqlSchema.void({
        Request: Schema.Struct({
          project_id: Schema.String,
          plugin_name: Schema.String,
          dependency_id: Schema.String,
        }),
        execute: (req) => sql`
          DELETE FROM fide_plugin_connection_bindings
          WHERE project_id = ${req.project_id}
            AND plugin_name = ${req.plugin_name}
            AND dependency_id = ${req.dependency_id}
        `,
      });
      const deletePluginBindings = SqlSchema.void({
        Request: Schema.String,
        execute: (plugin) =>
          sql`DELETE FROM fide_plugin_connection_bindings WHERE plugin_name = ${plugin}`,
      });

      const ownerKey = (kind: "standalone" | "plugin", ownerPlugin: string, serverName: string) =>
        `${kind}\0${ownerPlugin}\0${serverName}`;

      const reconcile = Effect.fn("PluginConnections.reconcile")(function* (
        input: ReconcileConnectionsInput,
      ) {
        const existingRows = yield* listRows(undefined).pipe(Effect.mapError(dbError("read")));
        const existingByOwner = new Map<string, ConnectionRow>(
          existingRows.map((row) => [
            ownerKey(row.owner_kind, row.owner_plugin, row.server_name),
            row,
          ]),
        );
        const now = DateTime.formatIso(yield* DateTime.now);
        const seenOwnerKeys = new Set<string>();
        const live: FideManagedConnection[] = [];

        const ensureRow = Effect.fn("PluginConnections.ensureRow")(function* (params: {
          readonly ownerKind: "standalone" | "plugin";
          readonly ownerPlugin: string;
          readonly serverName: string;
          readonly configFingerprint: string;
          readonly accountLabel: string | null;
        }) {
          const key = ownerKey(params.ownerKind, params.ownerPlugin, params.serverName);
          seenOwnerKeys.add(key);
          const prev = existingByOwner.get(key);
          // Preserve stable opaque ID across restarts and ordinary token refreshes,
          // but rotate ID whenever config or verified account continuity changes.
          const sameIdentity =
            prev !== undefined && prev.config_fingerprint === params.configFingerprint;
          const id = sameIdentity ? prev.id : `conn_${NodeCrypto.randomUUID()}`;
          if (!sameIdentity || prev.account_label !== params.accountLabel) {
            yield* upsertRow({
              id,
              owner_kind: params.ownerKind,
              owner_plugin: params.ownerPlugin,
              server_name: params.serverName,
              config_fingerprint: params.configFingerprint,
              account_label: params.accountLabel,
              now,
            }).pipe(Effect.mapError(dbError("save")));
          }
          return id;
        });

        for (const [serverName, config] of Object.entries(input.standaloneServers).toSorted(
          ([a], [b]) => a.localeCompare(b),
        )) {
          const oauthInfo = input.standaloneOAuth?.[serverName];
          const id = yield* ensureRow({
            ownerKind: "standalone",
            ownerPlugin: "",
            serverName,
            configFingerprint: standaloneConfigFingerprint(serverName, config, oauthInfo),
            accountLabel: oauthInfo?.accountLabel ?? null,
          });
          live.push({
            id,
            ownerKind: "standalone",
            serverName,
            transport: config.transport.type,
            summary: mcpServerTransportSummary(config.transport),
            ...(config.transport.type === "http" ? { url: config.transport.url } : {}),
            ...(oauthInfo ? { oauth: oauthInfo.state } : {}),
            ...(oauthInfo?.accountLabel ? { accountLabel: oauthInfo.accountLabel } : {}),
            agentEnabled: config.enabled,
          });
        }

        for (const plugin of [...input.plugins].toSorted((a, b) => a.name.localeCompare(b.name))) {
          if (Result.isFailure(plugin.definition)) continue;
          const def = plugin.definition.success;
          for (const server of def.mcpServers) {
            const id = yield* ensureRow({
              ownerKind: "plugin",
              ownerPlugin: plugin.name,
              serverName: server.name,
              configFingerprint: pluginConfigFingerprint(plugin, server.name),
              accountLabel: null,
            });
            const status = input.catalog?.serverStatus(plugin.name, server.name);
            const url =
              server.transport === "stdio"
                ? undefined
                : (def.serverUrls[server.name] ?? server.url);
            live.push({
              id,
              ownerKind: "plugin",
              ownerPlugin: plugin.name,
              serverName: server.name,
              transport: server.transport,
              summary:
                server.transport === "stdio"
                  ? [server.command, ...server.args].join(" ")
                  : (url ?? server.url),
              ...(url !== undefined ? { url } : {}),
              ...(status?.oauth ? { oauth: status.oauth } : {}),
              agentEnabled: plugin.enabledProjectIds.length > 0,
            });
          }
        }

        for (const row of existingRows) {
          const key = ownerKey(row.owner_kind, row.owner_plugin, row.server_name);
          if (!seenOwnerKeys.has(key)) {
            yield* deleteConnection(row.id).pipe(Effect.mapError(dbError("prune")));
          }
        }

        return live;
      });

      const bind = Effect.fn("PluginConnections.bind")(function* (input: {
        readonly projectId: ProjectId;
        readonly plugin: string;
        readonly dependencyId: string;
        readonly connectionId: string;
        readonly approvedTools: ReadonlyArray<string>;
      }) {
        const found = yield* findConnectionById(input.connectionId).pipe(
          Effect.mapError(dbError("verify")),
        );
        if (found._tag === "None") {
          return yield* new FidePluginError({
            message: `Connection "${input.connectionId}" is no longer available on this environment.`,
          });
        }
        yield* upsertBinding({
          project_id: input.projectId,
          plugin_name: input.plugin,
          dependency_id: input.dependencyId,
          connection_id: input.connectionId,
          approved_tools_json: encodeApprovedTools([...new Set(input.approvedTools)].toSorted()),
          now: DateTime.formatIso(yield* DateTime.now),
        }).pipe(Effect.mapError(dbError("bind")));
      });

      const unbind = Effect.fn("PluginConnections.unbind")(function* (input: {
        readonly projectId: ProjectId;
        readonly plugin: string;
        readonly dependencyId: string;
      }) {
        yield* deleteBinding({
          project_id: input.projectId,
          plugin_name: input.plugin,
          dependency_id: input.dependencyId,
        }).pipe(Effect.mapError(dbError("unbind")));
      });

      const unbindPlugin = Effect.fn("PluginConnections.unbindPlugin")(function* (plugin: string) {
        yield* deletePluginBindings(plugin).pipe(Effect.mapError(dbError("unbind")));
      });

      const listBindings = Effect.fn("PluginConnections.listBindings")(function* (
        plugins: ReadonlyArray<InstalledPlugin>,
        liveConnectionIds: ReadonlySet<string>,
      ) {
        const rows = yield* listBindingRows(undefined).pipe(Effect.mapError(dbError("list")));
        const pluginByName = new Map(plugins.map((plugin) => [plugin.name, plugin]));
        return rows.map((row): FidePluginConnectionBinding => {
          const plugin = pluginByName.get(row.plugin_name);
          const def = plugin && Result.isSuccess(plugin.definition) ? plugin.definition.success : null;
          const views =
            def?.views
              ?.filter((view) =>
                view.tools?.some(
                  (tool) => tool.plugin === undefined && tool.connection === row.dependency_id,
                ),
              )
              .map((view) => view.title) ?? [];
          const hooks =
            def?.hooks
              .filter((hook) => hook.server === row.dependency_id)
              .map((hook) => `${hook.event} → ${hook.tool}`) ?? [];
          return {
            projectId: row.project_id as ProjectId,
            plugin: row.plugin_name,
            dependencyId: row.dependency_id,
            connectionId: row.connection_id,
            stale: !liveConnectionIds.has(row.connection_id),
            views,
            hooks,
            updatedAt: row.updated_at,
          };
        });
      });

      const resolveBinding = Effect.fn("PluginConnections.resolveBinding")(function* (input: {
        readonly projectId: ProjectId;
        readonly plugin: string;
        readonly dependencyId: string;
        readonly liveConnections: ReadonlyArray<FideManagedConnection>;
      }) {
        const row = yield* findBindingRow({
          project_id: input.projectId,
          plugin_name: input.plugin,
          dependency_id: input.dependencyId,
        }).pipe(Effect.mapError(dbError("resolve")));
        if (row._tag === "None") return null;
        const connection = input.liveConnections.find(
          (candidate) => candidate.id === row.value.connection_id,
        );
        if (!connection) return null;
        return {
          connection,
          approvedTools: parseApprovedTools(row.value.approved_tools_json),
        };
      });

      return PluginConnections.of({
        reconcile,
        bind,
        unbind,
        unbindPlugin,
        listBindings,
        resolveBinding,
      });
    }),
  );
}
