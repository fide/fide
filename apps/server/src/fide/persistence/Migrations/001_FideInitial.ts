import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE api_keys (
      key_id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL UNIQUE,
      salt TEXT NOT NULL,
      hash TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 0,
      scope_json TEXT NOT NULL,
      thread_visibility TEXT NOT NULL,
      access_level TEXT NOT NULL,
      protocols_json TEXT NOT NULL,
      turn_limit_seconds INTEGER NOT NULL,
      allowed_origins_json TEXT NOT NULL,
      model_selection_json TEXT,
      created_at TEXT NOT NULL,
      last_used_at TEXT
    )
  `;

  yield* sql`
    CREATE TABLE a2a_cards (
      project_id TEXT PRIMARY KEY NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 0,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      card_auth_required INTEGER NOT NULL DEFAULT 0
    )
  `;

  yield* sql`
    CREATE TABLE oauth_grants (
      session_id TEXT PRIMARY KEY NOT NULL,
      audience_json TEXT NOT NULL,
      project_ids_json TEXT
    )
  `;

  yield* sql`
    CREATE TABLE external_threads (
      thread_id TEXT PRIMARY KEY NOT NULL,
      externally_scoped INTEGER NOT NULL DEFAULT 0,
      credential_id TEXT,
      project_ids_json TEXT,
      detached_work_refused INTEGER NOT NULL DEFAULT 0
    )
  `;

  yield* sql`
    CREATE TABLE plugins (
      name TEXT PRIMARY KEY NOT NULL,
      root TEXT NOT NULL,
      source_json TEXT,
      digest TEXT,
      version TEXT,
      approved_hooks_fingerprint TEXT,
      inputs_json TEXT NOT NULL,
      enabled_project_ids_json TEXT NOT NULL,
      disabled_tools_json TEXT,
      tool_overrides_json TEXT,
      installed_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE TABLE builtin_tool_policies (
      scope_key TEXT PRIMARY KEY NOT NULL,
      policy_json TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE TABLE plugin_hook_claims (
      claim_key TEXT PRIMARY KEY NOT NULL,
      claimed_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE INDEX plugin_hook_claims_claimed_at_idx ON plugin_hook_claims(claimed_at)
  `;

  yield* sql`
    CREATE TABLE plugin_hook_pull_request_states (
      pull_request_key TEXT PRIMARY KEY NOT NULL,
      state TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE INDEX plugin_hook_pull_request_states_updated_at_idx
    ON plugin_hook_pull_request_states(updated_at)
  `;

  yield* sql`
    CREATE TABLE event_cursors (
      consumer TEXT PRIMARY KEY NOT NULL,
      last_sequence INTEGER NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE TABLE thread_suggestions (
      suggestion_id TEXT PRIMARY KEY NOT NULL,
      thread_id TEXT NOT NULL,
      author_user_id TEXT,
      author_name TEXT NOT NULL,
      text TEXT NOT NULL,
      model_selection_json TEXT,
      created_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE INDEX thread_suggestions_thread_idx ON thread_suggestions(thread_id)
  `;

  yield* sql`
    CREATE TABLE t3_import_sessions (
      driver TEXT NOT NULL,
      instance_id TEXT NOT NULL,
      native_id TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      PRIMARY KEY (driver, instance_id, native_id, thread_id)
    )
  `;

  yield* sql`
    CREATE TABLE t3_import_threads (
      source_thread_id TEXT PRIMARY KEY NOT NULL,
      thread_id TEXT UNIQUE NOT NULL,
      source_revision TEXT
    )
  `;

  yield* sql`
    CREATE TABLE t3_import_origins (
      thread_id TEXT PRIMARY KEY NOT NULL,
      source_thread_id TEXT NOT NULL,
      imported_at TEXT
    )
  `;

  yield* sql`
    CREATE TABLE t3_import_destinations (
      source_project_id TEXT NOT NULL,
      source_root TEXT NOT NULL,
      project_id TEXT NOT NULL,
      PRIMARY KEY (source_project_id, source_root)
    )
  `;
});
