import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE t3_import_threads (
      source_thread_id TEXT PRIMARY KEY NOT NULL,
      thread_id TEXT UNIQUE NOT NULL
    )
  `;
});
