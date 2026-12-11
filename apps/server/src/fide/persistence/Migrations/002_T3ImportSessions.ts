import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE t3_import_sessions (
      driver TEXT NOT NULL,
      instance_id TEXT NOT NULL,
      native_id TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      PRIMARY KEY (driver, instance_id, native_id, thread_id)
    )
  `;
});
