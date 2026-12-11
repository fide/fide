// @effect-diagnostics nodeBuiltinImport:off - inspect SQLite fixture sidecars synchronously.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { openT3Reader, readT3Catalog, summarizeT3Projects } from "./T3StateReader.ts";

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
          ('a','p','{"group":{"name":"Group","id":"g"}}',NULL),
          ('b','p','{"group":{"name":"Group","id":"g"}}',NULL),
          ('c','p','{}',NULL), ('d','p','{}',NULL), ('e','p','{}',NULL),
          ('sub','p','{"lineage":{"relationshipToParent":"subagent"}}',NULL),
          ('side','p','{"lineage":{"sideChat":true}}',NULL), ('f','p','{}',NULL), ('g','p','{}',1), ('h','gone','{}',NULL);
        INSERT INTO orchestration_v2_projection_runs VALUES
          ('a','completed'), ('c','waiting'), ('c','completed'), ('d','future-state');
      `);
        const { projects, threads } = yield* readT3Catalog(yield* open);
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
            unavailable: 0,
            worktrees: 0,
            providerIds: [],
            missingPaths: [],
            active: 2,
            alreadyImported: 1,
            ambiguous: 1,
          },
        ]);
      }),
  );
});
