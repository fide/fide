// oxlint-disable effecttsgo/node-builtin-import -- read synchronously by the preflight subprocess.
import * as NodeFS from "node:fs";
import * as NodeSqlite from "node:sqlite";

import { fideDatabasePathFor } from "./fideDatabasePath.ts";
import { migrationProblem, layoutQuery, layoutProblem } from "./FideMigrations.ts";

/** Read-only migration check; null when it exists but cannot be read. */
function checkFideMigrations(fidePath: string): string | undefined | null {
  try {
    NodeFS.lstatSync(fidePath);
  } catch (cause) {
    return (cause as NodeJS.ErrnoException).code === "ENOENT" ? undefined : null;
  }
  let db: NodeSqlite.DatabaseSync;
  try {
    db = new NodeSqlite.DatabaseSync(fidePath, { readOnly: true });
  } catch {
    return null;
  }
  try {
    const hasTable = db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'fide_migrations'")
      .get();
    const rows =
      hasTable === undefined
        ? []
        : db
            .prepare("SELECT migration_id, name FROM fide_migrations ORDER BY migration_id")
            .all()
            .map((row) => ({ id: Number(row.migration_id), name: String(row.name) }));
    return (
      migrationProblem(rows) ??
      layoutProblem(
        rows,
        db
          .prepare(layoutQuery)
          .all()
          .map((c) => ({ tbl: String(c.tbl), col: String(c.col), pk: Number(c.pk) })),
      )
    );
  } catch {
    return null;
  } finally {
    try {
      db.close();
    } catch {
      // A read-only handle has nothing to flush; the result above already stands.
    }
  }
}

/** Why this build must not run on the Fide database beside `databasePath`, or undefined when it can. */
export function fidePreflightBlockReason(
  databasePath: string,
  version: string,
): string | undefined {
  const fidePath = fideDatabasePathFor(databasePath);
  const problem = checkFideMigrations(fidePath);
  if (problem === null) {
    return `Could not read Fide's database at ${fidePath} to confirm ${version} supports it.`;
  }

  return problem ? "Cannot update " + fidePath + " to " + version + ". " + problem : undefined;
}
