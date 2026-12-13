import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE plugins ADD COLUMN view_grants_json TEXT NOT NULL DEFAULT '{}'`;
  yield* sql`ALTER TABLE plugins ADD COLUMN connection_revision TEXT`;
});
