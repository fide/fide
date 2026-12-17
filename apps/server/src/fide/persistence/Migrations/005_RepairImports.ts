import viewGrants from "./002_PluginViewGrants.ts";
import serverSettings from "./003_PluginServerSettings.ts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const plugins = yield* sql<{ name: string }>`PRAGMA table_info(plugins)`;
  if (!plugins.some((c) => c.name === "view_grants_json")) yield* viewGrants;
  if (!plugins.some((c) => c.name === "server_settings_json")) yield* serverSettings;
  yield* sql`
    CREATE TABLE IF NOT EXISTS t3_import_sessions (
      driver TEXT NOT NULL,
      instance_id TEXT NOT NULL,
      native_id TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      PRIMARY KEY (driver, instance_id, native_id, thread_id)
    )
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS t3_import_threads (
      source_thread_id TEXT PRIMARY KEY NOT NULL,
      thread_id TEXT UNIQUE NOT NULL,
      source_revision TEXT
    )
  `;

  const columns = yield* sql<{ name: string }>`PRAGMA table_info(t3_import_threads)`;
  if (!columns.some((c) => c.name === "source_revision"))
    yield* sql`ALTER TABLE t3_import_threads ADD COLUMN source_revision TEXT`;
  yield* sql`
    CREATE TABLE IF NOT EXISTS t3_import_origins (
      thread_id TEXT PRIMARY KEY NOT NULL,
      source_thread_id TEXT NOT NULL,
      imported_at TEXT
    )
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS t3_import_destinations (
      source_project_id TEXT NOT NULL,
      source_root TEXT NOT NULL,
      project_id TEXT NOT NULL,
      PRIMARY KEY (source_project_id, source_root)
    )
  `;
});
