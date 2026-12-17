// oxlint-disable effecttsgo/node-builtin-import -- Inspect temporary SQLite files and permissions.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";

import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../../config.ts";
import { initializeV2Database } from "../../persistence/initializeV2Database.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as FideDatabase from "./FideDatabase.ts";
import initial from "./Migrations/001_FideInitial.ts";
import {
  fideMigrationHead,
  fideMigrationManifest,
  makeRunFideMigrations,
  runFideMigrations,
} from "./FideMigrations.ts";

const FIDE_TABLES = [
  "a2a_cards",
  "api_keys",
  "builtin_tool_policies",
  "event_cursors",
  "external_threads",
  "fide_mcp_connections",
  "fide_plugin_connection_bindings",
  "oauth_grants",
  "plugin_hook_claims",
  "plugin_hook_pull_request_states",
  "plugins",
  "t3_import_destinations",
  "t3_import_origins",
  "t3_import_sessions",
  "t3_import_threads",
  "thread_suggestions",
];

const withTempDir = <A, E, R>(use: (dir: string) => Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "fide-database-"))),
    use,
    (dir) => Effect.sync(() => NodeFS.rmSync(dir, { recursive: true, force: true })),
  );

const open = (dbPath: string) =>
  FideDatabase.layerFromPath(dbPath).pipe(Layer.provide(NodeServices.layer));

const tableNames = Effect.gen(function* () {
  const { sql } = yield* FideDatabase.FideDatabase;
  const rows = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master
    WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != 'fide_migrations'
    ORDER BY name
  `;
  return rows.map((row) => row.name);
});

const ledger = (sql: SqlClient.SqlClient) =>
  sql<{ readonly migration_id: number; readonly name: string }>`
    SELECT migration_id, name FROM fide_migrations ORDER BY migration_id
  `.pipe(Effect.map((rows) => rows.map((row) => [row.migration_id, row.name] as const)));

const mode = (path: string) => NodeFS.statSync(path).mode & 0o777;

it.effect("migrates a fresh file and records the manifest", () =>
  withTempDir((dir) =>
    Effect.gen(function* () {
      const dbPath = NodePath.join(dir, "fide-state.sqlite");
      yield* Effect.gen(function* () {
        const { sql } = yield* FideDatabase.FideDatabase;
        assert.deepStrictEqual(yield* tableNames, FIDE_TABLES);
        assert.deepStrictEqual(yield* ledger(sql), fideMigrationManifest);
        assert.strictEqual(fideMigrationHead, 5);
        const columns = yield* sql<{ name: string }>`PRAGMA table_info(t3_import_threads)`;
        assert.include(
          columns.map((column) => column.name),
          "source_revision",
        );
      }).pipe(Effect.provide(open(dbPath)));
    }),
  ),
);

it.effect("keeps the data and ledger on a rerun that has nothing to do", () =>
  withTempDir((dir) =>
    Effect.gen(function* () {
      const dbPath = NodePath.join(dir, "fide-state.sqlite");
      yield* Effect.gen(function* () {
        const { sql } = yield* FideDatabase.FideDatabase;
        yield* sql`INSERT INTO event_cursors (consumer, last_sequence, updated_at) VALUES ('hooks', 7, 'now')`;
      }).pipe(Effect.provide(open(dbPath)));
      yield* Effect.gen(function* () {
        const { sql } = yield* FideDatabase.FideDatabase;
        assert.deepStrictEqual(
          yield* runFideMigrations.pipe(Effect.provideService(SqlClient.SqlClient, sql)),
          [],
        );
        assert.deepStrictEqual(yield* ledger(sql), fideMigrationManifest);
        const rows = yield* sql<{
          readonly last_sequence: number;
        }>`SELECT last_sequence FROM event_cursors`;
        assert.deepStrictEqual(
          rows.map((row) => row.last_sequence),
          [7],
        );
      }).pipe(Effect.provide(open(dbPath)));
    }),
  ),
);

it.effect("leaves no schema or ledger change when a migration fails", () =>
  withTempDir((dir) =>
    Effect.gen(function* () {
      const dbPath = NodePath.join(dir, "fide-state.sqlite");
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const failing = makeRunFideMigrations([
          [1, "Creates", sql`CREATE TABLE half_done (id INTEGER)`],
          [2, "Fails", sql`SELECT * FROM missing_table`],
        ]);
        assert.isTrue(Exit.isFailure(yield* Effect.exit(failing)));
        const tables = yield* sql<{ readonly name: string }>`
          SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'half_done'
        `;
        assert.strictEqual(tables.length, 0);
        assert.deepStrictEqual(yield* ledger(sql), []);
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));
    }),
  ),
);

it.effect("rejects a newer recorded id and runs nothing", () =>
  withTempDir((dir) =>
    Effect.gen(function* () {
      const dbPath = NodePath.join(dir, "fide-state.sqlite");
      yield* Effect.gen(function* () {
        const { sql } = yield* FideDatabase.FideDatabase;
        yield* sql`INSERT INTO fide_migrations (migration_id, name) VALUES (99, 'FromTheFuture')`;
      }).pipe(Effect.provide(open(dbPath)));

      const exit = yield* Effect.exit(tableNames.pipe(Effect.provide(open(dbPath))));
      assert.isTrue(Exit.isFailure(exit));
      assert.include(String(exit), "99_FromTheFuture");
    }),
  ),
);

it.effect.each([2, 3, 4])(
  "repairs an early import migration followed by plugin upgrades through %i",
  (head) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runFideMigrations;
      yield* sql`DELETE FROM fide_migrations WHERE migration_id > ${head}`;
      yield* sql`UPDATE fide_migrations SET name='T3ImportSessions' WHERE migration_id=2`;
      yield* sql`ALTER TABLE plugins DROP COLUMN view_grants_json`;
      yield* sql`ALTER TABLE plugins DROP COLUMN connection_revision`;
      if (head < 3) yield* sql`ALTER TABLE plugins DROP COLUMN server_settings_json`;
      if (head < 4) {
        yield* sql`DROP TABLE fide_plugin_connection_bindings`;
        yield* sql`DROP TABLE fide_mcp_connections`;
      }
      yield* sql`DROP TABLE t3_import_origins`;
      yield* sql`DROP TABLE t3_import_destinations`;
      yield* sql`DROP TABLE t3_import_threads`;
      yield* runFideMigrations;
      yield* runFideMigrations;
      yield* sql`SELECT source_revision FROM t3_import_threads`;
      yield* sql`SELECT view_grants_json,connection_revision,server_settings_json FROM plugins`;
      assert.strictEqual((yield* ledger(sql))[1]?.[1], "T3ImportSessions");
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect(
  "repairs legacy imports and skipped plugin columns without replacing existing mappings",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runFideMigrations;
      yield* sql`DELETE FROM fide_migrations WHERE migration_id=5`;
      yield* sql`UPDATE fide_migrations SET name='T3ImportSessions' WHERE migration_id=2`;
      yield* sql`UPDATE fide_migrations SET name='T3ImportThreads' WHERE migration_id=3`;
      yield* sql`ALTER TABLE plugins DROP COLUMN view_grants_json`;
      yield* sql`ALTER TABLE plugins DROP COLUMN connection_revision`;
      yield* sql`ALTER TABLE plugins DROP COLUMN server_settings_json`;
      yield* sql`DROP TABLE t3_import_origins`;
      yield* sql`DROP TABLE t3_import_destinations`;
      yield* sql`ALTER TABLE t3_import_threads DROP COLUMN source_revision`;
      yield* sql`INSERT INTO t3_import_threads VALUES ('original','copy')`;
      yield* runFideMigrations;
      yield* runFideMigrations;
      yield* sql`SELECT view_grants_json,connection_revision,server_settings_json FROM plugins`;
      yield* sql`SELECT * FROM t3_import_origins,t3_import_destinations`;
      const [row] =
        yield* sql`SELECT thread_id,source_revision FROM t3_import_threads WHERE source_thread_id='original'`;
      assert.strictEqual(row?.thread_id, "copy");
      assert.isNull(row?.source_revision);
      assert.strictEqual((yield* ledger(sql))[1]?.[1], "T3ImportSessions");
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect("names fide-state.sqlite when the file is damaged", () =>
  withTempDir((dir) =>
    Effect.gen(function* () {
      const dbPath = NodePath.join(dir, "fide-state.sqlite");
      NodeFS.mkdirSync(NodePath.dirname(dbPath), { recursive: true });
      NodeFS.writeFileSync(dbPath, "this is not a sqlite database ".repeat(40));
      const exit = yield* Effect.exit(Effect.void.pipe(Effect.provide(open(dbPath))));
      assert.isTrue(Exit.isFailure(exit));
      const message = String(exit);
      assert.include(message, "FideDatabaseError");
      assert.include(message, "fide-state.sqlite");
      assert.include(message, "move that file");
    }),
  ),
);

it.effect("creates the folder owner-only and the database files owner-only", () =>
  withTempDir((dir) =>
    Effect.gen(function* () {
      const folder = NodePath.join(dir, "userdata");
      const dbPath = NodePath.join(folder, "fide-state.sqlite");
      yield* Effect.gen(function* () {
        const { sql } = yield* FideDatabase.FideDatabase;
        yield* sql`INSERT INTO event_cursors (consumer, last_sequence, updated_at) VALUES ('hooks', 1, 'now')`;
        assert.strictEqual(mode(folder), 0o700);
        assert.strictEqual(mode(dbPath), 0o600);
        assert.strictEqual(mode(`${dbPath}-wal`), 0o600);
      }).pipe(Effect.provide(open(dbPath)));
    }),
  ),
);

it.effect("keeps Fide and statev2 tables out of each other's database", () =>
  withTempDir((dir) =>
    Effect.gen(function* () {
      const { dbPath } = yield* ServerConfig.ServerConfig;
      assert.isTrue(
        NodeFS.existsSync(NodePath.join(NodePath.dirname(dbPath), "fide-state.sqlite")),
      );
      yield* initializeV2Database(dbPath);
      const t3Tables = yield* SqlClient.SqlClient.pipe(
        Effect.flatMap(
          (sql) => sql<{ readonly name: string }>`
              SELECT name FROM sqlite_master WHERE type = 'table'
            `,
        ),
        Effect.provide(SqlitePersistence.layerFromPath(dbPath)),
        Effect.map((rows) => rows.map((row) => row.name)),
      );
      const fideTables = yield* tableNames;
      for (const name of FIDE_TABLES) assert.notInclude(t3Tables, name);
      assert.notInclude(t3Tables, "fide_migrations");
      assert.notInclude(fideTables, "orchestration_events");
      assert.notInclude(fideTables, "effect_sql_migrations");
    }).pipe(
      Effect.provide(
        FideDatabase.layer.pipe(
          Layer.provideMerge(ServerConfig.layerTest(dir, { prefix: "fide-database-config-" })),
        ),
      ),
    ),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("builds one client for every consumer that provides the same layer", () =>
  Effect.gen(function* () {
    const layerConfig = ServerConfig.layerTest(process.cwd(), { prefix: "fide-database-share-" });
    const seen: Array<SqlClient.SqlClient> = [];
    const makeConsumer = () =>
      Layer.effectDiscard(
        Effect.gen(function* () {
          seen.push((yield* FideDatabase.FideDatabase).sql);
        }),
      );
    yield* Layer.build(
      Layer.mergeAll(
        makeConsumer().pipe(Layer.provide(FideDatabase.layer)),
        makeConsumer().pipe(Layer.provide(FideDatabase.layer)),
      ),
    ).pipe(Effect.provide(layerConfig));
    assert.strictEqual(seen.length, 2);
    assert.strictEqual(seen[0], seen[1]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("migrates an in-memory database", () =>
  Effect.gen(function* () {
    const { sql } = yield* FideDatabase.FideDatabase;
    assert.deepStrictEqual(yield* ledger(sql), fideMigrationManifest);
  }).pipe(Effect.provide(FideDatabase.layerMemory)),
);

it.effect("preserves existing project enablement without silently granting view permissions", () =>
  withTempDir((dir) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* makeRunFideMigrations([[1, "FideInitial", initial]]);
      yield* sql`INSERT INTO plugins (name, root, inputs_json, enabled_project_ids_json, installed_at)
        VALUES ('dice', '/dice', '{}', '["project-a"]', 'previous')`;
      yield* runFideMigrations;
      const [dice] = yield* sql<{
        readonly view_grants_json: string;
        readonly enabled_project_ids_json: string;
      }>`SELECT view_grants_json, enabled_project_ids_json FROM plugins WHERE name='dice'`;
      assert.strictEqual(dice?.enabled_project_ids_json, '["project-a"]');
      assert.strictEqual(dice?.view_grants_json, "{}");
    }).pipe(
      Effect.provide(NodeSqliteClient.layer({ filename: NodePath.join(dir, "upgrade.sqlite") })),
    ),
  ),
);
