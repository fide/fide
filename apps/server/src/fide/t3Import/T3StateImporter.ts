// @effect-diagnostics nodeBuiltinImport:off - generate unique import identities.
import * as NodeCrypto from "node:crypto";
import * as FileSystem from "effect/FileSystem";
import { readVisibleMessages, UnreadableConversation } from "./T3History.ts";
import * as Path from "effect/Path";
import type * as NodeSqlite from "node:sqlite";

import {
  CommandId,
  type RuntimeMode,
  isRuntimeModeAbove,
  EventId,
  type FideT3ImportRunInput,
  type FideT3ImportRunResult,
  type OrchestrationV2AppThread,
  OrchestrationV2AppThreadJson,
  ProjectId,
  TaskFolder,
  TaskFolderRepository,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { FideDatabase } from "../persistence/FideDatabase.ts";
import { encodeThreadIds, sessionMatches, withImportLock } from "./sessionIdentity.ts";
import * as SqlClient from "effect/sql/SqlClient";

import { EventSinkV2 } from "../../orchestration-v2/EventSink.ts";
import { importedMessageEvents } from "../../orchestration-v2/importedHistory.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import { WorkspaceRootNotExistsError } from "../../workspace/WorkspacePaths.ts";
import { TaskFolderStore } from "../../workspace/TaskFolderStore.ts";
import { readT3Catalog, summarizeT3Projects, T3ReadError } from "./T3StateReader.ts";

const legacyPrefix = "fide:t3:";
const isMissingRoot = Schema.is(WorkspaceRootNotExistsError);
const isUnreadable = Schema.is(UnreadableConversation);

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

function readConversation(db: NodeSqlite.DatabaseSync, id: ThreadId, projectId: ProjectId) {
  const row = db
    .prepare("SELECT payload_json FROM orchestration_v2_projection_threads WHERE thread_id = ?")
    .get(id);
  const thread = decodeThread(row?.payload_json);
  if (thread.id !== id || thread.projectId !== projectId)
    throw new UnreadableConversation({ message: "Inconsistent T3 thread" });
  const messages = readVisibleMessages(db, id);
  const folder =
    thread.worktreePath &&
    db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='task_folders'").get()
      ? db
          .prepare(`SELECT root, project_id AS projectId, project_root AS projectRoot, anchor,
      project_path AS projectPath, project_is_worktree AS projectIsWorktree, repositories_json AS repositories
      FROM task_folders WHERE project_id = ? AND project_path = ?`)
          .get(projectId, thread.worktreePath)
      : undefined;
  return { thread, messages, folder: folder ? decodeFolder(folder) : null };
}

export const inspectT3 = Effect.fn("T3Import.inspect")(function* (db: NodeSqlite.DatabaseSync) {
  const { projects, threads } = yield* readT3Catalog(db);
  const sql = yield* SqlClient.SqlClient;
  // Keep tombstones so a later bulk import cannot resurrect deleted threads.
  const fide = yield* FideDatabase;
  const mappings = yield* fide.sql<{ source_thread_id: ThreadId; thread_id: ThreadId }>`
    SELECT source_thread_id, thread_id FROM t3_import_threads`;
  const destinations = new Map(mappings.map((row) => [row.thread_id, row.source_thread_id]));
  // Early alpha copies encode their source in the ID. Keep their links and tombstones intact.
  const prior = yield* sql<{ thread_id: ThreadId }>`
    SELECT thread_id FROM orchestration_v2_projection_threads
    WHERE thread_id GLOB 'fide:t3:*' OR thread_id IN (
      SELECT value FROM json_each(${encodeThreadIds([...destinations.keys()])})
    )`;
  const { skipped, byThread } = yield* sessionMatches(db);
  for (const row of prior) {
    const source = row.thread_id.startsWith(legacyPrefix)
      ? ThreadId.make(row.thread_id.slice(legacyPrefix.length))
      : destinations.get(row.thread_id)!;
    skipped.set(source, "alreadyImported");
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
  for (const t of candidates)
    if (
      missing.has(roots.get(t.sourceProjectId)!) ||
      (t.worktreePath !== null && missing.has(t.worktreePath))
    )
      skipped.set(t.sourceThreadId, "unavailable");
  return {
    summary: summarizeT3Projects(projects, threads, skipped, missing),
    threads,
    skipped,
    byThread,
  };
});

const run = Effect.fn("T3Import.run")(function* (
  db: NodeSqlite.DatabaseSync,
  input: FideT3ImportRunInput,
  ceiling?: RuntimeMode,
) {
  const path = yield* Path.Path;
  const { sql } = yield* FideDatabase;
  const projects = yield* ProjectService;
  const folders = yield* TaskFolderStore;
  const sink = yield* EventSinkV2;

  const { summary, threads, skipped, byThread } = yield* inspectT3(db);
  const reviewed = new Map(input.projects.map((p) => [p.sourceProjectId, p.revision]));
  const selected = summary.projects.filter((p) => reviewed.get(p.sourceProjectId) === p.revision);
  if (selected.length !== input.projects.length) {
    return yield* new T3ReadError({
      message: "The selected T3 projects changed. Rescan and select projects again.",
    });
  }
  const results = [];
  let importedGroup = false;
  for (const p of selected) {
    const { sourceProjectId, active, alreadyImported, ambiguous } = p;
    let unavailable = p.unavailable;
    let imported = 0;
    let settled = 0;
    let unreadable = 0;
    let destination: ProjectId | undefined;
    for (const item of threads) {
      if (
        item.sourceProjectId !== sourceProjectId ||
        item.active ||
        skipped.has(item.sourceThreadId)
      )
        continue;
      const conversation = yield* Effect.try({
        try: () => readConversation(db, item.sourceThreadId, sourceProjectId),
        catch: (cause) =>
          isUnreadable(cause) || Schema.isSchemaError(cause)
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
        unreadable++;
        continue;
      }
      const { thread, messages, folder } = conversation;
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
          unavailable += p.eligible - unreadable;
          break;
        }
        destination = created.project.id;
      }
      if (folder) {
        const existing = yield* folders.findContaining(folder.projectPath);
        if (existing && (existing.projectId !== destination || existing.root !== folder.root)) {
          return yield* new T3ReadError({
            message: "A T3 task folder conflicts with an existing Fide workspace.",
          });
        }
        if (!existing) yield* folders.put({ ...folder, projectId: destination });
      }
      // Only an interrupted reservation can remain here. Replace its session keys
      // with those of the current snapshot before making the destination visible.
      const threadId = yield* sql.withTransaction(
        Effect.gen(function* () {
          const [reserved] = yield* sql<{ thread_id: ThreadId }>`
            SELECT thread_id FROM t3_import_threads WHERE source_thread_id = ${thread.id}`;
          const id = reserved?.thread_id ?? ThreadId.make(NodeCrypto.randomUUID());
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
      yield* sink.write({
        events: [
          {
            type: "thread.created",
            id: EventId.make(threadId + ":created"),
            threadId,
            providerInstanceId: payload.providerInstanceId,
            occurredAt: payload.createdAt,
            payload,
          },
          ...messages.flatMap((message, index) =>
            importedMessageEvents({ prefix: "fide", threadId, index, message }),
          ),
        ],
      });
      imported++;
      if (payload.settledOverride === "settled") settled++;
      if (thread.group) importedGroup = true;
    }
    results.push({
      sourceProjectId,
      imported,
      settled,
      unreadable,
      active,
      alreadyImported,
      ambiguous,
      unavailable,
    });
  }
  return { result: { projects: results } satisfies FideT3ImportRunResult, importedGroup };
});

// Multiple windows may confirm the same scan. Reinspect destination IDs under the lock.
export const importT3 = (
  db: NodeSqlite.DatabaseSync,
  input: FideT3ImportRunInput,
  ceiling?: RuntimeMode,
) => withImportLock(run(db, input, ceiling));
