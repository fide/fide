// oxlint-disable effecttsgo/node-builtin-import -- Read the stock database with node:sqlite.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import {
  type FideT3ImportScanResult,
  type FideT3ImportThreadStatus,
  ProjectId,
  ThreadGroup,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import { isFideHomeDir, resolveCanonicalPath } from "@t3tools/shared/fide/homeGuard";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export class T3ReadError extends Schema.TaggedError<T3ReadError>()("T3ReadError", {
  message: Schema.String,
}) {}

export interface T3SourceOptions {
  readonly t3Home?: string | undefined;
  readonly homeDir?: string | undefined;
  readonly ownDbPath?: string | undefined;
}

const defaultSourcePath = (homeDir: string) =>
  NodePath.join(homeDir, ".t3", "userdata", "statev2.sqlite");

function expandHome(rawPath: string, homeDir: string): string {
  if (rawPath === "~") return homeDir;
  if (rawPath.startsWith("~/") || rawPath.startsWith("~\\")) {
    return NodePath.join(homeDir, rawPath.slice(2));
  }
  return rawPath;
}

async function statBigIntOrNull(
  path: string,
): Promise<NodeFSP.FileHandle extends never ? never : import("node:fs").BigIntStats | null> {
  try {
    return await NodeFSP.stat(path, { bigint: true });
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      (error.code === "ENOENT" || error.code === "ENOTDIR")
    ) {
      return null;
    }
    throw error;
  }
}

async function isSameFile(candidatePath: string, ownDbPath: string | undefined): Promise<boolean> {
  if (!ownDbPath) return false;
  if (resolveCanonicalPath(candidatePath) === resolveCanonicalPath(ownDbPath)) return true;
  const [candidateStat, ownStat] = await Promise.all([
    statBigIntOrNull(candidatePath),
    statBigIntOrNull(ownDbPath),
  ]);
  if (!candidateStat || !ownStat) return false;
  return candidateStat.dev === ownStat.dev && candidateStat.ino === ownStat.ino;
}

function isCandidateFideHome(chosenDir: string, dbFile: string): boolean {
  const dbDir = NodePath.dirname(dbFile);
  const parentDir = NodePath.dirname(dbDir);
  return (
    isFideHomeDir(resolveCanonicalPath(chosenDir)) ||
    isFideHomeDir(resolveCanonicalPath(dbDir)) ||
    isFideHomeDir(resolveCanonicalPath(parentDir))
  );
}

async function isReadableRegularFile(filePath: string): Promise<boolean> {
  try {
    const stat = await NodeFSP.stat(filePath);
    if (stat.isFile()) return true;
    throw new Error("Not a database file");
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      (error.code === "ENOENT" || error.code === "ENOTDIR")
    ) {
      return false;
    }
    throw error;
  }
}

type ResolvedT3Source =
  | { readonly kind: "ok"; readonly file: string }
  | { readonly kind: "missing" }
  | { readonly kind: "rejected"; readonly message: string };

async function resolveT3Source(options: T3SourceOptions = {}): Promise<ResolvedT3Source> {
  const homeDir = options.homeDir ?? NodeOS.homedir();
  const explicit = options.t3Home?.trim();

  if (explicit) {
    const expanded = expandHome(explicit, homeDir);
    if (!NodePath.isAbsolute(expanded)) {
      return {
        kind: "rejected",
        message: "Choose an absolute path to a T3 Code folder.",
      };
    }
    const chosen = NodePath.resolve(expanded);
    const nestedFile = NodePath.join(chosen, "userdata", "statev2.sqlite");
    const directFile = NodePath.join(chosen, "statev2.sqlite");
    const file = (await isReadableRegularFile(nestedFile))
      ? nestedFile
      : (await isReadableRegularFile(directFile))
        ? directFile
        : null;
    if (file === null) {
      if (isFideHomeDir(resolveCanonicalPath(chosen))) {
        return {
          kind: "rejected",
          message:
            "That folder belongs to Fide, not T3 Code. Choose a T3 Code home folder instead.",
        };
      }
      return {
        kind: "rejected",
        message: `No T3 Code database (userdata/statev2.sqlite) found in ${chosen}.`,
      };
    }
    if (await isSameFile(file, options.ownDbPath)) {
      return {
        kind: "rejected",
        message: "Cannot import from Fide's own database. Choose a T3 Code home folder instead.",
      };
    }
    if (isCandidateFideHome(chosen, file)) {
      return {
        kind: "rejected",
        message: "That folder belongs to Fide, not T3 Code. Choose a T3 Code home folder instead.",
      };
    }
    return { kind: "ok", file };
  }

  const file = defaultSourcePath(homeDir);
  if (!(await isReadableRegularFile(file))) {
    return { kind: "missing" };
  }
  if (await isSameFile(file, options.ownDbPath)) {
    return {
      kind: "rejected",
      message: "Cannot import from Fide's own database.",
    };
  }
  if (isCandidateFideHome(NodePath.join(homeDir, ".t3"), file)) {
    return {
      kind: "rejected",
      message: "Cannot import from a Fide home folder.",
    };
  }
  return { kind: "ok", file };
}

function resolveT3SourceEffect(options: T3SourceOptions = {}) {
  return Effect.tryPromise({
    try: () => resolveT3Source(options),
    catch: () =>
      new T3ReadError({
        message:
          "Expected a readable T3 Code database file. Check the T3 Code home and permissions.",
      }),
  });
}

export const hasT3State = (options: T3SourceOptions = {}) =>
  resolveT3SourceEffect(options).pipe(Effect.map((result) => result.kind === "ok"));

// An open SQLite handle can outlive a rename. Never combine that handle with
// settings or attachments from a replacement home.
export const guardT3Source = Effect.fn("T3Import.guardSource")(function* (
  db: NodeSqlite.DatabaseSync,
) {
  const path = db.location();
  if (!path) return Effect.void;
  const stat = Effect.tryPromise({
    try: () => statBigIntOrNull(path),
    catch: () =>
      new T3ReadError({ message: "Cannot check the T3 Code database. Check access and retry." }),
  });
  const initial = yield* stat;
  return Effect.gen(function* () {
    const now = yield* stat;
    if (!initial || !now || initial.dev !== now.dev || initial.ino !== now.ino)
      return yield* new T3ReadError({
        message: "The T3 Code database changed. Rescan and select projects again.",
      });
  });
});

export const openT3Reader = Effect.fn("T3Import.openReader")(function* (
  optionsOrHome: string | T3SourceOptions = {},
) {
  const options: T3SourceOptions =
    typeof optionsOrHome === "string" ? { homeDir: optionsOrHome } : optionsOrHome;
  const resolved = yield* resolveT3SourceEffect(options);
  if (resolved.kind === "missing") return null;
  if (resolved.kind === "rejected") {
    return yield* new T3ReadError({ message: resolved.message });
  }
  const { file } = resolved;
  const unavailable = () =>
    new T3ReadError({
      message:
        "Cannot read the T3 Code database. Check permissions or retry when it is no longer busy.",
    });
  const db = yield* Effect.acquireRelease(
    Effect.try({
      try: () => new NodeSqlite.DatabaseSync(file, { readOnly: true }),
      catch: unavailable,
    }),
    (db) => Effect.sync(() => db.close()),
  );
  // The first read pins a consistent view for this request. Normal WAL coordination
  // is required even for a closed database, since T3 can start during the read.
  yield* Effect.try({
    try: () => db.exec("PRAGMA query_only=ON; BEGIN; SELECT count(*) FROM sqlite_schema"),
    catch: unavailable,
  });
  return db;
});

const Project = Schema.Struct({
  sourceProjectId: ProjectId,
  title: TrimmedNonEmptyString,
  workspaceRoot: TrimmedNonEmptyString,
});
const decodeGroup = Schema.decodeUnknownOption(Schema.fromJsonString(ThreadGroup));
const Thread = Schema.Struct({
  sourceProjectId: ProjectId,
  sourceThreadId: ThreadId,
  title: TrimmedNonEmptyString,
  group: Schema.Unknown,
  worktreePath: Schema.NullOr(Schema.String),
  createdAt: Schema.NullOr(Schema.String),
  updatedAt: Schema.NullOr(Schema.String),
  lastItem: Schema.NullOr(Schema.String),
  active: Schema.Literals([0, 1]),
});
const decodeProject = Schema.decodeUnknownSync(Project);
const decodeThreadRaw = Schema.decodeUnknownSync(Thread);
const decodeThread = (row: unknown) => {
  const raw = decodeThreadRaw(row);
  return {
    ...raw,
    group: raw.group === null ? null : Option.getOrNull(decodeGroup(raw.group)),
  };
};

type Candidate = ReturnType<typeof decodeThread>;
type SkipReason = "alreadyImported" | "ambiguous" | "unavailable";

export const readT3Catalog = (
  db: NodeSqlite.DatabaseSync,
  selected?: { sourceThreadId: ThreadId; sourceProjectId: ProjectId },
) =>
  Effect.try({
    try: () => {
      // Preparing the projections checks required columns even on an empty database.
      const projects = db
        .prepare(`
        SELECT project_id AS sourceProjectId, title, workspace_root AS workspaceRoot
        FROM projection_projects WHERE deleted_at IS NULL ${selected ? "AND project_id=?" : ""} ORDER BY title, project_id
      `)
        .all(...(selected ? [selected.sourceProjectId] : []))
        .map((row) => decodeProject(row));
      const threads = db
        .prepare(`
        WITH catalog AS (
          SELECT project_id, thread_id, CASE WHEN json_valid(payload_json) THEN payload_json END AS payload_json
          FROM orchestration_v2_projection_threads WHERE deleted_at IS NULL ${selected ? "AND thread_id=?" : ""}
        )
        SELECT t.project_id AS sourceProjectId, t.thread_id AS sourceThreadId,
          coalesce(nullif(trim(json_extract(t.payload_json, '$.title')), ''), t.thread_id) AS title,
          json_extract(t.payload_json, '$.group') AS "group",
          json_extract(t.payload_json, '$.worktreePath') AS worktreePath,
          json_extract(t.payload_json, '$.createdAt') AS createdAt,
          json_extract(t.payload_json, '$.updatedAt') AS updatedAt,
          (SELECT CAST(i.turn_item_id AS TEXT) FROM orchestration_v2_projection_turn_items i
            WHERE i.thread_id=t.thread_id ORDER BY i.ordinal DESC,i.turn_item_id DESC LIMIT 1) AS lastItem,
          EXISTS (
            SELECT 1 FROM orchestration_v2_projection_runs r WHERE r.thread_id = t.thread_id
              AND (r.status IS NULL OR r.status NOT IN
                ('completed', 'interrupted', 'failed', 'cancelled', 'rolled_back'))
          ) AS active
        FROM catalog t
        JOIN projection_projects p ON p.project_id = t.project_id
        WHERE p.deleted_at IS NULL
          AND json_extract(t.payload_json, '$.lineage.relationshipToParent') IS NOT 'subagent'
          AND json_extract(t.payload_json, '$.lineage.sideChat') IS NOT 1
        ORDER BY t.project_id, t.thread_id
      `)
        .all(...(selected ? [selected.sourceThreadId] : []))
        .map((row) => decodeThread(row));
      return { projects, threads };
    },
    catch: () =>
      new T3ReadError({
        message:
          "Unsupported or damaged T3 Code database. Check that T3 Code can open it and update Fide before retrying.",
      }),
  });

export function summarizeT3Projects(
  projects: readonly (typeof Project.Type)[],
  threads: readonly Candidate[],
  skipped: ReadonlyMap<ThreadId, SkipReason>,
  missing = new Set<string>(),
  statuses: ReadonlyMap<ThreadId, FideT3ImportThreadStatus> = new Map(),
  protectedCopies: ReadonlyMap<ThreadId, "deleted" | "continued"> = new Map(),
): Pick<NonNullable<FideT3ImportScanResult>, "projects"> {
  const byId = new Map(
    projects.map((project) => [
      project.sourceProjectId,
      {
        ...project,
        digest: NodeCrypto.createHash("sha256").update(JSON.stringify(project)),
        eligible: 0,
        updated: 0,
        restorable: 0,
        deleted: 0,
        continued: 0,
        unavailable: 0,
        worktrees: 0,
        missingPaths: new Set<string>(),
        active: 0,
        alreadyImported: 0,
        ambiguous: 0,
        groups: new Map<string, ThreadGroup>(),
      },
    ]),
  );
  for (const thread of threads) {
    const project = byId.get(thread.sourceProjectId);
    if (!project) continue;
    const protectedStatus = protectedCopies.get(thread.sourceThreadId);
    const badge = statuses.get(thread.sourceThreadId);
    const status = skipped.get(thread.sourceThreadId) ?? (thread.active ? "active" : "eligible");
    // Filesystem availability and destination state can change without the T3 row changing.
    if (!thread.active)
      project.digest.update(JSON.stringify([thread, status, protectedStatus, !!badge]));
    if (protectedStatus) {
      project[protectedStatus]++;
      if (status === "eligible" && !badge) continue;
    }
    project[status]++;
    if (status === "unavailable") {
      for (const path of [project.workspaceRoot, thread.worktreePath])
        if (path !== null && missing.has(path)) project.missingPaths.add(path);
    }
    if (status === "eligible") {
      if (badge === "updated" || badge === "restorable") project[badge]++;
      if (thread.group) project.groups.set(thread.group.id, thread.group);
      if (thread.worktreePath) project.worktrees++;
    }
  }
  return {
    projects: Array.from(byId.values(), ({ groups, missingPaths, digest, ...project }) => ({
      ...project,
      revision: digest.digest("hex"),
      groups: [...groups.values()],
      missingPaths: [...missingPaths],
    })),
  };
}
