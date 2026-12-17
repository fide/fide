// oxlint-disable effecttsgo/node-builtin-import -- Inspect SQLite fixture sidecars synchronously.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { FIDE_HOME_MARKER } from "@t3tools/shared/fide/homeGuard";
import {
  guardT3Source,
  hasT3State,
  openT3Reader,
  readT3Catalog,
  summarizeT3Projects,
} from "./T3StateReader.ts";

const fixture = Effect.gen(function* () {
  const files = yield* FileSystem.FileSystem;
  const home = yield* files.makeTempDirectoryScoped();
  const dir = NodePath.join(home, ".t3", "userdata");
  NodeFS.mkdirSync(dir, { recursive: true });
  const path = NodePath.join(dir, "statev2.sqlite");
  const writer = yield* Effect.acquireRelease(
    Effect.sync(() => new NodeSqlite.DatabaseSync(path)),
    (db) =>
      Effect.sync(() => {
        if (db.isOpen) db.close();
      }),
  );
  writer.exec(`
    PRAGMA journal_mode=WAL;
    CREATE TABLE projection_projects(project_id, title, workspace_root, deleted_at, new_column);
    CREATE TABLE orchestration_v2_projection_threads(thread_id, project_id, payload_json, deleted_at);
    CREATE TABLE orchestration_v2_projection_turn_items(thread_id,ordinal,turn_item_id);
    CREATE TABLE orchestration_v2_projection_runs(thread_id, status);
  `);
  const source = () =>
    NodeFS.readdirSync(dir).map((name) => {
      const file = NodePath.join(dir, name);
      return [name, NodeFS.statSync(file, { bigint: true }).mtimeNs, NodeFS.readFileSync(file)];
    });
  const open = Effect.gen(function* () {
    const db = yield* openT3Reader(home);
    if (!db) throw new Error("Missing fixture");
    return db;
  });
  return { home, writer, source, open };
});

it.layer(NodeServices.layer)("T3 Code read transactions", (it) => {
  it.effect("rejects a replaced source while keeping the open handle read-only", () =>
    Effect.gen(function* () {
      const { open, writer } = yield* fixture;
      writer.close();
      const db = yield* open;
      const check = yield* guardT3Source(db);
      yield* check;
      const path = db.location()!;
      NodeFS.renameSync(path, path + ".original");
      NodeFS.writeFileSync(path, "");
      expect((yield* Effect.flip(check)).message).toContain("Rescan");
    }),
  );

  it.effect("reads compatible catalogs regardless of unrelated schema revisions", () =>
    Effect.gen(function* () {
      const { open, writer } = yield* fixture;
      writer.exec(
        "CREATE TABLE effect_sql_migrations(migration_id INTEGER PRIMARY KEY,name TEXT); INSERT INTO effect_sql_migrations VALUES(1,'Old'); INSERT INTO projection_projects VALUES ('p','First','/one',NULL,42)",
      );
      const before = yield* Effect.scoped(open.pipe(Effect.flatMap((db) => readT3Catalog(db))));
      writer.exec(
        "CREATE INDEX unrelated ON projection_projects(new_column); INSERT INTO effect_sql_migrations VALUES(999,'Future')",
      );
      expect(yield* readT3Catalog(yield* open)).toEqual(before);
    }),
  );

  it.effect("does not create a missing home", () =>
    Effect.gen(function* () {
      const files = yield* FileSystem.FileSystem;
      const home = yield* files.makeTempDirectoryScoped();
      expect(yield* openT3Reader(home)).toBeNull();
      expect(NodeFS.readdirSync(home)).toEqual([]);
    }),
  );

  it.effect(
    "pins committed rows alongside a writer and releases the reader after each request",
    () =>
      Effect.gen(function* () {
        const { writer, open } = yield* fixture;
        writer.exec(
          "INSERT INTO projection_projects VALUES ('p','First','/one',NULL,42); BEGIN IMMEDIATE; UPDATE projection_projects SET title='Later'",
        );
        const reader = yield* Effect.scoped(
          Effect.gen(function* () {
            const db = yield* open;
            expect(db.location()).toBe(writer.location());
            writer.exec("COMMIT");
            expect((yield* readT3Catalog(db)).projects[0]?.title).toBe("First");
            expect(() => db.exec("DELETE FROM projection_projects")).toThrow();
            return db;
          }),
        );
        expect(reader.isOpen).toBe(false);
        expect((yield* readT3Catalog(yield* open)).projects[0]?.title).toBe("Later");
      }),
  );

  it.effect("preserves the database when T3 starts during a read", () =>
    Effect.gen(function* () {
      const { writer, open, source } = yield* fixture;
      const path = writer.location()!;
      writer.close();
      const before = source();
      const db = yield* open;
      expect(source().filter(([name]) => name === "statev2.sqlite")).toEqual(before);
      const next = yield* Effect.acquireRelease(
        Effect.sync(() => new NodeSqlite.DatabaseSync(path)),
        (c) => Effect.sync(() => c.close()),
      );
      next.exec("INSERT INTO projection_projects VALUES ('p','First','/one',NULL,42)");
      expect((yield* readT3Catalog(db)).projects).toEqual([]);
      expect((yield* readT3Catalog(yield* open)).projects).toHaveLength(1);
    }),
  );

  it.effect("reads a large sparse database in place without staging a copy", () =>
    Effect.gen(function* () {
      const { writer, open } = yield* fixture;
      const path = writer.location()!;
      writer.close();
      NodeFS.truncateSync(path, 2 * 1024 ** 3);
      const db = yield* open;
      expect(db.location()).toBe(path);
      expect((yield* readT3Catalog(db)).projects).toEqual([]);
    }),
  );

  it.effect("reports a locked database and reports unsupported projections", () =>
    Effect.gen(function* () {
      const { writer, source, open } = yield* fixture;
      writer.exec("PRAGMA journal_mode=DELETE; BEGIN EXCLUSIVE; DROP TABLE projection_projects");
      const before = source();
      expect((yield* Effect.flip(open)).message).toContain("busy");
      expect(source()).toEqual(before);
      writer.exec("COMMIT");
      expect((yield* Effect.flip(readT3Catalog(yield* open))).message).toContain("Unsupported");
    }),
  );

  it.effect(
    "counts only live projects and threads, preserving groups for eligible selections",
    () =>
      Effect.gen(function* () {
        const { writer, open } = yield* fixture;
        writer.exec(`
        INSERT INTO projection_projects VALUES ('p','First','/one',NULL,1),('gone','Gone','/old',1,2);
        INSERT INTO orchestration_v2_projection_threads VALUES
          ('a','p','{"title":"A conversation","group":{"name":"Group","id":"g"}}',NULL),
          ('b','p','{"group":{"name":"Group","id":"g"}}',NULL),
          ('c','p','{}',NULL), ('d','p','{}',NULL), ('e','p','{}',NULL),
          ('sub','p','{"lineage":{"relationshipToParent":"subagent"}}',NULL),
          ('side','p','{"lineage":{"sideChat":true}}',NULL), ('f','p','{}',NULL), ('g','p','{}',1), ('h','gone','{}',NULL);
        INSERT INTO orchestration_v2_projection_runs VALUES
          ('a','completed'), ('c','waiting'), ('c','completed'), ('d','future-state');
      `);
        const { projects, threads } = yield* readT3Catalog(yield* open);
        expect(threads[0]?.title).toBe("A conversation");
        expect(
          summarizeT3Projects(
            projects,
            threads,
            new Map([
              [ThreadId.make("e"), "alreadyImported"],
              [ThreadId.make("f"), "ambiguous"],
            ]),
          ).projects,
        ).toEqual([
          {
            sourceProjectId: "p",
            revision: expect.any(String),
            title: "First",
            workspaceRoot: "/one",
            groups: [{ id: "g", name: "Group" }],
            eligible: 2,
            updated: 0,
            restorable: 0,
            continued: 0,
            deleted: 0,
            unavailable: 0,
            worktrees: 0,
            missingPaths: [],
            active: 2,
            alreadyImported: 1,
            ambiguous: 1,
          },
        ]);
      }),
  );

  it.effect(
    "rejects the server's own database directly, through a symlink, and through a hard link",
    () =>
      Effect.gen(function* () {
        const files = yield* FileSystem.FileSystem;
        const home = yield* files.makeTempDirectoryScoped();
        const stockDir = NodePath.join(home, ".t3", "userdata");
        NodeFS.mkdirSync(stockDir, { recursive: true });
        const stockDb = NodePath.join(stockDir, "statev2.sqlite");
        const writer = yield* Effect.acquireRelease(
          Effect.sync(() => new NodeSqlite.DatabaseSync(stockDb)),
          (db) => Effect.sync(() => db.isOpen && db.close()),
        );
        writer.exec(
          "CREATE TABLE projection_projects(project_id, title, workspace_root, deleted_at)",
        );

        // Direct match: server home IS ~/.t3.
        expect(yield* hasT3State({ homeDir: home, ownDbPath: stockDb })).toBe(false);
        expect(
          (yield* Effect.flip(openT3Reader({ homeDir: home, ownDbPath: stockDb }))).message,
        ).toContain("own database");

        // Symlinked server DB pointing to ~/.t3/userdata/statev2.sqlite.
        const symDir = NodePath.join(home, "sym-fide", "userdata");
        NodeFS.mkdirSync(symDir, { recursive: true });
        const symDb = NodePath.join(symDir, "statev2.sqlite");
        NodeFS.symlinkSync(stockDb, symDb);
        expect(yield* hasT3State({ homeDir: home, ownDbPath: symDb })).toBe(false);
        expect(
          (yield* Effect.flip(openT3Reader({ homeDir: home, ownDbPath: symDb }))).message,
        ).toContain("own database");

        // Hard-linked database (different canonical path, same dev + inode).
        const hardDir = NodePath.join(home, "hard-fide", "userdata");
        NodeFS.mkdirSync(hardDir, { recursive: true });
        const hardDb = NodePath.join(hardDir, "statev2.sqlite");
        NodeFS.linkSync(stockDb, hardDb);
        expect(yield* hasT3State({ homeDir: home, ownDbPath: hardDb })).toBe(false);
        expect(
          (yield* Effect.flip(openT3Reader({ homeDir: home, ownDbPath: hardDb }))).message,
        ).toContain("own database");
      }),
  );

  it.effect("accepts a custom T3 home or its userdata folder and rejects empty or Fide homes", () =>
    Effect.gen(function* () {
      const files = yield* FileSystem.FileSystem;
      const root = yield* files.makeTempDirectoryScoped();
      const customHome = NodePath.join(root, "custom-t3");
      const customUserdata = NodePath.join(customHome, "userdata");
      NodeFS.mkdirSync(customUserdata, { recursive: true });
      const customDb = NodePath.join(customUserdata, "statev2.sqlite");
      const writer = yield* Effect.acquireRelease(
        Effect.sync(() => new NodeSqlite.DatabaseSync(customDb)),
        (db) => Effect.sync(() => db.isOpen && db.close()),
      );
      writer.exec(`
        CREATE TABLE projection_projects(project_id, title, workspace_root, deleted_at);
        CREATE TABLE orchestration_v2_projection_threads(thread_id, project_id, payload_json, deleted_at);
        CREATE TABLE orchestration_v2_projection_turn_items(thread_id,ordinal,turn_item_id);
    CREATE TABLE orchestration_v2_projection_runs(thread_id, status);
        INSERT INTO projection_projects VALUES ('p','Custom','/custom',NULL);
      `);

      // Valid custom home and direct userdata folder both work.
      expect(yield* hasT3State({ t3Home: customHome })).toBe(true);
      expect(yield* hasT3State({ t3Home: customUserdata })).toBe(true);
      const dbFromHome = yield* openT3Reader({ t3Home: customHome });
      expect(dbFromHome).not.toBeNull();
      expect((yield* readT3Catalog(dbFromHome!)).projects[0]?.title).toBe("Custom");
      const dbFromUserdata = yield* openT3Reader({ t3Home: customUserdata });
      expect(dbFromUserdata).not.toBeNull();
      expect((yield* readT3Catalog(dbFromUserdata!)).projects[0]?.title).toBe("Custom");

      // Empty folder with no T3 database.
      const emptyDir = NodePath.join(root, "empty");
      NodeFS.mkdirSync(emptyDir);
      expect(yield* hasT3State({ t3Home: emptyDir })).toBe(false);
      expect((yield* Effect.flip(openT3Reader({ t3Home: emptyDir }))).message).toContain(
        "No T3 Code database",
      );

      // Marked Fide home (direct and via symlink) is rejected.
      const fideHome = NodePath.join(root, "fide-home");
      NodeFS.mkdirSync(NodePath.join(fideHome, "userdata"), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(fideHome, FIDE_HOME_MARKER), "fide-home\n");
      NodeFS.copyFileSync(customDb, NodePath.join(fideHome, "userdata", "statev2.sqlite"));
      const fideLink = NodePath.join(root, "fide-link");
      NodeFS.symlinkSync(fideHome, fideLink);
      expect(yield* hasT3State({ t3Home: fideHome })).toBe(false);
      expect(yield* hasT3State({ t3Home: fideLink })).toBe(false);
      expect((yield* Effect.flip(openT3Reader({ t3Home: fideLink }))).message).toContain(
        "belongs to Fide",
      );
    }),
  );
});
