import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";
import * as Migrator from "effect/sql/Migrator";

import Migration0001 from "./Migrations/001_FideInitial.ts";
import Migration0002 from "./Migrations/002_PluginViewGrants.ts";

import Migration0003 from "./Migrations/003_PluginServerSettings.ts";
import Migration0004 from "./Migrations/004_PluginConnections.ts";

import repair from "./Migrations/005_RepairImports.ts";

const FIDE_MIGRATIONS_TABLE = "fide_migrations";

const migrationEntries = [
  [1, "FideInitial", Migration0001],
  [2, "PluginViewGrants", Migration0002],
  [3, "PluginServerSettings", Migration0003],
  [4, "PluginConnections", Migration0004],
  [5, "RepairImports", repair],
] as const;

type MigrationEntry = readonly [
  id: number,
  name: string,
  migration: Effect.Effect<unknown, SqlError.SqlError, SqlClient.SqlClient>,
];

export const fideMigrationManifest = migrationEntries.map(([id, name]) => [id, name] as const);

export const fideMigrationHead = Math.max(...migrationEntries.map(([id]) => id));

export const makeRunFideMigrations = (entries: ReadonlyArray<MigrationEntry>) => {
  const run = Migrator.make({});
  const loader = Migrator.fromRecord(
    Object.fromEntries(entries.map(([id, name, migration]) => [`${id}_${name}`, migration])),
  );
  return Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const [ledger] =
      yield* sql`SELECT 1 FROM sqlite_master WHERE type='table' AND name='fide_migrations'`;
    const rows = ledger
      ? yield* sql<{
          id: number;
          name: string;
        }>`SELECT migration_id AS id,name FROM fide_migrations ORDER BY migration_id`
      : [];
    const problem =
      migrationProblem(rows, entries) ??
      layoutProblem(rows, yield* sql.unsafe<LayoutColumn>(layoutQuery));
    if (problem) return yield* Effect.die(new Error(problem));
    return yield* run({ loader, table: FIDE_MIGRATIONS_TABLE });
  }).pipe(Effect.withSpan("FideMigrations.run"));
};

// Two early builds assigned plugin migration IDs to imports. Migration 5 repairs the
// skipped changes, but the original ledger remains the record of what actually ran.
export function migrationProblem(
  rows: ReadonlyArray<{ id: number; name: string }>,
  manifest: ReadonlyArray<readonly [number, string, ...unknown[]]> = fideMigrationManifest,
) {
  for (const [index, { id, name }] of rows.entries()) {
    const legacy =
      (id === 2 && name === "T3ImportSessions") ||
      (id === 3 && name === "T3ImportThreads" && rows[1]?.name === "T3ImportSessions");
    if (id !== index + 1 || (!legacy && manifest[index]?.[1] !== name))
      return (
        "Incompatible Fide migration history at " +
        id +
        "_" +
        name +
        ". Use the matching Fide build."
      );
  }
  return undefined;
}

export const runFideMigrations = makeRunFideMigrations(migrationEntries);

// Both the update subprocess (node:sqlite) and direct startup (Effect SQL) read
// the same schema before letting Migrator skip any previously recorded ID.
export const layoutQuery = `SELECT m.name AS tbl, c.name AS col, c.pk AS pk
 FROM sqlite_master m JOIN pragma_table_info(m.name) c
 WHERE m.type='table' AND m.name IN ('plugins','t3_import_sessions','t3_import_threads',
 't3_import_origins','t3_import_destinations','fide_mcp_connections','fide_plugin_connection_bindings')`;
export type LayoutColumn = { tbl: string; col: string; pk: number };

export function layoutProblem(
  rows: ReadonlyArray<{ id: number; name: string }>,
  columns: ReadonlyArray<LayoutColumn>,
) {
  const repaired = rows.length >= 5;
  const has = (table: string, col: string) => columns.some((c) => c.tbl === table && c.col === col);
  const exists = (table: string) => columns.some((c) => c.tbl === table);
  const views = repaired || rows[1]?.name === "PluginViewGrants";
  if (
    exists("plugins") !== Boolean(rows.length) ||
    has("plugins", "view_grants_json") !== views ||
    has("plugins", "connection_revision") !== views ||
    has("plugins", "server_settings_json") !==
      (repaired || rows[2]?.name === "PluginServerSettings")
  )
    return "Unexpected plugin schema for the recorded Fide migrations.";
  const keys: Record<string, string> = {
    t3_import_sessions: "driver,instance_id,native_id,thread_id",
    t3_import_threads: "source_thread_id",
    t3_import_origins: "thread_id",
    t3_import_destinations: "source_project_id,source_root",
    fide_mcp_connections: "id",
    fide_plugin_connection_bindings: "project_id,plugin_name,dependency_id",
  };
  for (const [table, key] of Object.entries(keys)) {
    const required = table.startsWith("fide_")
      ? rows.length >= 4
      : repaired ||
        (table === "t3_import_sessions" && rows[1]?.name === "T3ImportSessions") ||
        (table === "t3_import_threads" && rows[2]?.name === "T3ImportThreads");
    if (!exists(table) && !required) continue;
    const actual = columns
      .filter((c) => c.tbl === table && c.pk > 0)
      .sort((a, b) => a.pk - b.pk)
      .map((c) => c.col)
      .join(",");
    if (actual !== key) return "Unexpected primary key or missing table: " + table;
  }
  const revisions = has("t3_import_threads", "source_revision");
  if (
    (exists("t3_import_threads") &&
      (!has("t3_import_threads", "thread_id") || !exists("t3_import_sessions"))) ||
    revisions !== exists("t3_import_origins") ||
    revisions !== exists("t3_import_destinations") ||
    (revisions &&
      (!has("t3_import_origins", "source_thread_id") ||
        !has("t3_import_origins", "imported_at") ||
        !has("t3_import_destinations", "project_id")))
  )
    return "Unexpected T3 import schema for the recorded Fide migrations.";
  return undefined;
}
