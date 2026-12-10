import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlError from "effect/sql/SqlError";

import * as ServerConfig from "../../config.ts";
import { makeLayerSetup } from "../../persistence/Sqlite.ts";
import { runFideMigrations } from "./FideMigrations.ts";

export class FideDatabaseError extends Schema.TaggedError<FideDatabaseError>()(
  "FideDatabaseError",
  { problem: Schema.String },
) {
  override get message(): string {
    return this.problem;
  }
}

/** Fide's own tag so upstream's `SqlClient.SqlClient` stays bound to `statev2.sqlite`. */
export class FideDatabase extends Context.Service<
  FideDatabase,
  { readonly sql: SqlClient.SqlClient }
>()("t3/fide/persistence/FideDatabase") {}

// SQLITE_CORRUPT and SQLITE_NOTADB; node:sqlite reports extended codes whose low byte is the primary code.
const DAMAGED_SQLITE_CODES = new Set([11, 26]);

const isDamagedDatabase = (error: SqlError.SqlError): boolean => {
  const seen = new Set<unknown>();
  let cause: unknown = error.cause;
  while (Predicate.isObject(cause) && !seen.has(cause)) {
    seen.add(cause);
    if (typeof cause.errcode === "number" && DAMAGED_SQLITE_CODES.has(cause.errcode & 0xff)) {
      return true;
    }
    cause = cause.cause;
  }
  return false;
};

const damagedDatabaseError = (dbPath: string) =>
  new FideDatabaseError({
    problem: `Fide's database at ${dbPath} (fide/state.sqlite) is damaged or is not a SQLite database, so Fide cannot start. To recover, stop Fide, then move that file and any -wal and -shm files next to it out of the folder, or replace them with a backup. Fide creates a new, empty database on the next start, which loses every key, plugin and record stored in it.`,
  });

const fromSqlClient = Layer.effect(
  FideDatabase,
  Effect.map(SqlClient.SqlClient, (sql) => ({ sql })),
);

export const layerFromPath = Effect.fn("FideDatabase.layerFromPath")(function* (dbPath: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = path.dirname(dbPath);
  yield* fs.makeDirectory(dir, { recursive: true, mode: 0o700 });
  // SQLite gives -wal and -shm the main file's mode, so create it owner-only before opening.
  yield* fs.writeFile(dbPath, new Uint8Array(), { flag: "a", mode: 0o600 });
  // As upstream's config.ts does for <stateDir>: a mount that rejects chmod warns instead of blocking startup.
  yield* Effect.all([fs.chmod(dir, 0o700), fs.chmod(dbPath, 0o600)]).pipe(
    Effect.catch((cause) =>
      Effect.logWarning("Could not restrict Fide database permissions.", { cause }),
    ),
  );

  return fromSqlClient.pipe(
    Layer.provide(
      makeLayerSetup(runFideMigrations).pipe(
        Layer.provideMerge(
          NodeSqliteClient.layer({
            filename: dbPath,
            readerWorker: true,
            // A slow disk then delays writes instead of freezing every client.
            writerWorker: true,
            spanAttributes: {
              "db.name": path.basename(dbPath),
              "service.name": "t3code-server",
            },
          }),
        ),
      ),
    ),
    Layer.catchTag("SqlError", (error) =>
      Layer.effect(
        FideDatabase,
        Effect.fail(isDamagedDatabase(error) ? damagedDatabaseError(dbPath) : error),
      ),
    ),
  );
}, Layer.unwrap);

export const layerMemory = fromSqlClient.pipe(
  Layer.provide(
    makeLayerSetup(runFideMigrations).pipe(
      Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
    ),
  ),
);

/** One constant: provide this same object everywhere so Effect builds a single client. */
export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    return layerFromPath(path.join(stateDir, "fide", "state.sqlite"));
  }),
);
