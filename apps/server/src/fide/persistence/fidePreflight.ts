// @effect-diagnostics nodeBuiltinImport:off - read synchronously by the preflight subprocess.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import { fideMigrationManifest } from "./FideMigrations.ts";

/** The Fide database beside the logical (unresolved) `statev2.sqlite` path the launcher is given. */
export const fideDatabasePathFor = (databasePath: string) =>
  NodePath.join(NodePath.dirname(databasePath), "fide", "state.sqlite");

/** Migrations the Fide database records, read-only; null when it exists but cannot be read. */
function recordedFideMigrations(
  fidePath: string,
): ReadonlyArray<{ readonly id: number; readonly name: string }> | null {
  try {
    NodeFS.lstatSync(fidePath);
  } catch (cause) {
    return (cause as NodeJS.ErrnoException).code === "ENOENT" ? [] : null;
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
    if (hasTable === undefined) return [];
    return db
      .prepare("SELECT migration_id, name FROM fide_migrations ORDER BY migration_id")
      .all()
      .map((row) => ({ id: Number(row.migration_id), name: String(row.name) }));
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
  const recorded = recordedFideMigrations(fidePath);
  if (recorded === null) {
    return `Could not read Fide's database at ${fidePath} to confirm ${version} supports it.`;
  }
  const known = new Map<number, string>(fideMigrationManifest);
  const unknown = recorded
    .filter(({ id }) => !known.has(id))
    .map(({ id, name }) => `${id}_${name}`);
  if (unknown.length > 0) {
    return `Fide's database at ${fidePath} has migrations that ${version} does not know: ${unknown.join(", ")}. A newer build wrote them, and running ${version} on this database is not safe. Stay on the newer release, or wait for a release that includes these migrations.`;
  }
  const renamed = recorded
    .filter(({ id, name }) => known.get(id) !== name)
    .map(({ id, name }) => `${id}_${name} (this build: ${id}_${known.get(id)})`);
  if (renamed.length > 0) {
    return `Fide's database at ${fidePath} has incompatible migration history: ${renamed.join(", ")}. Start the build that wrote it.`;
  }
  return undefined;
}
