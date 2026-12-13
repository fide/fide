// oxlint-disable effecttsgo/node-builtin-import -- generate unique import identities.
import * as NodeCrypto from "node:crypto";
import * as FileSystem from "effect/FileSystem";
import { countVisibleHistory, readVisibleHistory, UnreadableConversation } from "./T3History.ts";
import * as Path from "effect/Path";
import type * as NodeSqlite from "node:sqlite";

import {
  CommandId,
  DEFAULT_FIDE_T3_IMPORT_CONTENT_OPTIONS,
  type FideT3ImportContentOptions,
  type FideT3ImportCountInput,
  type FideT3ImportListThreadsInput,
  type FideT3ImportListThreadsResult,
  type FideT3ImportMissingAttachment,
  type FideT3ImportRemainingProject,
  type FideT3ImportThreadStatus,
  type FideT3ImportThreadItem,
  type RuntimeMode,
  isRuntimeModeAbove,
  matchesT3Thread,
  EventId,
  type FideT3ImportRunInput,
  type FideT3ImportSourceInput,
  type FideT3ImportRunResult,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  OrchestrationV2AppThreadJson,
  ProjectId,
  TaskFolder,
  TaskFolderRepository,
  ThreadId,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { FideDatabase } from "../persistence/FideDatabase.ts";
import { encodeThreadIds, sessionMatches, withImportLock } from "./sessionIdentity.ts";
import * as SqlClient from "effect/sql/SqlClient";

import { EventSinkV2 } from "../../orchestration-v2/EventSink.ts";
import type { ServerSettingsService } from "../../serverSettings.ts";
import { importIntegrations } from "./T3Integrations.ts";
import {
  compareHistory,
  encodeItemIds,
  historyEvents,
  type CopiedItem,
} from "./T3HistoryEvents.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import { WorkspaceRootNotExistsError } from "../../workspace/WorkspacePaths.ts";
import { TaskFolderStore } from "../../workspace/TaskFolderStore.ts";
import { readT3Catalog, summarizeT3Projects, T3ReadError } from "./T3StateReader.ts";

const legacyPrefix = "fide:t3:";
const DEFAULT_BATCH_TIME_BUDGET_MS = 500;
const isMissingRoot = Schema.is(WorkspaceRootNotExistsError);
const isUnreadable = Schema.is(UnreadableConversation);

const decodeDestination = Schema.decodeEffect(Schema.fromJsonString(OrchestrationV2AppThreadJson));
const fields = OrchestrationV2AppThreadJson.fields;
// Only copy conversation metadata. Native bindings, links, overrides and credentials stay in T3.
const decodeThread = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      id: fields.id,
      projectId: fields.projectId,
      title: fields.title,
      modelSelection: fields.modelSelection,
      runtimeMode: fields.runtimeMode,
      interactionMode: fields.interactionMode,
      branch: fields.branch,
      worktreePath: fields.worktreePath,
      group: fields.group,
      createdAt: fields.createdAt,
      updatedAt: fields.updatedAt,
      archivedAt: fields.archivedAt,
      pinnedAt: fields.pinnedAt,
      pinOrderKey: fields.pinOrderKey,
      settledAt: fields.settledAt,
      settledOverride: fields.settledOverride,
      unsettledAt: fields.unsettledAt,
    }),
  ),
);
const decodeFolder = Schema.decodeUnknownSync(
  Schema.Struct({
    ...TaskFolder.fields,
    projectIsWorktree: Schema.BooleanFromBit,
    repositories: Schema.fromJsonString(Schema.Array(TaskFolderRepository)),
  }),
);

function readConversation(
  db: NodeSqlite.DatabaseSync,
  id: ThreadId,
  projectId: ProjectId,
  content: FideT3ImportContentOptions,
  copied: readonly CopiedItem[],
  recovering: boolean,
) {
  const row = db
    .prepare("SELECT payload_json FROM orchestration_v2_projection_threads WHERE thread_id = ?")
    .get(id);
  const thread = decodeThread(row?.payload_json);
  if (thread.id !== id || thread.projectId !== projectId)
    throw new UnreadableConversation({ message: "Inconsistent T3 thread" });
  const history = readVisibleHistory(db, id, content, copied);
  const folder =
    !recovering &&
    thread.worktreePath &&
    db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='task_folders'").get()
      ? db
          .prepare(`SELECT root, project_id AS projectId, project_root AS projectRoot, anchor,
      project_path AS projectPath, project_is_worktree AS projectIsWorktree, repositories_json AS repositories
      FROM task_folders WHERE project_id = ? AND project_path = ?`)
          .get(projectId, thread.worktreePath)
      : undefined;
  return { thread, history, folder: folder ? decodeFolder(folder) : null };
}

function contentFlags(content: FideT3ImportContentOptions) {
  return (
    (content.attachments ? 1 : 0) |
    (content.plans ? 2 : 0) |
    (content.toolHistory ? 4 : 0) |
    (content.fileChanges ? 8 : 0)
  );
}

const checkpointVersion = 4;
const decodeCheckpoint = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Tuple([
      Schema.Literals([3, checkpointVersion]),
      Schema.NullOr(Schema.String),
      Schema.NullOr(Schema.String),
      Schema.Int.check(
        Schema.isBetween({
          minimum: 0,
          maximum: contentFlags(DEFAULT_FIDE_T3_IMPORT_CONTENT_OPTIONS),
        }),
      ),
    ]),
  ),
);

function sourceRevision(
  thread: { updatedAt: string | null; lastItem: string | null },
  flags: number,
) {
  return JSON.stringify([checkpointVersion, thread.updatedAt, thread.lastItem, flags]);
}

export const inspectT3 = Effect.fn("T3Import.inspect")(function* (
  db: NodeSqlite.DatabaseSync,
  options: FideT3ImportSourceInput = {},
) {
  const flags = contentFlags(options.content ?? DEFAULT_FIDE_T3_IMPORT_CONTENT_OPTIONS);
  const { projects, threads } = yield* readT3Catalog(db);
  const sql = yield* SqlClient.SqlClient;
  // Keep tombstones so a later bulk import cannot resurrect deleted threads.
  const fide = yield* FideDatabase;
  const mappings = yield* fide.sql<{
    source_thread_id: ThreadId;
    thread_id: ThreadId;
    source_revision: string | null;
  }>`
    SELECT source_thread_id, thread_id, source_revision FROM t3_import_threads`;
  const destinations = new Map(mappings.map((row) => [row.thread_id, row]));
  // Early alpha copies encode their source in the ID. Keep their links and tombstones intact.
  const prior = yield* sql<{ thread_id: ThreadId; deleted_at: string | null; continued: number }>`
    SELECT t.thread_id, t.deleted_at,
      (json_extract(t.payload_json, '$.activeProviderThreadId') IS NOT NULL OR EXISTS (
        SELECT 1 FROM orchestration_v2_projection_runs r WHERE r.thread_id=t.thread_id
      )) AS continued
    FROM orchestration_v2_projection_threads t
    WHERE t.thread_id GLOB 'fide:t3:*' OR t.thread_id IN (
      SELECT value FROM json_each(${encodeThreadIds([...destinations.keys()])})
    )`;
  const { skipped, byThread } = yield* sessionMatches(db);
  const statuses = new Map<ThreadId, FideT3ImportThreadStatus>();
  const protectedCopies = new Map<ThreadId, "deleted" | "continued">();
  const changes = new Map<ThreadId, { threadId: ThreadId; covered: number }>();
  const catalog = new Map(threads.map((item) => [item.sourceThreadId, item]));
  for (const row of prior) {
    const mapping = destinations.get(row.thread_id);
    const source =
      mapping?.source_thread_id ?? ThreadId.make(row.thread_id.slice(legacyPrefix.length));
    skipped.set(source, "alreadyImported");
    const item = catalog.get(source);
    if (!mapping || !item) continue;
    if (item.active) {
      skipped.delete(source);
      continue;
    }
    if (row.deleted_at) {
      protectedCopies.set(source, "deleted");
      skipped.delete(source);
      continue;
    }
    if (mapping.source_revision === sourceRevision(item, flags)) continue;
    const checkpoint = decodeCheckpoint(mapping.source_revision);
    const covered =
      checkpoint._tag === "Some" &&
      checkpoint.value[1] === item.updatedAt &&
      checkpoint.value[2] === item.lastItem
        ? checkpoint.value[3]
        : null;
    // Changing content preferences alone never justifies a second copy. Older imports
    // without a checkpoint remain available for explicit review.
    if (row.continued) {
      if (covered === null) {
        protectedCopies.set(source, "continued");
        skipped.delete(source);
      }
      continue;
    }
    // v3 recorded the source revision but could miss edits to non-message items.
    const verified = checkpoint._tag === "Some" && checkpoint.value[0] === checkpointVersion;
    if (verified && covered !== null && (covered & flags) === flags) continue;
    changes.set(source, { threadId: row.thread_id, covered: verified ? (covered ?? 0) : 0 });
    statuses.set(source, checkpoint._tag === "None" ? "restorable" : "updated");
    skipped.delete(source);
  }
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const roots = new Map(projects.map((p) => [p.sourceProjectId, p.workspaceRoot]));
  const candidates = threads.filter((t) => !t.active && !skipped.has(t.sourceThreadId));
  const paths = new Set(
    candidates.flatMap((t) => [
      roots.get(t.sourceProjectId)!,
      ...(t.worktreePath === null ? [] : [t.worktreePath]),
    ]),
  );
  const missing = new Set(
    yield* Effect.filter(
      Array.from(paths),
      (name) =>
        path.isAbsolute(name)
          ? fs.stat(name).pipe(
              Effect.map((info) => info.type !== "Directory"),
              Effect.catchIf(
                (error) =>
                  error.reason._tag === "NotFound" || error.reason._tag === "PermissionDenied",
                () => Effect.succeed(true),
              ),
            )
          : Effect.succeed(true),
      { concurrency: 8 },
    ),
  );
  const missingThreads = new Map<ProjectId, FideT3ImportThreadItem[]>();
  for (const t of candidates) {
    const id = t.sourceThreadId;
    const kind = protectedCopies.get(id);
    const status = kind ?? statuses.get(id) ?? "new";
    if (
      missing.has(roots.get(t.sourceProjectId)!) ||
      (t.worktreePath !== null && missing.has(t.worktreePath))
    ) {
      skipped.set(id, "unavailable");
      statuses.delete(id);
      const list = missingThreads.get(t.sourceProjectId) ?? [];
      list.push({
        sourceThreadId: id,
        title: t.title,
        groupName: t.group?.name ?? null,
        createdAt: t.createdAt,
        updatedAt: t.updatedAt,
        status,
      });
      missingThreads.set(t.sourceProjectId, list);
    } else if (!kind || (kind === "deleted" ? options.includeDeleted : options.copyContinued)) {
      statuses.set(id, status);
    }
  }
  const summary = summarizeT3Projects(
    projects,
    threads,
    skipped,
    missing,
    statuses,
    protectedCopies,
  );
  if (missingThreads.size) {
    const saved = yield* fide.sql<{
      source_project_id: ProjectId;
      source_root: string;
      project_id: ProjectId;
    }>`SELECT source_project_id,source_root,project_id FROM t3_import_destinations`;
    for (const p of summary.projects) {
      const [first, ...rest] = missingThreads.get(p.sourceProjectId) ?? [];
      if (!first) continue;
      const previous = saved.find(
        (row) => row.source_project_id === p.sourceProjectId && row.source_root === p.workspaceRoot,
      );
      Object.assign(p, {
        missingFolder: {
          threads: [first, ...rest],
          previousProjectId: previous?.project_id ?? null,
        },
      });
    }
  }
  return {
    summary,
    skipped,
    changes,
    statuses,
    threads,
    byThread,
  };
});

export const listT3Threads = Effect.fn("T3Import.listThreads")(function* (
  db: NodeSqlite.DatabaseSync,
  input: FideT3ImportListThreadsInput,
) {
  const { threads, statuses, skipped } = yield* inspectT3(db, input);
  const offset = input.offset ?? 0;
  const end = offset + Math.min(input.limit ?? 50, 200);
  if (input.upToDateOnly) {
    const current = threads.filter(
      (t) =>
        t.sourceProjectId === input.sourceProjectId &&
        skipped.get(t.sourceThreadId) === "alreadyImported",
    );
    current.sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
    const page: FideT3ImportListThreadsResult = {
      threads: [],
      upToDate: current
        .slice(offset, end)
        .map(({ sourceThreadId, title }) => ({ sourceThreadId, title })),
      total: current.length,
      hasMore: end < current.length,
    };
    return page;
  }
  const matches = threads.flatMap(
    ({ sourceProjectId, sourceThreadId, title, group, createdAt, updatedAt }) => {
      const status = statuses.get(sourceThreadId);
      if (!status || sourceProjectId !== input.sourceProjectId) return [];
      const item = {
        sourceThreadId,
        title,
        groupName: group?.name ?? null,
        status,
        createdAt,
        updatedAt,
      };
      return matchesT3Thread(item, input) ? [item] : [];
    },
  );
  // Catalog order already breaks ties by source thread ID.
  matches.sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));

  return {
    threads: matches.slice(offset, end),
    ...(offset === 0 && end < matches.length && (input.query?.trim() || input.date)
      ? {
          remainingMatches: matches
            .slice(end)
            .map(({ sourceThreadId, status }) => ({ sourceThreadId, status })),
        }
      : {}),
    total: matches.length,
    hasMore: end < matches.length,
  } satisfies FideT3ImportListThreadsResult;
});

// Recheck in the event sink transaction: another client can start a turn after review.
function canRefresh(sql: SqlClient.SqlClient, id: ThreadId, offset: number) {
  return sql`SELECT 1 FROM orchestration_v2_projection_threads WHERE thread_id=${id}
    AND deleted_at IS NULL AND json_extract(payload_json,'$.activeProviderThreadId') IS NULL
    AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_runs WHERE thread_id=${id})
    AND (SELECT count(*) FROM orchestration_v2_projection_turn_items WHERE thread_id=${id})=${offset}`.pipe(
    Effect.map((rows) => rows.length === 1),
  );
}

const selectedThreads = Effect.fnUntraced(function* (
  db: NodeSqlite.DatabaseSync,
  input: FideT3ImportRunInput | FideT3ImportCountInput,
  continuing: boolean,
) {
  const inspection = input.projects.length ? yield* inspectT3(db, input) : null;
  const reviewed = new Map(input.projects.map((p) => [p.sourceProjectId, p]));
  const selected =
    inspection?.summary.projects.filter((p) => {
      const target = reviewed.get(p.sourceProjectId);
      return target !== undefined && (continuing || target.revision === p.revision);
    }) ?? [];
  if (selected.length !== input.projects.length) {
    return yield* new T3ReadError({
      message: "The selected T3 projects changed. Rescan and select projects again.",
    });
  }
  const byProject = Map.groupBy(inspection?.threads ?? [], (item) => item.sourceProjectId);
  for (const p of selected) {
    const recovery = reviewed.get(p.sourceProjectId)?.recovery;
    if (!recovery) continue;
    const missing = new Map(p.missingFolder?.threads.map((t) => [t.sourceThreadId, t]));
    for (const id of recovery.threadIds) {
      const t = missing.get(id);
      if (
        !t ||
        (t.status === "deleted" && !input.includeDeleted) ||
        (t.status === "continued" && !input.copyContinued)
      )
        return yield* new T3ReadError({
          message: "Missing folders or thread selections changed. Review the import again.",
        });
      inspection!.statuses.set(id, t.status);
    }
  }
  return selected.map((p) => {
    const { sourceProjectId } = p;
    const { changes, statuses, byThread } = inspection!;
    const selection = reviewed.get(sourceProjectId)!;
    const include = selection.includeThreadIds && new Set(selection.includeThreadIds);
    const exclude = new Set(selection.excludeThreadIds);
    const candidates = (byProject.get(sourceProjectId) ?? []).filter(
      ({ sourceThreadId: id }) =>
        statuses.has(id) && (!include || include.has(id)) && !exclude.has(id),
    );
    const recovery = selection.recovery;
    const recoveredIds = new Set(recovery?.threadIds);
    return { p, changes, statuses, byThread, candidates, recovery, recoveredIds };
  });
});

export const countT3Content = Effect.fn("T3Import.countContent")(function* (
  db: NodeSqlite.DatabaseSync,
  input: FideT3ImportCountInput,
) {
  const selected = yield* selectedThreads(db, input, false);
  if (selected.reduce((n, p) => n + p.candidates.length, 0) !== input.threadCount) {
    return yield* new T3ReadError({
      message: "The selected threads changed. Review your selection and try again.",
    });
  }
  const content = input.content ?? DEFAULT_FIDE_T3_IMPORT_CONTENT_OPTIONS;
  // Stop across categories and shared fork history, even if a rare category stays at zero.
  const deadline = performance.now() + 750;
  const budget = { remaining: 1000, deadline };
  const counts = {
    partial: false,
    messages: 0,
    attachments: 0,
    plans: 0,
    toolHistory: 0,
    fileChanges: 0,
  };
  for (const { candidates } of selected) {
    for (const thread of candidates) {
      yield* Effect.yieldNow;
      const now = performance.now();
      if (now >= deadline) return { ...counts, partial: true };
      budget.deadline = Math.min(deadline, now + 100);
      const rows = yield* Effect.try({
        try: () => countVisibleHistory(db, thread.sourceThreadId, content, budget),
        catch: () => new T3ReadError({ message: "Could not count items in the selected threads." }),
      });
      for (const row of rows) {
        switch (row.type) {
          case "user_message":
          case "assistant_message":
            counts.messages++;
            counts.attachments += row.attachments;
            break;
          case "proposed_plan":
          case "todo_list":
            counts.plans++;
            break;
          case "file_change":
            counts.fileChanges++;
            break;
          default:
            counts.toolHistory++;
        }
      }
      if (!budget.remaining || performance.now() >= budget.deadline)
        return { ...counts, partial: true };
    }
  }
  return counts;
});

const run = Effect.fn("T3Import.run")(function* (
  db: NodeSqlite.DatabaseSync,
  input: FideT3ImportRunInput,
  ceiling?: RuntimeMode,
  attachmentsDir?: string,
  settings?: ServerSettingsService["Service"],
) {
  const path = yield* Path.Path;
  const main = yield* SqlClient.SqlClient;
  const { sql } = yield* FideDatabase;
  const projects = yield* ProjectService;
  const folders = yield* TaskFolderStore;
  const sink = yield* EventSinkV2;

  const content = input.content ?? DEFAULT_FIDE_T3_IMPORT_CONTENT_OPTIONS;
  const flags = contentFlags(content);
  const selected = yield* selectedThreads(db, input, input.continuing === true);
  for (const { recovery } of selected) {
    if (!recovery) continue;
    const target = yield* projects.getById(recovery.projectId);
    const fs = yield* FileSystem.FileSystem;
    if (
      target._tag === "None" ||
      !(yield* fs.stat(target.value.workspaceRoot).pipe(
        Effect.map((info) => info.type === "Directory"),
        Effect.orElseSucceed(() => false),
      ))
    )
      return yield* new T3ReadError({
        message: "The selected project folder is unavailable. Choose another destination.",
      });
  }
  if (input.settings && !settings)
    return yield* new T3ReadError({ message: "Cannot import settings on this server." });
  const integrations =
    input.settings && settings
      ? yield* importIntegrations(db, input.settings, settings)
      : {
          skippedSettings: [],
          importedProviders: 0,
          importedServers: 0,
        };
  const remainingThreads: FideT3ImportRemainingProject[] = [];
  const missingAttachments: FideT3ImportMissingAttachment[] = [];
  const results = [];
  let budget = input.maxThreads ?? Number.POSITIVE_INFINITY;
  const batchStartedAt = yield* Clock.currentTimeMillis;
  const timeBudgetMs =
    input.maxThreads !== undefined ? DEFAULT_BATCH_TIME_BUDGET_MS : Number.POSITIVE_INFINITY;
  let processedInBatch = 0;
  for (const { p, changes, statuses, byThread, candidates, recovery, recoveredIds } of selected) {
    const { sourceProjectId, active, alreadyImported, ambiguous } = p;
    const counts = {
      sourceProjectId,
      active,
      alreadyImported,
      ambiguous,
      unavailable:
        p.unavailable - candidates.filter((t) => recoveredIds.has(t.sourceThreadId)).length,
      imported: 0,
      settled: 0,
      upToDate: 0,
      unreadable: 0,
    };
    results.push(counts);
    let normalDestination: ProjectId | undefined;
    // Keep per-thread work under the batch span, including unsuccessful attempts.
    const processThread = Effect.fnUntraced(function* (item: (typeof candidates)[number]) {
      const recovered = recoveredIds.has(item.sourceThreadId) ? recovery : undefined;
      const change = changes.get(item.sourceThreadId);
      const kind = statuses.get(item.sourceThreadId);
      const separate = kind === "continued" || kind === "deleted";
      const copied = change
        ? yield* main<CopiedItem>`
        SELECT turn_item_id, type, json_extract(payload_json, '$.text') AS text,
          json_extract(payload_json, '$.attachments') AS attachments,
          CASE WHEN type NOT IN ('user_message','assistant_message') THEN payload_json END AS activity,
          json_extract(payload_json,'$.ordinal') AS ordinal
        FROM orchestration_v2_projection_turn_items WHERE thread_id=${change.threadId}
        AND run_id IS NULL ORDER BY ordinal,turn_item_id`
        : [];
      const conversation = yield* Effect.try({
        try: () =>
          readConversation(db, item.sourceThreadId, sourceProjectId, content, copied, !!recovered),
        catch: (cause) =>
          isUnreadable(cause) ||
          Schema.isSchemaError(cause) ||
          (cause instanceof Error &&
            "code" in cause &&
            cause.code === "ERR_SQLITE_ERROR" &&
            cause.message === "malformed JSON")
            ? ("unreadable" as const)
            : new T3ReadError({
                message:
                  "Cannot read T3 Code history. Check the database and schema before retrying.",
              }),
      }).pipe(
        Effect.catchIf(
          (error) => error === "unreadable",
          () => Effect.succeed(null),
        ),
      );
      if (!conversation) {
        counts.unreadable++;
        return;
      }
      const { thread, history, folder } = conversation;
      const match = change && compareHistory(history, copied, change.threadId, content);
      const append = match && match.start < history.length;
      const revision = sourceRevision(item, flags | (change?.covered ?? 0));
      const saveCopy = Effect.fnUntraced(function* (
        threadId: ThreadId,
        missing: readonly string[],
      ) {
        for (const fileName of missing)
          missingAttachments.push({ threadTitle: thread.title, fileName });
        const checkpoint = threadId === change?.threadId ? revision : sourceRevision(item, flags);
        yield* sql.withTransaction(
          Effect.gen(function* () {
            yield* sql`UPDATE t3_import_threads SET source_revision=${missing.length ? null : checkpoint}, thread_id=${threadId}
              WHERE source_thread_id=${thread.id}`;
            yield* sql`INSERT OR IGNORE INTO t3_import_origins (thread_id,source_thread_id,imported_at)
              VALUES (${threadId},${thread.id},strftime('%Y-%m-%dT%H:%M:%fZ','now'))`;
            if (recovered)
              yield* sql`INSERT INTO t3_import_destinations (source_project_id,source_root,project_id)
              VALUES (${sourceProjectId},${p.workspaceRoot},${recovered.projectId})
              ON CONFLICT(source_project_id,source_root) DO UPDATE SET project_id=excluded.project_id`;
            if (change || separate) {
              for (const ref of byThread.get(thread.id) ?? []) {
                yield* sql`INSERT OR IGNORE INTO t3_import_sessions (driver, instance_id, native_id, thread_id)
                  VALUES (${ref.driver},${ref.instance_id},${ref.native_id},${threadId})`;
              }
            }
          }),
        );
        counts.imported++;
      });
      if (!recovered && change && match && !append && !match.repairs.size) {
        yield* sql`UPDATE t3_import_threads SET source_revision=${revision} WHERE thread_id=${change.threadId}`;
        counts.upToDate++;
        return;
      }
      const offset = copied.length;
      if (change) {
        const { threadId } = change;
        const prepared = yield* historyEvents(
          db,
          history,
          threadId,
          attachmentsDir,
          match ?? undefined,
        );
        if (!prepared) {
          counts.unreadable++;
          return;
        }
        // A rewind can reuse a timeline position. The item ID can recur, the event ID cannot.
        const { missing } = prepared;
        const events: OrchestrationV2DomainEvent[] = prepared.events.map((event) => ({
          ...event,
          id: EventId.make(NodeCrypto.randomUUID()),
        }));
        if (!match) {
          events.unshift({
            type: "thread.imported-history-cleared",
            threadId,
            id: EventId.make(NodeCrypto.randomUUID()),
            occurredAt: yield* DateTime.now,
            payload: null,
          });
        }
        const [original] = recovered
          ? yield* main<{
              payload_json: string;
            }>`SELECT payload_json FROM orchestration_v2_projection_threads WHERE thread_id=${threadId} AND deleted_at IS NULL`
          : [];
        if (recovered) {
          if (!original)
            return yield* new T3ReadError({ message: "Thread deleted. Review the import again." });
          const current = yield* decodeDestination(original.payload_json).pipe(Effect.orDie);
          events.unshift({
            type: "thread.metadata-updated",
            threadId,
            id: EventId.make(NodeCrypto.randomUUID()),
            occurredAt: yield* DateTime.now,
            payload: {
              ...current,
              projectId: recovered.projectId,
              worktreePath: null,
              branch: null,
            },
          });
        }
        if (events.length) {
          const appended = yield* sink.write({
            onlyIf: Effect.gen(function* () {
              const valid = yield* canRefresh(main, threadId, offset);
              if (!valid) return false;
              if (
                original &&
                !(yield* main`SELECT 1 FROM orchestration_v2_projection_threads WHERE thread_id=${threadId} AND payload_json=${original.payload_json}`)
                  .length
              )
                return false;
              if (!match) {
                yield* main`DELETE FROM orchestration_v2_turn_item_positions WHERE thread_id=${threadId}`;
                return true;
              }
              // The sink assigns positions in event order within this transaction. Release only
              // displaced imported items. Local runs have their own positions and stay untouched.
              const moved = [...match.repairs.values()].flatMap((r) =>
                r !== "insert" && r.move ? [r.id] : [],
              );
              if (moved.length)
                yield* main`DELETE FROM orchestration_v2_turn_item_positions
            WHERE thread_id=${threadId} AND turn_item_id IN (SELECT value FROM json_each(${encodeItemIds(moved)}))`;
              return true;
            }).pipe(Effect.orDie),
            events,
          });
          if (!appended.length)
            return yield* new T3ReadError({
              message: "The Fide thread changed. Rescan before importing.",
            });
          yield* saveCopy(threadId, missing);
        } else {
          for (const fileName of missing)
            missingAttachments.push({ threadTitle: thread.title, fileName });
          if (!missing.length) {
            yield* sql`UPDATE t3_import_threads SET source_revision=${revision} WHERE thread_id=${threadId}`;
          }
          counts.upToDate++;
        }
        return;
      }
      let destination = recovered?.projectId ?? normalDestination;
      if (!destination) {
        if (!path.isAbsolute(p.workspaceRoot))
          return yield* new T3ReadError({ message: "T3 project has no absolute workspace path." });
        const created = yield* projects
          .bootstrap({
            commandId: CommandId.make(NodeCrypto.randomUUID()),
            projectId: ProjectId.make(NodeCrypto.randomUUID()),
            workspaceRoot: path.normalize(p.workspaceRoot),
            title: p.title,
            createWorkspaceRootIfMissing: false,
          })
          .pipe(
            Effect.catchIf(
              (error) => error._tag === "ProjectOperationError" && isMissingRoot(error.cause),
              () => Effect.succeed(null),
            ),
          );
        if (!created) {
          return "unavailable" as const;
        }
        destination = created.project.id;
        normalDestination = destination;
      }
      if (folder) {
        const existing = yield* folders.findContaining(folder.projectPath);
        if (existing && (existing.projectId !== destination || existing.root !== folder.root)) {
          counts.unreadable++;
          return;
        }
        if (!existing) yield* folders.put({ ...folder, projectId: destination });
      }
      // A local thread (including a tombstone) may already own the source ID.
      const occupied =
        yield* main`SELECT 1 FROM orchestration_v2_projection_threads WHERE thread_id=${thread.id}`;
      const preferredId = occupied.length ? ThreadId.make(NodeCrypto.randomUUID()) : thread.id;
      // Only an interrupted reservation can remain here. Replace its session keys
      // with those of the current snapshot before making the destination visible.
      const threadId = yield* sql.withTransaction(
        Effect.gen(function* () {
          const [reserved] = yield* sql<{ thread_id: ThreadId }>`
            SELECT thread_id FROM t3_import_threads WHERE source_thread_id = ${thread.id}`;
          if (separate) return ThreadId.make(NodeCrypto.randomUUID());
          const id = reserved?.thread_id ?? preferredId;
          if (reserved) {
            yield* sql`DELETE FROM t3_import_sessions WHERE thread_id = ${id}`;
          } else {
            yield* sql`INSERT INTO t3_import_threads (source_thread_id, thread_id) VALUES (${thread.id}, ${id})`;
          }
          for (const ref of byThread.get(thread.id) ?? []) {
            yield* sql`INSERT INTO t3_import_sessions (driver, instance_id, native_id, thread_id)
            VALUES (${ref.driver},${ref.instance_id},${ref.native_id},${id})`;
          }
          return id;
        }),
      );
      const payload: OrchestrationV2AppThread = {
        ...thread,
        ...(recovered ? { branch: null, worktreePath: null } : {}),
        ...(kind === "continued" ? { title: thread.title + " (T3 Code copy)" } : {}),
        runtimeMode:
          ceiling && isRuntimeModeAbove(thread.runtimeMode, ceiling) ? ceiling : thread.runtimeMode,
        id: threadId,
        projectId: destination,
        providerInstanceId: thread.modelSelection.instanceId,
        createdBy: "system",
        creationSource: "server",
        activeProviderThreadId: null,
        historyOrigin: "v1_import",
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
        forkedFrom: null,
        lastVisitedAt: null,
        deletedAt: null,
      };
      const prepared = yield* historyEvents(db, history, threadId, attachmentsDir);
      if (!prepared) {
        counts.unreadable++;
        return;
      }
      const { events, missing } = prepared;
      const committed = yield* sink.write({
        onlyIf:
          main`SELECT 1 FROM orchestration_v2_projection_threads WHERE thread_id=${threadId}`.pipe(
            Effect.map((rows) => rows.length === 0),
            Effect.orDie,
          ),
        events: [
          {
            type: "thread.created",
            id: EventId.make(threadId + ":created"),
            threadId,
            providerInstanceId: payload.providerInstanceId,
            occurredAt: payload.createdAt,
            payload,
          },
          ...events,
        ],
      });
      if (!committed.length)
        return yield* new T3ReadError({
          message: "The Fide thread changed. Rescan before importing.",
        });
      yield* saveCopy(threadId, missing);
      if (payload.settledOverride === "settled") counts.settled++;
    });
    for (const [index, item] of candidates.entries()) {
      const now = yield* Clock.currentTimeMillis;
      if (budget <= 0 || (processedInBatch > 0 && now - batchStartedAt >= timeBudgetMs)) {
        const [firstRemaining, ...restRemaining] = candidates
          .slice(index)
          .map((candidate) => candidate.sourceThreadId);
        if (firstRemaining !== undefined) {
          remainingThreads.push({
            sourceProjectId,
            threadIds: [firstRemaining, ...restRemaining],
          });
        }
        break;
      }
      budget--;
      processedInBatch++;
      const outcome = yield* processThread(item);
      yield* Effect.yieldNow;
      if (outcome === "unavailable") {
        counts.unavailable += candidates.length - index;
        break;
      }
    }
  }
  return {
    result: {
      projects: results,
      remainingThreads,
      missingAttachments,
      ...integrations,
    } satisfies FideT3ImportRunResult,
  };
});

// Multiple windows may confirm the same scan. Reinspect destination IDs under the lock.
export const importT3 = (
  db: NodeSqlite.DatabaseSync,
  input: FideT3ImportRunInput,
  ceiling?: RuntimeMode,
  attachmentsDir?: string,
  settings?: ServerSettingsService["Service"],
) => withImportLock(run(db, input, ceiling, attachmentsDir, settings));
