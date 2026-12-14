import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";
import * as Migrator from "effect/sql/Migrator";

import Migration0001 from "./Migrations/001_FideInitial.ts";
import Migration0002 from "./Migrations/002_PluginViewGrants.ts";

import Migration0003 from "./Migrations/003_PluginServerSettings.ts";
import Migration0004 from "./Migrations/004_PluginConnections.ts";

const FIDE_MIGRATIONS_TABLE = "fide_migrations";

const migrationEntries = [
  [1, "FideInitial", Migration0001],
  [2, "PluginViewGrants", Migration0002],
  [3, "PluginServerSettings", Migration0003],
  [4, "PluginConnections", Migration0004],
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
    const executed = yield* run({ loader, table: FIDE_MIGRATIONS_TABLE });
    const sql = yield* SqlClient.SqlClient;
    const recorded = yield* sql<{
      readonly migration_id: number;
      readonly name: string;
    }>`SELECT migration_id, name FROM fide_migrations`;
    const manifestNames = new Map(entries.map(([id, name]) => [id, name]));
    const divergent = recorded.flatMap((row) => {
      const expected = manifestNames.get(row.migration_id);
      if (expected === undefined)
        return [`${row.migration_id}:${row.name} (unknown to this build)`];
      return expected === row.name
        ? []
        : [`${row.migration_id}:${row.name} (this build: ${expected})`];
    });
    if (divergent.length > 0) {
      yield* Effect.logWarning(
        "Fide database migration history diverges from this build; recorded migration ids are skipped, not reconciled by name.",
      ).pipe(Effect.annotateLogs({ divergent }));
    }
    return executed;
  }).pipe(Effect.withSpan("FideMigrations.run"));
};

export const runFideMigrations = makeRunFideMigrations(migrationEntries);
