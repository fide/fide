import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE fide_mcp_connections (
      id TEXT PRIMARY KEY,
      owner_kind TEXT NOT NULL,
      owner_plugin TEXT NOT NULL DEFAULT '',
      server_name TEXT NOT NULL,
      config_fingerprint TEXT NOT NULL,
      account_label TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(owner_kind, owner_plugin, server_name)
    )
  `;
  yield* sql`
    CREATE TABLE fide_plugin_connection_bindings (
      project_id TEXT NOT NULL,
      plugin_name TEXT NOT NULL,
      dependency_id TEXT NOT NULL,
      connection_id TEXT NOT NULL,
      approved_tools_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (project_id, plugin_name, dependency_id)
    )
  `;
});
