// oxlint-disable-next-line effecttsgo/node-builtin-import -- observes the children the launcher spawns with Node built-ins.
import type * as NodeChildProcess from "node:child_process";
import * as NodeSqlite from "node:sqlite";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { vi } from "vite-plus/test";

import {
  databaseBackupBlocker,
  Launcher,
  readServiceEnvironment,
  readServiceState,
  writeServiceState,
} from "../serviceLauncher.ts";
import { SERVICE_ENV_FILE, SERVICE_LAUNCHER_PROTOCOL } from "../cloud/serviceProtocol.ts";

const spawnedChildren = vi.hoisted((): Array<NodeChildProcess.ChildProcess> => []);

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the launcher calls node:child_process.spawn directly, so observing spawned children needs a module mock.
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeChildProcess>();
  const spawn = (...args: Parameters<typeof actual.spawn>) => {
    const child = actual.spawn(...args);
    spawnedChildren.push(child);
    return child;
  };
  return { ...actual, spawn: spawn as typeof actual.spawn };
});

const writeSparseFile = (filePath: string, size: number) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    yield* fileSystem.writeFileString(filePath, "");
    yield* fileSystem.truncate(filePath, size);
  });

const writeFakeRuntime = (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  versionDir: string,
  childSource: string,
) =>
  Effect.gen(function* () {
    const entryPath = path.join(versionDir, "t3");
    yield* fs.makeDirectory(versionDir, { recursive: true });
    yield* fs.writeFileString(entryPath, `#!${process.execPath}\n${childSource}`);
    yield* fs.chmod(entryPath, 0o755);
    yield* fs.writeFileString(
      path.join(versionDir, ".install-complete"),
      `${path.basename(versionDir)}\n`,
    );
    return entryPath;
  });

it.layer(NodeServices.layer)("service launcher with Fide's database", (it) => {
  it.effect("keeps FIDE_HOME out of service.env", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "fide-service-env-" });
      const inherited = Object.freeze({ PATH: "inherited-path", FIDE_HOME: root });
      yield* fs.writeFileString(
        path.join(root, SERVICE_ENV_FILE),
        ["FIDE_HOME=/bad", "fide_home=/bad"].join("\n"),
      );
      assert.deepEqual(
        yield* Effect.promise(() => readServiceEnvironment(root, inherited)),
        inherited,
      );
    }),
  );

  it.effect.each(["wal", "delete", "wal-crash"] as const)(
    "backs up a %s database and restores its final state",
    (scenario) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const journalMode = scenario === "delete" ? "delete" : "wal";
        const crash = scenario === "wal-crash";
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-service-launcher-online-" });
        const statePath = path.join(root, "runtime", "service-state.json");
        const databasePath = path.join(root, "userdata", "state.sqlite");
        const fidePath = path.join(root, "userdata", "fide-state.sqlite");
        const observationsPath = path.join(root, "observations.json");
        yield* fs.makeDirectory(path.dirname(fidePath), { recursive: true });
        // SQLite keeps -wal beside the symlink's target, so the backup must restore it there.
        yield* fs.symlink("actual.sqlite", databasePath);
        const seed = new NodeSqlite.DatabaseSync(databasePath);
        seed.exec(`
        PRAGMA journal_mode = ${journalMode};
        CREATE TABLE orchestration_events (sequence INTEGER PRIMARY KEY, payload TEXT NOT NULL);
        WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 500)
        INSERT INTO orchestration_events (payload) SELECT 'before the update ' || i FROM n;
      `);
        seed.close();
        const fideTarget = path.join(root, "fide-actual.sqlite");
        yield* fs.symlink(fideTarget, fidePath);
        // Start SQLite at the target so the link is not dangling when the launcher begins.
        const fide = new NodeSqlite.DatabaseSync(fideTarget);
        fide.exec("CREATE TABLE records (name TEXT); INSERT INTO records VALUES ('before');");
        fide.close();

        const encoded = JSON.stringify({
          root,
          databasePath,
          fidePath,
          fideTarget,
          observationsPath,
          journalMode,
          crash,
        });
        const childSource = `
import { readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
const paths = ${encoded};
const context = JSON.parse(process.env.T3_SERVICE_LAUNCHER_CONTEXT);
if (context.update?.status === "pending") {
  writeFileSync(paths.observationsPath + ".trial", JSON.stringify(
    readdirSync(paths.root + "/runtime/db-backup/" + context.update.id).sort(),
  ));
  const trial = new DatabaseSync(context.update.dbPath);
  trial.exec("PRAGMA journal_mode = " + paths.journalMode + "; INSERT INTO orchestration_events (payload) VALUES ('trial');");
  trial.close();
  const fide = new DatabaseSync(paths.fidePath);
  fide.exec("INSERT INTO records VALUES ('trial');");
  fide.close();
  if (paths.journalMode === "delete") {
    unlinkSync(paths.fideTarget);
    writeFileSync(paths.fideTarget + "-wal", "left by the trial");
  }
  process.exit(1);
} else if (context.update === undefined) {
  const db = new DatabaseSync(paths.databasePath);
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec("PRAGMA journal_mode = " + paths.journalMode + ";");
  const insert = db.prepare("INSERT INTO orchestration_events (payload) VALUES (?)");
  const writer = setInterval(() => insert.run("written while serving"), 1);
  const stop = () => {
    clearInterval(writer);
    insert.run("last write before stopping");
    const fide = new DatabaseSync(paths.fidePath);
    fide.exec("INSERT INTO records VALUES ('at stop');");
    fide.close();
    const backupRoot = paths.root + "/runtime/db-backup";
    writeFileSync(paths.observationsPath, JSON.stringify({
      backupsAtStop: readdirSync(backupRoot).map((entry) => readdirSync(backupRoot + "/" + entry)),
      rows: db.prepare("SELECT count(*) AS n FROM orchestration_events").get().n,
    }));
    if (!paths.crash) db.close();
    process.exit(paths.crash ? 1 : 0);
  };
  process.once("SIGTERM", stop);
  if (paths.crash) {
    process.on("message", (message) => {
      if (message.type === "update-accepted") stop();
    });
  }
  process.send({ type: "request-update", targetVersion: "1.1.0", dbPath: paths.databasePath });
} else {
  process.exit(0);
}
`;
        for (const version of ["1.0.0", "1.1.0"]) {
          yield* writeFakeRuntime(
            fs,
            path,
            path.join(root, "runtime", "versions", version),
            childSource,
          );
        }
        yield* Effect.promise(() =>
          writeServiceState(statePath, {
            protocol: SERVICE_LAUNCHER_PROTOCOL,
            activeVersion: "1.0.0",
          }),
        );

        const launcher = new Launcher(
          root,
          yield* Effect.promise(() => readServiceState(statePath)),
          {
            backupSpaceProbe: { canClone: async () => false },
          },
        );
        yield* Effect.promise(() =>
          launcher.run().then(
            () => Promise.reject(new Error("launcher unexpectedly completed")),
            () => Promise.resolve(),
          ),
        );

        const state = yield* Effect.promise(() => readServiceState(statePath));
        assert.equal(state.update?.status, "rolled-back");
        const observed = JSON.parse(yield* fs.readFileString(observationsPath));
        // A WAL database's main file is copied before the server is asked to stop; others fall back offline.
        assert.deepEqual(
          observed.backupsAtStop,
          journalMode === "wal" && !crash ? [["database"]] : [],
        );
        assert.isAbove(observed.rows, crash ? 500 : 501);
        // Only the online copy holds no -shm: the offline fallback copies the one the server left.
        if (!crash) {
          assert.deepEqual(
            JSON.parse(yield* fs.readFileString(`${observationsPath}.trial`)),
            journalMode === "wal" ? ["database", "database-wal", "fide"] : ["database", "fide"],
          );
        }
        const restored = new NodeSqlite.DatabaseSync(databasePath);
        try {
          assert.equal(restored.prepare("PRAGMA integrity_check").get()?.integrity_check, "ok");
          assert.equal(
            restored.prepare("SELECT count(*) AS n FROM orchestration_events").get()?.n,
            observed.rows,
          );
          assert.equal(
            restored
              .prepare(
                "SELECT count(*) AS n FROM orchestration_events WHERE payload = 'last write before stopping'",
              )
              .get()?.n,
            1,
          );
        } finally {
          restored.close();
        }
        assert.equal(yield* fs.readLink(fidePath), fideTarget);
        assert.isFalse(yield* fs.exists(`${fideTarget}-wal`));
        const restoredFide = new NodeSqlite.DatabaseSync(fidePath, { readOnly: true });
        try {
          assert.deepEqual(restoredFide.prepare("SELECT name FROM records ORDER BY name").all(), [
            { name: "at stop" },
            { name: "before" },
          ]);
        } finally {
          restoredFide.close();
        }
      }),
  );

  it.effect("does not publish a backup or start a trial when the Fide copy fails", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "fide-backup-failure-" });
      const statePath = path.join(root, "runtime", "service-state.json");
      const dbPath = path.join(root, "userdata", "state.sqlite");
      // The main file can be copied, but Fide's path is a directory instead of a file.
      yield* fs.makeDirectory(path.join(root, "userdata", "fide-state.sqlite"), {
        recursive: true,
      });
      yield* fs.writeFileString(dbPath, "main database");
      for (const version of ["1.0.0", "1.1.0"]) {
        yield* writeFakeRuntime(
          fs,
          path,
          path.join(root, "runtime", "versions", version),
          "process.exit(0);\n",
        );
      }
      const pending = {
        protocol: SERVICE_LAUNCHER_PROTOCOL,
        activeVersion: "1.0.0",
        update: {
          id: "update-1",
          fromVersion: "1.0.0",
          targetVersion: "1.1.0",
          dbPath,
          status: "pending",
        },
      } as const;
      yield* Effect.promise(() => writeServiceState(statePath, pending));
      const childCount = spawnedChildren.length;
      const launcher = new Launcher(root, pending);
      yield* Effect.promise(() =>
        launcher.run().then(
          () => Promise.reject(new Error("launcher unexpectedly completed")),
          () => Promise.resolve(),
        ),
      );

      const state = yield* Effect.promise(() => readServiceState(statePath));
      assert.equal(state.activeVersion, "1.0.0");
      assert.include(state.update, { status: "failed", reason: "db-backup-failed" });
      assert.equal(spawnedChildren.length, childCount + 1);
      assert.equal(yield* fs.readFileString(dbPath), "main database");
      assert.deepEqual(yield* fs.readDirectory(path.join(root, "runtime", "db-backup")), []);
    }),
  );

  it.effect("counts Fide's database in the backup space check", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "fide-service-launcher-blocker-" });
      const databasePath = path.join(root, "state.sqlite");
      yield* writeSparseFile(databasePath, 10 * 1024 ** 3);
      const check = (free: number, cloneable: boolean) =>
        Effect.promise(() =>
          databaseBackupBlocker(root, databasePath, {
            readFreeBytes: () => Promise.resolve(free),
            canClone: () => Promise.resolve(cloneable),
          }),
        );

      yield* writeSparseFile(path.join(root, "fide-state.sqlite"), 2 * 1024 ** 3);
      assert.include((yield* check(2 * 1024 ** 3, true)) ?? "", "3.0 GB needed, 2.0 GB free");
      assert.isUndefined(yield* check(3 * 1024 ** 3, true));
      assert.include((yield* check(11 * 1024 ** 3, false)) ?? "", "12.9 GB needed, 11.0 GB free");
    }),
  );
});
