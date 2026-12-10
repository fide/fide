import * as NodeSqlite from "node:sqlite";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import {
  backupFideDatabase,
  fideDatabaseBytes,
  restoreFideDatabase,
} from "./fideLauncherBackup.ts";

const setup = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "fide-launcher-backup-" });
  const dbPath = path.join(root, "userdata", "state.sqlite");
  const fidePath = path.join(root, "userdata", "fide", "state.sqlite");
  const stagingDir = path.join(root, "backup.staging");
  const backupDir = path.join(root, "backup");
  yield* fs.makeDirectory(path.dirname(fidePath), { recursive: true });
  yield* fs.makeDirectory(stagingDir, { recursive: true });
  const publish = () => fs.rename(stagingDir, backupDir);
  const rows = () => {
    const db = new NodeSqlite.DatabaseSync(fidePath, { readOnly: true });
    try {
      return db
        .prepare("SELECT name FROM api_keys ORDER BY name")
        .all()
        .map((row) => row.name);
    } finally {
      db.close();
    }
  };
  return { fs, path, dbPath, fidePath, stagingDir, backupDir, publish, rows };
});

const restoreDirectPath = (path: string) => Promise.resolve(path);

it.layer(NodeServices.layer)("Fide database in update backups", (it) => {
  it.effect("restores a quiet database with no -wal, dropping the trial's writes", () =>
    Effect.gen(function* () {
      const { fs, dbPath, fidePath, stagingDir, backupDir, publish, rows } = yield* setup;
      const db = new NodeSqlite.DatabaseSync(fidePath);
      db.exec(
        "PRAGMA journal_mode = wal; CREATE TABLE api_keys (name TEXT); INSERT INTO api_keys VALUES ('before');",
      );
      db.close();
      assert.isFalse(yield* fs.exists(`${fidePath}-wal`));
      assert.isAbove(yield* Effect.promise(() => fideDatabaseBytes(dbPath)), 0);

      yield* Effect.promise(() => backupFideDatabase(dbPath, stagingDir));
      yield* publish();

      const trial = new NodeSqlite.DatabaseSync(fidePath);
      trial.exec("INSERT INTO api_keys VALUES ('trial');");
      trial.close();
      // A crashed trial leaves its -wal and -shm behind; the backup has neither.
      yield* fs.writeFileString(`${fidePath}-wal`, "trial wal");
      yield* fs.writeFileString(`${fidePath}-shm`, "trial shm");
      yield* Effect.promise(() => restoreFideDatabase(dbPath, backupDir, restoreDirectPath));
      // An interrupted restore reruns from the start.
      yield* Effect.promise(() => restoreFideDatabase(dbPath, backupDir, restoreDirectPath));

      assert.isFalse(yield* fs.exists(`${fidePath}-wal`));
      assert.isFalse(yield* fs.exists(`${fidePath}-shm`));
      assert.deepStrictEqual(rows(), ["before"]);
    }),
  );

  it.effect("removes a database the trial created when none existed before", () =>
    Effect.gen(function* () {
      const { fs, path, dbPath, fidePath, stagingDir, backupDir, publish } = yield* setup;
      yield* fs.remove(path.dirname(fidePath), { recursive: true });
      assert.strictEqual(yield* Effect.promise(() => fideDatabaseBytes(dbPath)), 0);

      yield* Effect.promise(() => backupFideDatabase(dbPath, stagingDir));
      yield* publish();
      yield* fs.makeDirectory(path.dirname(fidePath), { recursive: true });
      const trial = new NodeSqlite.DatabaseSync(fidePath);
      trial.exec("PRAGMA journal_mode = wal; CREATE TABLE api_keys (name TEXT);");
      trial.close();

      yield* Effect.promise(() => restoreFideDatabase(dbPath, backupDir, restoreDirectPath));
      assert.isFalse(yield* fs.exists(fidePath));
      assert.isFalse(yield* fs.exists(`${fidePath}-wal`));
    }),
  );

  it.effect("refuses to restore from a backup that has no Fide record", () =>
    Effect.gen(function* () {
      const { fs, dbPath, fidePath, backupDir } = yield* setup;
      yield* fs.writeFileString(fidePath, "live");
      yield* fs.makeDirectory(backupDir, { recursive: true });
      const error = yield* Effect.promise(() =>
        restoreFideDatabase(dbPath, backupDir, restoreDirectPath).then(
          () => undefined,
          (cause: unknown) => cause,
        ),
      );
      assert.instanceOf(error, Error);
      assert.include((error as Error).message, "fide/state.sqlite");
      assert.strictEqual(yield* fs.readFileString(fidePath), "live");
    }),
  );
});
