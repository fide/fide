import * as Clock from "effect/Clock";
import { ServerSecretStore, layer as secretsLayer } from "../../auth/ServerSecretStore.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import * as Option from "effect/Option";
import { recordPairingIdentity } from "../linkIdentity.ts";
import { makeAgentSessionHandlers, makeT3ImportHandlers } from "./T3ImportRpc.ts";
import { countVisibleHistory, readVisibleHistory } from "./T3History.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeSqlite from "node:sqlite";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  DEFAULT_FIDE_T3_IMPORT_CONTENT_OPTIONS,
  WS_METHODS,
  ProjectId,
  ThreadId,
  MessageId,
  CommandId,
  ProviderInstanceId,
} from "@t3tools/contracts";
import * as FileSystem from "effect/FileSystem";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import { OrchestratorV2 } from "../../orchestration-v2/Orchestrator.ts";
import { OrchestrationEffectWorkerV2 } from "../../orchestration-v2/EffectWorker.ts";
import * as Registry from "../../orchestration-v2/ProviderAdapterRegistry.ts";
import {
  makeCapturingCodexAdapter,
  type CapturedTurn,
} from "../../../testkit/CapturingCodexAdapter.ts";
import { layerWithRegistry } from "../../../testkit/ProviderReplayHarness.ts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as RuntimeLayer from "../../orchestration-v2/runtimeLayer.ts";
import * as EventStore from "../../orchestration-v2/EventStore.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as Persistence from "../../persistence/Sqlite.ts";
import * as ProjectEnrichmentService from "../../project/ProjectEnrichmentService.ts";
import * as ProjectFaviconResolver from "../../project/ProjectFaviconResolver.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../../project/RepositoryIdentityResolver.ts";
import * as TaskFolders from "../../workspace/TaskFolderStore.ts";
import * as WorkspacePaths from "../../workspace/WorkspacePaths.ts";
import { runFideMigrations } from "../persistence/FideMigrations.ts";
import * as FideDatabase from "../persistence/FideDatabase.ts";
import * as Pairing from "../../auth/PairingGrantStore.ts";
import * as ServerConfig from "../../config.ts";
import { createDeterministicAttachmentId } from "../../attachmentStore.ts";
import { subscribeOrchestrationV2Thread } from "../../ws.ts";
import * as ApplicationEvents from "../../persistence/OrchestrationEventStore.ts";
import { stockPeer } from "./stockPeer.testkit.ts";
import { importedSessionKeys, T3ImportedSessions } from "./sessionIdentity.ts";
import { countT3Content, importT3, inspectT3, listT3Threads } from "./T3StateImporter.ts";

const at = "2026-12-10T00:00:00.000Z";
const destination = ProjectId.make("existing");
const layerEnrichment = ProjectEnrichmentService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      Layer.succeed(RepositoryIdentityResolver.RepositoryIdentityResolver, {
        resolve: () => Effect.succeed(null),
      }),
      Layer.succeed(ProjectFaviconResolver.ProjectFaviconResolver, {
        invalidate: () => Effect.void,
        resolvePath: () => Effect.succeed(null),
      }),
    ),
  ),
);
const makeLayer = (
  settings?: Parameters<typeof ServerSettingsService.layerTest>[0],
  scratch?: string,
) =>
  Layer.mergeAll(
    RuntimeLayer.layerProjectService,
    RuntimeLayer.layerEventSink,
    EventStore.layer,
    ApplicationEvents.layer,
    ProjectionStore.layer,
    TaskFolders.layer,
  ).pipe(
    Layer.provideMerge(layerEnrichment),
    Layer.provideMerge(WorkspacePaths.layer),
    Layer.provideMerge(scratch ? Persistence.layerConfig : Persistence.layerMemory),
    Layer.provideMerge(ServerSettingsService.layerTest(settings)),
    Layer.provideMerge(secretsLayer),
    Layer.provideMerge(scratch ? FideDatabase.layer : FideDatabase.layerMemory),
    Layer.provideMerge(
      ServerConfig.layerTest(process.cwd(), scratch ?? { prefix: "fide-t3-import-" }),
    ),
    Layer.provideMerge(Layer.merge(NodeCrypto.layer, NodeServices.layer)),
  );
const layer = makeLayer();
const fixture = Effect.gen(function* () {
  const root = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
  const db = yield* Effect.acquireRelease(
    Effect.sync(() => new NodeSqlite.DatabaseSync(root + "/statev2.sqlite")),
    (db) => Effect.sync(() => db.close()),
  );
  db.exec(`
    CREATE TABLE projection_projects(project_id, title, workspace_root, deleted_at);
    CREATE TABLE orchestration_v2_projection_threads(thread_id, project_id, payload_json, deleted_at,fork_run_ids_json);
    CREATE TABLE orchestration_v2_projection_provider_threads(thread_id,driver,provider_instance_id,payload_json);
    CREATE TABLE orchestration_v2_projection_runs(thread_id, status,run_id,ordinal,payload_json,completed_at);
    CREATE TABLE orchestration_v2_projection_run_attempts(run_id,status);
    CREATE TABLE orchestration_v2_projection_turn_items(thread_id, type, ordinal, updated_at, payload_json,turn_item_id INTEGER PRIMARY KEY,run_id);
    INSERT INTO projection_projects VALUES ('p','One','/repo',NULL),('q','Two','/other',NULL);
    INSERT INTO orchestration_v2_projection_threads(thread_id,project_id,payload_json,deleted_at) VALUES ('busy','p','{}',NULL),('other','q','{}',NULL);
    INSERT INTO orchestration_v2_projection_runs(thread_id,status) VALUES ('busy','running');
  `);
  db.prepare("UPDATE projection_projects SET workspace_root=?").run(root);
  const add = (id: string) =>
    db
      .prepare(
        "INSERT INTO orchestration_v2_projection_threads(thread_id,project_id,payload_json,deleted_at) VALUES (?, 'p', ?,NULL)",
      )
      .run(
        id,
        JSON.stringify({
          id,
          projectId: "p",
          title: "Original",
          historyOrigin: "v1_import",
          modelSelection: { instanceId: "codex", model: "gpt-5.4" },
          runtimeMode: "approval-required",
          interactionMode: "default",
          branch: "topic",
          worktreePath: root,
          group: { id: "g", name: "Group" },
          createdAt: at,
          updatedAt: at,
          archivedAt: at,
          settledAt: at,
          pinnedAt: at,
          activeProviderThreadId: "private",
          toolOverrides: {},
          linkOrigin: { sessionId: "private" },
        }),
      );
  add("one");
  db.exec(
    `INSERT INTO orchestration_v2_projection_provider_threads VALUES ('one','codex','codex','{"nativeThreadRef":{"nativeId":"session-one"}}')`,
  );
  const message = (text: string) =>
    db
      .prepare(
        "INSERT INTO orchestration_v2_projection_turn_items VALUES ('one','user_message',(SELECT coalesce(max(ordinal),0)+1 FROM orchestration_v2_projection_turn_items),?,?,NULL,NULL)",
      )
      .run(at, JSON.stringify({ role: "user", text, createdAt: at }));
  message("First question");
  db.prepare(
    "INSERT INTO orchestration_v2_projection_turn_items VALUES ('one','assistant_message',2,?,?,NULL,NULL)",
  ).run(at, JSON.stringify({ text: "Original answer", streaming: false }));
  return { db, add, message, root };
});
const copiedId = (source = "one") =>
  Effect.gen(function* () {
    const { sql } = yield* FideDatabase.FideDatabase;
    const rows = yield* sql<{
      thread_id: ThreadId;
    }>`SELECT thread_id FROM t3_import_threads WHERE source_thread_id = ${source}`;
    expect(rows).toHaveLength(1);
    return rows[0]!.thread_id;
  });
const importFirst = (db: NodeSqlite.DatabaseSync) =>
  Effect.gen(function* () {
    const { summary } = yield* inspectT3(db);
    return yield* importT3(db, { projects: [summary.projects[0]!] });
  });

it.effect("stops the preview inside a long thread without limiting its history", () =>
  Effect.gen(function* () {
    const { db } = yield* fixture;
    db.exec(`WITH RECURSIVE seq(n) AS (SELECT 3 UNION ALL SELECT n+1 FROM seq WHERE n<1200)
    INSERT INTO orchestration_v2_projection_turn_items(thread_id,type,ordinal,updated_at,payload_json)
    SELECT 'one','user_message',n,'2026-12-10T00:00:00.000Z',json_object('text','test') FROM seq`);
    const project = (yield* inspectT3(db)).summary.projects[0]!;
    const counts = yield* countT3Content(db, { projects: [project], threadCount: 1 });
    expect(counts).toMatchObject({ partial: true, plans: 0 });
    expect(counts.messages).toBeLessThanOrEqual(1000);
    // The time budget may expire before the row limit on a busy host. Exercise both independently.
    const preview = (deadline: number) =>
      countVisibleHistory(db, ThreadId.make("one"), DEFAULT_FIDE_T3_IMPORT_CONTENT_OPTIONS, {
        remaining: 1000,
        deadline,
      });
    expect(preview(Number.POSITIVE_INFINITY)).toHaveLength(1000);
    expect(preview(0)).toHaveLength(0);
    expect(readVisibleHistory(db, ThreadId.make("one"))).toHaveLength(1200);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("keeps early alpha copies without provider sessions out of repeat imports", () =>
  Effect.gen(function* () {
    const { db } = yield* fixture;
    const main = yield* SqlClient.SqlClient;
    const { sql } = yield* FideDatabase.FideDatabase;
    db.exec("DELETE FROM orchestration_v2_projection_provider_threads");
    yield* importFirst(db);
    yield* main`UPDATE orchestration_v2_projection_threads SET thread_id='fide:t3:one' WHERE thread_id=${yield* copiedId()}`;
    yield* sql`DELETE FROM t3_import_threads`;
    expect((yield* importFirst(db)).result.projects[0]).toMatchObject({
      alreadyImported: 1,
      imported: 0,
    });
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("refreshes agent session exclusions after a T3 import on the same connection", () =>
  Effect.gen(function* () {
    const { db } = yield* fixture;
    const scans: ReadonlySet<string>[] = [];
    let exclusions: ReadonlySet<string> | undefined;
    const handlers = yield* makeAgentSessionHandlers(
      {
        scan: Effect.gen(function* () {
          scans.push(yield* T3ImportedSessions);
          return { candidates: [], scannedAt: at };
        }),
      },
      {
        importRecentAgentThreads: (_input, keys) => {
          exclusions = keys;
          return Effect.succeed({ importedCount: 0, skippedCount: 0 });
        },
      },
    );
    yield* handlers.scan();
    yield* importFirst(db);
    yield* handlers.importRecentAgentThreads({ projectId: destination });
    yield* handlers.scan();
    const expected = new Set([JSON.stringify(["codex", "codex", "session-one"])]);
    expect(scans).toEqual([new Set(), expected]);
    expect(exclusions).toEqual(expected);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("counts only newly imported threads currently in Settled", () =>
  Effect.gen(function* () {
    const { db, add } = yield* fixture;
    add("two");
    db.exec(
      `UPDATE orchestration_v2_projection_threads SET payload_json=json_set(payload_json,'$.settledOverride','settled') WHERE thread_id='one'`,
    );
    expect((yield* importFirst(db)).result.projects[0]).toMatchObject({ imported: 2, settled: 1 });
    expect((yield* importFirst(db)).result.projects[0]).toMatchObject({ imported: 0, settled: 0 });
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("rolls back the transcript, replay log and positions on a projection failure", () =>
  Effect.gen(function* () {
    const { db } = yield* fixture;
    const main = yield* SqlClient.SqlClient;
    yield* main`CREATE TRIGGER reject_item BEFORE INSERT ON orchestration_v2_projection_turn_items
    BEGIN SELECT RAISE(ABORT,'forced failure'); END`;
    yield* Effect.flip(importFirst(db));
    expect(
      yield* main`SELECT sequence FROM orchestration_events WHERE aggregate_kind='thread'`,
    ).toHaveLength(0);
    expect(yield* main`SELECT thread_id FROM orchestration_v2_turn_item_positions`).toHaveLength(0);
    expect(yield* main`SELECT thread_id FROM orchestration_v2_projection_threads`).toHaveLength(0);
    yield* main`DROP TRIGGER reject_item`;
    yield* importFirst(db);
    const rows =
      yield* main`SELECT stream_version FROM orchestration_events WHERE stream_id='one' ORDER BY sequence`;
    expect(rows.map((r) => r.stream_version)).toEqual([0]);
    expect(
      yield* main`SELECT ordinal FROM orchestration_v2_turn_item_positions ORDER BY ordinal`,
    ).toEqual([{ ordinal: 1 }, { ordinal: 2 }]);
    expect(
      yield* main`SELECT message_id FROM orchestration_v2_projection_messages WHERE COALESCE(search_text,json_extract(payload_json,'$.text')) LIKE '%question%'`,
    ).toHaveLength(1);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("rechecks selected threads between commits and never copies newly active work", () =>
  Effect.gen(function* () {
    const { db, add } = yield* fixture;
    add("two");
    const project = (yield* inspectT3(db)).summary.projects[0]!;
    const failure = yield* Effect.flip(
      importT3(db, { projects: [project] }, undefined, undefined, undefined, {
        check: Effect.void,
        report: (event) =>
          Effect.sync(() => {
            if (event.type === "progress")
              db.exec(
                "INSERT INTO orchestration_v2_projection_runs(thread_id,status) VALUES ('two','running')",
              );
          }),
      }),
    );
    expect(failure._tag).toBe("T3ReadError");
    const main = yield* SqlClient.SqlClient;
    expect(yield* main`SELECT thread_id FROM orchestration_v2_projection_threads`).toEqual([
      { thread_id: "one" },
    ]);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("recovers a separate copy interrupted on either side of the history commit", () =>
  Effect.gen(function* () {
    const { db } = yield* fixture;
    yield* importFirst(db);
    const main = yield* SqlClient.SqlClient;
    const { sql } = yield* FideDatabase.FideDatabase;
    yield* main`UPDATE orchestration_v2_projection_threads SET deleted_at='now' WHERE thread_id='one'`;
    const options = { includeDeleted: true };
    const project = (yield* inspectT3(db, options)).summary.projects[0]!;
    yield* sql`INSERT INTO t3_import_origins(thread_id,source_thread_id) VALUES ('reserved','one')`;
    yield* sql`CREATE TRIGGER reject_checkpoint BEFORE UPDATE ON t3_import_threads WHEN NEW.thread_id='reserved' BEGIN SELECT RAISE(ABORT,'forced failure'); END`;
    yield* Effect.flip(importT3(db, { projects: [project], ...options }));
    expect(yield* copiedId()).toBe("one");
    yield* sql`DROP TRIGGER reject_checkpoint`;
    yield* importT3(db, { projects: [project], ...options, continuing: true });
    expect(yield* copiedId()).toBe("reserved");
    expect(
      yield* main`SELECT thread_id FROM orchestration_v2_projection_threads WHERE deleted_at IS NULL`,
    ).toEqual([{ thread_id: "reserved" }]);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("concurrent imports copy a selected thread once and append later T3 messages once", () =>
  Effect.gen(function* () {
    const { db, add, message, root } = yield* fixture;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const run = importFirst(db);
    const review = (yield* inspectT3(db)).summary.projects[0]!;
    const confirm = importT3(db, { projects: [review] }).pipe(
      Effect.map((r) => r.result.projects[0]?.imported),
      Effect.catchTags({ T3ReadError: (error) => Effect.succeed(error.message) }),
    );
    const results = yield* Effect.all([confirm, confirm], { concurrency: 2 });
    expect(results).toContain(1);
    expect(results).toContain(
      "The selected T3 projects changed. Rescan and select projects again.",
    );
    expect(yield* importedSessionKeys).toEqual(
      new Set([JSON.stringify(["codex", "codex", "session-one"])]),
    );
    const { sql } = yield* FideDatabase.FideDatabase;
    yield* sql`UPDATE t3_import_threads SET source_revision=NULL`;
    expect((yield* run).result.projects[0]?.imported).toBe(0);
    expect(
      yield* sql`SELECT thread_id FROM t3_import_threads WHERE source_revision IS NULL`,
    ).toHaveLength(0);
    message("Later T3 turn");
    add("two");
    const next = yield* run;
    expect(next.result.projects).toEqual([
      {
        sourceProjectId: "p",
        active: 1,
        alreadyImported: 0,
        imported: 2,
        upToDate: 0,
        settled: 0,
        unreadable: 0,
        ambiguous: 0,
        unavailable: 0,
      },
    ]);
    const project = Option.getOrThrow(yield* (yield* ProjectService).getByWorkspaceRoot(root));
    const projection = yield* projections.getThreadProjection(yield* copiedId());
    expect(projection.thread).toMatchObject({
      projectId: project.id,
      historyOrigin: "v1_import",
      activeProviderThreadId: null,
      title: "Original",
      branch: "topic",
      worktreePath: root,
      group: { id: "g", name: "Group" },
    });
    expect(projection.thread.pinnedAt).toBeTruthy();
    expect(projection.thread.archivedAt).toBeTruthy();
    expect(projection.thread.settledAt).toBeTruthy();
    expect(projection.thread.linkOrigin).toBeUndefined();
    expect(projection.thread.toolOverrides).toBeUndefined();
    expect(projection.messages.map((m) => [m.text, m.runId])).toEqual([
      ["First question", null],
      ["Original answer", null],
      ["Later T3 turn", null],
    ]);
    expect((yield* run).result.projects[0]?.imported).toBe(0);
    expect((yield* inspectT3(db)).summary.projects.map((p) => p.eligible)).toEqual([0, 1]);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect(
  "recreates the destination for new threads without replaying a deleted project receipt",
  () =>
    Effect.gen(function* () {
      const { db, add } = yield* fixture;
      const service = yield* ProjectService;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      yield* importFirst(db);
      const old = (yield* projections.getThreadProjection(yield* copiedId())).thread.projectId;
      yield* service.delete({
        commandId: CommandId.make("delete-project"),
        projectId: old,
        force: true,
      });
      add("later");
      expect((yield* inspectT3(db)).summary.projects[0]?.deleted).toBe(1);
      expect((yield* importFirst(db)).result.projects[0]).toMatchObject({
        imported: 1,
        alreadyImported: 0,
      });
      const next = (yield* projections.getThreadProjection(yield* copiedId("later"))).thread;
      expect(next.projectId).not.toBe(old);
    }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect.each(["new", "legacy", "filtered"] as const)(
  "copies files and inert plan and tool history in order (restore: %s)",
  (restore) =>
    Effect.gen(function* () {
      const { db, root, message, add: addThread } = yield* fixture;
      const fs = yield* FileSystem.FileSystem;
      const destination = root + "/copies";
      yield* fs.makeDirectory(destination);
      yield* fs.makeDirectory(root + "/attachments");
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      if (restore === "legacy") {
        yield* importFirst(db);
        const { sql } = yield* FideDatabase.FideDatabase;
        yield* sql`UPDATE t3_import_threads SET source_revision=NULL`;
      }
      let before =
        restore === "legacy" ? yield* projections.getThreadProjection(yield* copiedId()) : null;
      addThread("unaffected");
      yield* fs.writeFileString(root + "/attachments/good.txt", "good");
      db.exec(`UPDATE orchestration_v2_projection_turn_items SET payload_json = json_set(payload_json,'$.attachments',
      json('[{"id":"example","type":"file","name":"example.txt","mimeType":"text/plain","sizeBytes":4},
      {"id":"good","type":"file","name":"good.txt","mimeType":"text/plain","sizeBytes":4}]')) WHERE ordinal=1`);
      const add = db.prepare(
        "INSERT INTO orchestration_v2_projection_turn_items VALUES ('one',?,?,?,?,NULL,NULL)",
      );
      for (const [index, extra] of [
        { type: "proposed_plan", markdown: "The plan", planId: "plan", streaming: false },
        {
          type: "todo_list",
          planId: "steps",
          steps: [{ id: "one", text: "Test", status: "completed" }],
        },
        { type: "command_execution", input: "example", output: "result" },
        { type: "dynamic_tool", toolName: "example", input: {}, output: { ok: true } },
        { type: "file_change", fileName: "a.ts", diffStr: "+one" },
        {
          type: "file_search",
          pattern: "*.ts",
          results: [{ fileName: "a.ts", line: 3, preview: "const value = 1" }],
        },
        {
          type: "web_search",
          patterns: ["Effect streams"],
          results: [{ title: "Streams", url: "https://example.com/streams", snippet: "A guide" }],
        },
        { type: "approval_request" },
      ].entries()) {
        add.run(
          extra.type,
          index + 3,
          at,
          JSON.stringify({
            ...extra,
            id: "item" + index,
            threadId: "one",
            runId: null,
            nodeId: null,
            parentItemId: null,
            providerThreadId: "private",
            providerTurnId: null,
            nativeItemRef: null,
            ordinal: index + 3,
            title: null,
            status: "completed",
            startedAt: at,
            completedAt: at,
            updatedAt: at,
          }),
        );
      }
      const project = (yield* inspectT3(db)).summary.projects[0]!;
      expect(
        yield* countT3Content(db, {
          threadCount: 1,
          projects: [{ ...project, includeThreadIds: [ThreadId.make("one")] }],
        }),
      ).toEqual({
        partial: false,
        messages: 2,
        attachments: 2,
        plans: 2,
        toolHistory: 4,
        fileChanges: 1,
      });
      expect(project.restorable).toBe(restore === "legacy" ? 1 : 0);
      if (restore === "filtered") {
        const selection = {
          projects: [{ ...project, includeThreadIds: [ThreadId.make("one")] }],
          content: { attachments: false, plans: false, toolHistory: false, fileChanges: false },
        } as const;
        expect(yield* countT3Content(db, { ...selection, threadCount: 1 })).toEqual({
          partial: false,
          messages: 2,
          attachments: 0,
          plans: 0,
          toolHistory: 0,
          fileChanges: 0,
        });
        yield* importT3(db, selection, undefined, destination);
        before = yield* projections.getThreadProjection(yield* copiedId());
        expect(before.turnItems.map((item) => item.type)).toEqual([
          "user_message",
          "assistant_message",
        ]);
        expect(before.messages[0]?.attachments).toEqual([]);
        expect(
          (yield* importT3(
            db,
            {
              ...selection,
              projects: [
                {
                  ...selection.projects[0],
                  revision: (yield* inspectT3(db, selection)).summary.projects[0]!.revision,
                },
              ],
            },
            undefined,
            destination,
          )).result.projects[0],
        ).toMatchObject({ imported: 0, upToDate: 0, unreadable: 0 });
        expect((yield* inspectT3(db)).summary.projects[0]?.updated).toBe(1);
        expect(yield* fs.readDirectory(destination)).toEqual([]);
        const tools = { ...selection, content: { ...selection.content, toolHistory: true } };
        yield* importT3(db, tools);
        const withTools = yield* projections.getThreadProjection(yield* copiedId());
        expect(withTools.turnItems.map((item) => item.type)).toEqual([
          "user_message",
          "assistant_message",
          "command_execution",
          "dynamic_tool",
          "file_search",
          "web_search",
        ]);
        yield* importT3(db, { ...selection, content: { ...selection.content, plans: true } });
        expect(
          (yield* importT3(db, {
            ...tools,
            projects: [
              {
                ...tools.projects[0],
                revision: (yield* inspectT3(db, tools)).summary.projects[0]!.revision,
              },
            ],
          })).result.projects[0],
        ).toMatchObject({
          imported: 0,
          upToDate: 0,
          unreadable: 0,
        });
        expect(
          (yield* projections.getThreadProjection(yield* copiedId())).turnItems.map(
            (item) => item.type,
          ),
        ).toEqual([
          "user_message",
          "assistant_message",
          "proposed_plan",
          "todo_list",
          "command_execution",
          "dynamic_tool",
          "file_search",
          "web_search",
        ]);
      }
      const partial = yield* importT3(db, { projects: [project] }, undefined, destination);
      expect(partial.result.projects[0]).toMatchObject({ unreadable: 0, imported: 2 });
      expect(partial.result.missingAttachments).toEqual([
        { threadTitle: "Original", fileName: "example.txt" },
      ]);
      expect(partial.result.remainingThreads).toEqual([]);
      const firstCopy = yield* projections.getThreadProjection(yield* copiedId());
      expect(firstCopy.messages).toHaveLength(2);
      expect(firstCopy.turnItems).toHaveLength(9);
      expect(firstCopy.messages[0]?.attachments).toMatchObject([{ name: "good.txt" }]);
      expect((yield* inspectT3(db)).summary.projects[0]?.restorable).toBe(1);
      yield* fs.writeFileString(root + "/attachments/example.txt", "truncated");
      const retry = yield* importT3(
        db,
        { projects: [(yield* inspectT3(db)).summary.projects[0]!] },
        undefined,
        destination,
      );
      expect(retry.result.projects[0]).toMatchObject({ imported: 0, upToDate: 1 });
      expect(retry.result.missingAttachments).toEqual(partial.result.missingAttachments);
      expect(yield* fs.readDirectory(destination)).toHaveLength(1);
      yield* fs.writeFileString(root + "/attachments/example.txt", "data");
      const result = yield* importT3(
        db,
        { projects: [(yield* inspectT3(db)).summary.projects[0]!] },
        undefined,
        destination,
      );
      expect(result.result.projects[0]?.imported).toBe(1);
      const id = yield* copiedId();
      const copy = yield* projections.getThreadProjection(id);
      if (before) {
        expect(copy.messages.map((m) => m.id)).toEqual(before.messages.map((m) => m.id));
        expect(copy.turnItems.slice(0, 2).map((m) => m.id)).toEqual(
          before.turnItems.map((m) => m.id),
        );
      }
      expect(copy.turnItems.map((item) => item.type)).toEqual([
        "user_message",
        "assistant_message",
        "proposed_plan",
        "todo_list",
        "command_execution",
        "dynamic_tool",
        "file_change",
        "file_search",
        "web_search",
      ]);
      expect(copy.turnItems.every((item) => item.providerThreadId === null)).toBe(true);
      expect(copy.messages[0]?.attachments).toHaveLength(2);
      expect(copy.messages[0]?.attachments[0]).toEqual(firstCopy.messages[0]?.attachments[0]);
      const file = copy.messages[0]?.attachments[1];
      expect(file?.id).toBe(createDeterministicAttachmentId(id, "t3-import:example", ".txt"));
      expect(file?.id).toMatch(new RegExp(`^${id}-[0-9a-f-]{36}-txt$`));
      expect(yield* fs.readFileString(destination + "/" + file?.id + ".txt")).toBe("data");
      expect((yield* importFirst(db)).result.projects[0]?.imported).toBe(0);
      expect(yield* fs.readDirectory(destination)).toHaveLength(2);
      if (restore === "new") {
        db.exec(`UPDATE orchestration_v2_projection_turn_items SET payload_json=json_set(payload_json,'$.markdown','Replaced') WHERE type='proposed_plan';
       UPDATE orchestration_v2_projection_turn_items SET payload_json=json_set(payload_json,'$.output','finished') WHERE type='command_execution';
       UPDATE orchestration_v2_projection_turn_items SET payload_json=json_set(payload_json,'$.diffStr','+two') WHERE type='file_change';
       UPDATE orchestration_v2_projection_threads SET payload_json=json_set(payload_json,'$.updatedAt','2026-12-11T00:00:00Z') WHERE thread_id='one'`);
        expect((yield* importFirst(db)).result.projects[0]?.imported).toBe(1);
        const refreshed = yield* projections.getThreadProjection(id);
        expect(refreshed.turnItems.map((t) => t.id)).toEqual(copy.turnItems.map((t) => t.id));
        expect(refreshed.plans.find((p) => p.kind === "proposed_plan")).toMatchObject({
          markdown: "Replaced",
        });
        expect(refreshed.turnItems[2]).toMatchObject({ markdown: "Replaced" });
        expect(refreshed.turnItems[4]).toMatchObject({ output: "finished" });
        expect(refreshed.turnItems[6]).toMatchObject({ diffStr: "+two" });
        expect(refreshed.turnItems.slice(7)).toEqual(copy.turnItems.slice(7));
        // Force a full comparison even though all content, including both searches, is unchanged.
        db.exec(
          "UPDATE orchestration_v2_projection_threads SET payload_json=json_set(payload_json,'$.updatedAt','2026-12-12T00:00:00Z') WHERE thread_id='one'",
        );
        expect((yield* importFirst(db)).result.projects[0]?.upToDate).toBe(1);
      }
      message("Another question");
      expect((yield* importFirst(db)).result.projects[0]?.imported).toBe(1);
      expect(yield* copiedId()).toBe(id);
      expect((yield* projections.getThreadProjection(id)).turnItems).toHaveLength(10);
    }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("matches older message-only copies without duplicating history", () =>
  Effect.gen(function* () {
    const { db, message } = yield* fixture;
    const { sql } = yield* FideDatabase.FideDatabase;
    yield* importFirst(db);
    const id = yield* copiedId();
    yield* sql`UPDATE t3_import_threads SET source_revision=NULL`;
    db.prepare(
      "INSERT INTO orchestration_v2_projection_turn_items VALUES ('one','command_execution',1,?,?,NULL,NULL)",
    ).run(
      at,
      JSON.stringify({
        type: "command_execution",
        input: "earlier",
        id: "cmd",
        threadId: "one",
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        title: null,
        status: "completed",
        startedAt: at,
        completedAt: at,
        updatedAt: at,
      }),
    );
    message("Also new");
    expect((yield* inspectT3(db)).summary.projects[0]).toMatchObject({
      restorable: 1,
      eligible: 1,
      updated: 0,
    });
    yield* importFirst(db);
    expect((yield* inspectT3(db)).summary.projects[0]?.eligible).toBe(0);
    const restored = yield* (yield* ProjectionStore.ProjectionStoreV2).getThreadProjection(id);
    expect(restored.turnItems.map((m) => m.type)).toEqual([
      "user_message",
      "command_execution",
      "assistant_message",
      "user_message",
    ]);
    message("Next");
    expect((yield* inspectT3(db)).summary.projects[0]?.updated).toBe(1);
    yield* importFirst(db);
    expect(yield* copiedId()).toBe(id);
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    expect((yield* projections.getThreadProjection(id)).messages.map((m) => m.text)).toEqual([
      "First question",
      "Original answer",
      "Also new",
      "Next",
    ]);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("rejects a stale selection before creating threads", () =>
  Effect.gen(function* () {
    const { db, add } = yield* fixture;
    const reviewed = (yield* inspectT3(db)).summary.projects[0]!;
    add("unreviewed");
    const failure = yield* Effect.flip(importT3(db, { projects: [reviewed] }));
    expect(failure._tag).toBe("T3ReadError");
    expect((yield* inspectT3(db)).summary.projects[0]?.eligible).toBe(2);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect(
  "matches an earlier raw import by driver, instance and native ID and flags partial matches",
  () =>
    Effect.gen(function* () {
      const { db } = yield* fixture;
      const sql = yield* SqlClient.SqlClient;
      yield* importFirst(db);
      yield* sql`UPDATE orchestration_v2_projection_threads SET thread_id='import:codex:session-one' WHERE thread_id=${yield* copiedId()}`;
      yield* sql`INSERT INTO orchestration_v2_projection_provider_threads
      (provider_thread_id,thread_id,provider,driver,provider_instance_id,status,updated_at,payload_json)
      VALUES ('pt','import:codex:session-one','codex','codex','other','idle','now','{"nativeThreadRef":{"nativeId":"session-one"}}')`;
      expect((yield* inspectT3(db)).summary.projects[0]?.eligible).toBe(1);
      yield* sql`UPDATE orchestration_v2_projection_provider_threads SET provider_instance_id='codex'`;
      expect((yield* inspectT3(db)).summary.projects[0]?.alreadyImported).toBe(1);
      db.exec(
        `INSERT INTO orchestration_v2_projection_provider_threads VALUES ('one','pi','pi','{"nativeThreadRef":{"nativeId":"two"}}')`,
      );
      expect((yield* inspectT3(db)).summary.projects[0]?.ambiguous).toBe(1);
    }).pipe(Effect.scoped, Effect.provide(layer)),
);

const replayLayer = (turns: Ref.Ref<ReadonlyArray<CapturedTurn>>) =>
  layerWithRegistry(
    {
      name: "t3-import",
      runtimePolicyOverride: {
        cwd: process.cwd(),
        approvalPolicy: "never",
        sandboxPolicy: {
          type: "readOnly",
          access: { type: "fullAccess" },
          networkAccess: false,
        },
      },
    },
    Registry.layerSingle(
      makeCapturingCodexAdapter(turns, {
        response: "Fixture reply",
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
      }),
    ),
    { databaseLayer: Persistence.layerMemory },
  );

it.live("sends a fresh snapshot on live and resumed subscriptions across a rewind", () =>
  Effect.gen(function* () {
    const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
    yield* Effect.gen(function* () {
      const { db } = yield* fixture;
      yield* importFirst(db);
      const threadId = yield* copiedId();
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const before = yield* store.getThreadSnapshot(threadId);
      const input = { threadId, afterSequence: before.snapshotSequence };
      const live = yield* subscribeOrchestrationV2Thread(input);
      db.exec(
        "DELETE FROM orchestration_v2_projection_turn_items WHERE thread_id='one' AND ordinal=2",
      );
      yield* importFirst(db);
      const resumed = yield* subscribeOrchestrationV2Thread({
        ...input,
        acceptBoundedSnapshot: true,
      });
      for (const stream of [live, resumed]) {
        const first = yield* Stream.runHead(stream);
        if (first._tag === "None") throw new Error("Missing rewind frame");
        const frame = stockPeer ? stockPeer.streamItem(first.value) : first.value;
        expect(frame.kind).toBe("snapshot");
        if (frame.kind !== "snapshot") throw new Error("Expected snapshot");
        expect(frame.snapshotSequence).toBeGreaterThan(before.snapshotSequence);
        expect(frame.projection.messages.map((m) => m.text)).toEqual(["First question"]);
      }
    }).pipe(Effect.scoped, Effect.provide(Layer.merge(layer, replayLayer(turns))));
  }),
);
it.live(
  "the first Fide turn receives only the copied history and the second reuses its fresh session",
  () =>
    Effect.gen(function* () {
      const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };
      const replay = replayLayer(turns);
      yield* Effect.gen(function* () {
        const { db, message, root } = yield* fixture;
        db.exec(
          `UPDATE orchestration_v2_projection_threads SET payload_json=json_set(payload_json,'$.archivedAt',null,'$.worktreePath',null,'$.branch',null) WHERE thread_id='one'`,
        );
        yield* importFirst(db);

        const orchestrator = yield* OrchestratorV2;
        const worker = yield* OrchestrationEffectWorkerV2;
        const threadId = yield* copiedId();
        const projections = yield* ProjectionStore.ProjectionStoreV2;
        const listed = (yield* projections.getShellSnapshot()).threads.find(
          (t) => t.id === threadId,
        );
        expect(listed?.id).toBe(threadId);
        if (listed && stockPeer) expect(stockPeer.thread(listed).id).toBe(threadId);
        for (const ordinal of [1, 2]) {
          const command = {
            type: "message.dispatch",
            commandId: CommandId.make("test:" + ordinal),
            threadId,
            messageId: MessageId.make("reply:" + ordinal),
            createdBy: "user",
            creationSource: "web",
            text: "Continue " + ordinal,
            attachments: [],
            modelSelection,
            dispatchMode: { type: "start_immediately" },
          } as const;
          yield* orchestrator.dispatch(stockPeer ? stockPeer.command(command) : command);
          yield* orchestrator.streamStoredEvents.pipe(
            Stream.filter(
              ({ event }) =>
                event.type === "run.updated" &&
                event.payload.ordinal === ordinal &&
                (event.payload.status === "completed" || event.payload.status === "failed"),
            ),
            Stream.runHead,
          );
          yield* worker.drain();
        }
        const reply = (yield* projections.getThreadProjection(threadId)).turnItems.findLast(
          (item) => item.type === "assistant_message",
        );
        expect(reply?.text).toBe("Fixture reply");
        if (reply && stockPeer)
          expect(stockPeer.message(reply)).toMatchObject({
            type: "assistant_message",
            text: "Fixture reply",
          });
        const unchanged = (yield* inspectT3(db, { copyContinued: true })).summary.projects[0]!;
        expect(unchanged).toMatchObject({ continued: 0, eligible: 0, alreadyImported: 1 });
        const sent = yield* Ref.get(turns);
        expect(sent).toHaveLength(2);
        expect(sent[0]?.text).toContain("First question");
        expect(sent[0]?.text).toContain("Original answer");
        expect(sent[0]?.text).not.toContain("Later T3 turn");
        expect(sent[1]?.text).not.toContain("First question");
        expect(sent[1]?.providerThreadId).toEqual(sent[0]?.providerThreadId);
        db.exec(`UPDATE orchestration_v2_projection_turn_items SET payload_json=json_set(payload_json,'$.attachments',
          json('[{"id":"example","type":"file","name":"example.txt","mimeType":"text/plain","sizeBytes":4}]')) WHERE ordinal=1;
          UPDATE orchestration_v2_projection_threads SET payload_json=json_set(payload_json,'$.updatedAt','2026-12-01T00:00:00Z') WHERE thread_id='one'`);

        const fs = yield* FileSystem.FileSystem;
        yield* fs.makeDirectory(root + "/attachments");
        yield* fs.makeDirectory(root + "/copies");
        yield* fs.writeFileString(root + "/attachments/example.txt", "data");
        const project = (yield* inspectT3(db)).summary.projects[0]!;
        expect(project).toMatchObject({ continued: 1, eligible: 0 });
        const original = yield* projections.getThreadProjection(threadId);
        expect((yield* importFirst(db)).result.projects[0]?.imported).toBe(0);
        expect((yield* projections.getThreadProjection(threadId)).messages).toEqual(
          original.messages,
        );
        expect(original.messages[0]?.attachments).toHaveLength(0);
        expect(yield* copiedId()).toBe(threadId);
        message("Later T3 turn");
        expect((yield* importFirst(db)).result.projects[0]?.imported).toBe(0);
        const options = { copyContinued: true };
        const explicit = (yield* inspectT3(db, options)).summary.projects[0]!;
        expect(explicit.eligible).toBe(1);
        yield* importT3(db, { projects: [explicit], ...options }, undefined, root + "/copies");
        const branch = yield* copiedId();
        expect(branch).not.toBe(threadId);
        expect(
          (yield* projections.getThreadProjection(branch)).messages[0]?.attachments,
        ).toHaveLength(1);
        expect(
          (yield* projections.getThreadProjection(branch)).messages.map((m) => m.text),
        ).toEqual(["First question", "Original answer", "Later T3 turn"]);
        expect(
          (yield* projections.getThreadProjection(threadId)).messages.some(
            (m) => m.text === "Later T3 turn",
          ),
        ).toBe(false);
        const { sql } = yield* FideDatabase.FideDatabase;
        const origins = yield* sql<{
          thread_id: ThreadId;
        }>`SELECT thread_id FROM t3_import_origins WHERE source_thread_id='one'`;
        expect(origins.map((r) => r.thread_id).sort()).toEqual([threadId, branch].sort());
        const associations = yield* sql<{
          thread_id: ThreadId;
        }>`SELECT thread_id FROM t3_import_sessions WHERE native_id='session-one'`;
        expect(associations.map((r) => r.thread_id).sort()).toEqual([threadId, branch].sort());
        message("Follow the T3 branch");
        expect((yield* importFirst(db)).result.projects[0]?.imported).toBe(1);
        expect(yield* copiedId()).toBe(branch);
        expect((yield* projections.getThreadProjection(branch)).messages.at(-1)?.text).toBe(
          "Follow the T3 branch",
        );
        expect((yield* importFirst(db)).result.projects[0]?.imported).toBe(0);
      }).pipe(Effect.scoped, Effect.provide(Layer.merge(layer, replay)));
    }),
);

it.effect("uses a disposable one-time grant for direct pairing", () =>
  Effect.gen(function* () {
    const store = yield* Pairing.PairingGrantStore;
    const { credential } = yield* store.issueOneTimeToken();
    stockPeer?.pairing(credential);
    expect((yield* store.consume(credential)).method).toBe("one-time-token");
    yield* Effect.flip(store.consume(credential));
  }).pipe(
    Effect.provide(
      Pairing.layer.pipe(
        Layer.provide(Persistence.layerMemory),
        Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "fide-t3-pair-" })),
        Layer.provide(Layer.merge(NodeCrypto.layer, NodeServices.layer)),
      ),
    ),
  ),
);

it.effect("follows nested forks at their run boundaries and keeps delivered cancellations", () =>
  Effect.gen(function* () {
    const { db, add } = yield* fixture;
    add("child");
    add("leaf");
    db.exec(`
 UPDATE orchestration_v2_projection_threads SET payload_json=json_set(payload_json,'$.forkedFrom',json('{"type":"run","threadId":"one","runId":"end"}')) WHERE thread_id='child';
 UPDATE orchestration_v2_projection_threads SET payload_json=json_set(payload_json,'$.forkedFrom',json('{"type":"run","threadId":"child","runId":"middle"}')) WHERE thread_id='leaf';
 INSERT INTO orchestration_v2_projection_runs VALUES
 ('one','rolled_back','before',1,'{}','2026-12-09T00:00:00Z'),
 ('one','rolled_back','after',2,'{}','2026-12-11T00:00:00Z'),
 ('one','completed','end',3,'{}',NULL),
 ('one','completed','later',4,'{}',NULL),
 ('child','completed','middle',1,'{}',NULL),
 ('child','completed','future',2,'{}',NULL),
 ('leaf','cancelled','undelivered',1,'{}',NULL),
 ('leaf','cancelled','delivered',2,'{"startedAt":"2026-12-11T00:00:00Z"}',NULL),
 ('leaf','queued','queued',3,'{}',NULL),
 ('leaf','rolled_back','rewound',4,'{}','2026-12-11T00:00:00Z');
 INSERT INTO orchestration_v2_projection_turn_items(thread_id,type,ordinal,updated_at,payload_json,run_id)
 SELECT thread_id,'user_message',ordinal+3,'2026-12-11T00:00:00Z',json_object('text',run_id,'inputIntent','queued_turn'),run_id
 FROM orchestration_v2_projection_runs WHERE run_id IS NOT NULL;
 `);
    expect(readVisibleHistory(db, ThreadId.make("leaf")).map((m) => m.text)).toEqual([
      "First question",
      "Original answer",
      "after",
      "end",
      "middle",
      "delivered",
    ]);
    db.exec(
      "UPDATE orchestration_v2_projection_threads SET fork_run_ids_json=json_array('end') WHERE thread_id='child'",
    );
    expect(readVisibleHistory(db, ThreadId.make("leaf")).map((m) => m.text)).toEqual([
      "First question",
      "Original answer",
      "end",
      "middle",
      "delivered",
    ]);
    db.exec(
      "UPDATE orchestration_v2_projection_threads SET payload_json=json_set(payload_json,'$.forkedFrom.threadId','leaf','$.forkedFrom.runId','delivered') WHERE thread_id='child'",
    );
    expect(() => readVisibleHistory(db, ThreadId.make("leaf"))).toThrow("Cyclic");
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect(
  "skips missing roots and worktrees, recovers reservations and respects deleted copies",
  () =>
    Effect.gen(function* () {
      const { db, root, add } = yield* fixture;
      const { sql } = yield* FideDatabase.FideDatabase;
      const reserved = "43d155aa-4006-4069-bac3-76d8da19d6b7";
      yield* sql`INSERT INTO t3_import_threads(source_thread_id,thread_id) VALUES ('one',${reserved})`;
      yield* sql`INSERT INTO t3_import_sessions VALUES ('codex','codex','stale',${reserved})`;
      expect((yield* importedSessionKeys).size).toBe(0);
      add("missing");
      db.prepare("UPDATE projection_projects SET workspace_root=? WHERE project_id='q'").run(
        root + "/gone",
      );
      db.prepare(
        "UPDATE orchestration_v2_projection_threads SET payload_json=json_set(payload_json,'$.worktreePath',?) WHERE thread_id='missing'",
      ).run(root + "/gone-tree");
      const { summary } = yield* inspectT3(db);
      const result = yield* importT3(db, {
        projects: [summary.projects[0]!, summary.projects[1]!],
      });
      expect(result.result.projects.map((p) => [p.imported, p.unavailable])).toEqual([
        [1, 1],
        [0, 1],
      ]);
      const main = yield* SqlClient.SqlClient;
      expect(yield* copiedId()).toBe(reserved);
      expect(yield* importedSessionKeys).toEqual(
        new Set([JSON.stringify(["codex", "codex", "session-one"])]),
      );
      yield* main`UPDATE orchestration_v2_projection_threads SET deleted_at='now' WHERE thread_id=${yield* copiedId()}`;
      expect((yield* importedSessionKeys).size).toBe(1);
      expect((yield* inspectT3(db)).summary.projects[0]).toMatchObject({
        eligible: 0,
        deleted: 1,
        missingPaths: [root + "/gone-tree"],
      });
      const options = { includeDeleted: true };
      const project = (yield* inspectT3(db, options)).summary.projects[0]!;
      expect(project).toMatchObject({ deleted: 1, eligible: 1 });
      expect(
        (yield* importT3(db, { projects: [project], ...options })).result.projects[0]?.imported,
      ).toBe(1);
      expect(yield* copiedId()).not.toBe(reserved);
      expect((yield* importFirst(db)).result.projects[0]?.imported).toBe(0);
    }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("diagnoses the old destination schema and rescans after repairing it", () =>
  Effect.gen(function* () {
    const { db } = yield* fixture;
    const { sql } = yield* FideDatabase.FideDatabase;
    const handlers = yield* makeT3ImportHandlers(
      { isLoopback: true, session: { subject: "one-time-token", proofKeyThumbprint: "key" } },
      () => Effect.succeed(db),
    );
    const scan = handlers[WS_METHODS.fideT3ImportScan];
    yield* sql`DELETE FROM fide_migrations WHERE migration_id=5`;
    yield* sql`DROP TABLE t3_import_origins`;
    yield* sql`DROP TABLE t3_import_destinations`;
    yield* sql`ALTER TABLE t3_import_threads DROP COLUMN source_revision`;
    const error = yield* Effect.flip(scan({}));
    expect(error.message).toContain("Database operation failed");
    expect(error.message).not.toContain("source_revision");
    yield* runFideMigrations.pipe(Effect.provideService(SqlClient.SqlClient, sql));
    expect((yield* scan({}))?.projects.length).toBeGreaterThan(0);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect.each(["already on", "already off", "settings only", "revoked"] as const)(
  "checks the shared owner and closes each direct read for %s",
  (mode) =>
    Effect.gen(function* () {
      const secrets = yield* ServerSecretStore;
      const settings = yield* ServerSettingsService;
      let opens = 0,
        closed = 0;
      const { db, root } = yield* fixture;
      if (mode === "settings only")
        yield* (yield* FileSystem.FileSystem).writeFileString(
          root + "/settings.json",
          JSON.stringify({ providerInstances: { work: { driver: "codex" } } }),
        );
      const open = () =>
        Effect.gen(function* () {
          opens++;
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              closed++;
            }),
          );
          return db;
        });
      const identify = (callerUserId: string) =>
        recordPairingIdentity(secrets, {
          linkUserId: "workspace_fixture",
          ownerUserId: "owner",
          callerUserId,
          proofKeyThumbprint: "key",
        });
      const handlers = yield* makeT3ImportHandlers(
        { isLoopback: false, session: { subject: "one-time-token", proofKeyThumbprint: "key" } },
        open,
      );
      const scan = handlers[WS_METHODS.fideT3ImportScan];
      const run = (input: Parameters<(typeof handlers)[typeof WS_METHODS.fideT3ImportRun]>[0]) =>
        handlers[WS_METHODS.fideT3ImportRun](input).pipe(
          Stream.runLast,
          Effect.map((last) => {
            const event = Option.getOrThrow(last);
            if (event.type !== "complete") throw new Error("Import did not finish");
            return event.result;
          }),
        );
      const list = handlers[WS_METHODS.fideT3ImportListThreads];
      const listInput = { sourceProjectId: ProjectId.make("p") };
      yield* identify("other");
      expect(
        (yield* Effect.flip(
          handlers[WS_METHODS.fideT3ImportCounts]({
            threadCount: 1,
            projects: [{ ...listInput, revision: "review" }],
          }),
        )).message,
      ).toContain("owner");
      expect((yield* Effect.flip(list(listInput))).message).toContain("owner");
      expect((yield* Effect.flip(scan({}))).message).toContain("owner");
      expect(opens).toBe(0);
      yield* identify("owner");
      const result = yield* scan({ includeThreadIndex: true });
      expect(result && "threadIndex" in result && result.threadIndex).toMatchObject([
        {
          sourceProjectId: "p",
          sourceThreadId: "one",
          title: "Original",
          groupName: "Group",
          status: "new",
        },
        { sourceProjectId: "q", sourceThreadId: "other", groupName: null, status: "new" },
      ]);
      expect(closed).toBe(1);
      if (!result) throw new Error("Missing scan");
      if (mode === "settings only") {
        expect((yield* list(listInput)).total).toBe(1);
        const response = yield* run({
          projects: [],
          settings: { revision: result.settings!.revision, providerIds: ["work"], serverIds: [] },
        });
        expect(response).toEqual({
          projects: [],
          importedProviders: 1,
          importedServers: 0,
          remainingThreads: [],
          missingAttachments: [],
          skippedSettings: [],
        });
        const saved = yield* settings.getSettings;
        expect(saved.threadGroupsEnabled).toBe(false);
        expect(saved.providerInstances[ProviderInstanceId.make("work")]?.driver).toBe("codex");
        expect(closed).toBe(3);
        return;
      }
      if (mode === "revoked") yield* identify("other");
      const action = run({
        projects: [result.projects[0]!],
      });
      if (mode === "revoked") expect((yield* Effect.flip(action)).message).toContain("owner");
      else {
        expect((yield* action).projects[0]?.imported).toBe(1);
        const origin = handlers[WS_METHODS.fideT3ImportThreadOrigin];
        expect(yield* origin({ threadId: yield* copiedId() })).toBe(true);
        expect(yield* origin({ threadId: ThreadId.make("unknown") })).toBe(false);
      }
      expect((yield* settings.getSettings).threadGroupsEnabled).toBe(mode === "already on");
      expect(opens).toBe(mode === "revoked" ? 1 : 2);
      expect(closed).toBe(opens);
    }).pipe(
      Effect.scoped,
      Effect.provide(makeLayer({ threadGroupsEnabled: mode === "already on" })),
    ),
);

it.effect("skips a broken fork without hiding good conversations or schema errors", () =>
  Effect.gen(function* () {
    const { db, add } = yield* fixture;
    add("broken");
    db.exec(
      "UPDATE orchestration_v2_projection_threads SET payload_json=json_set(payload_json,'$.forkedFrom',json_object('type','run','threadId','gone','runId','missing')) WHERE thread_id='broken'",
    );
    expect((yield* importFirst(db)).result.projects[0]).toMatchObject({
      imported: 1,
      unreadable: 1,
    });
    add("bad-json");
    add("bad-schema");
    add("healthy");
    db.exec(`UPDATE orchestration_v2_projection_threads SET payload_json='{' WHERE thread_id='bad-json';
      UPDATE orchestration_v2_projection_threads SET payload_json=json_set(payload_json, '$.runtimeMode', 'unknown') WHERE thread_id='bad-schema';
      UPDATE orchestration_v2_projection_turn_items SET payload_json='{' WHERE thread_id='one';
      UPDATE orchestration_v2_projection_threads SET payload_json=json_set(payload_json,'$.updatedAt','2026-12-12T00:00:00.000Z') WHERE thread_id='one'`);
    const retry = yield* importFirst(db);
    expect(retry.result.projects[0]).toMatchObject({ imported: 1, unreadable: 4 });
    expect(retry.result.remainingThreads).toEqual([]);
    db.exec("DROP TABLE orchestration_v2_projection_turn_items");
    expect((yield* Effect.flip(importFirst(db)))._tag).toBe("T3ReadError");
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("freezes reviewed thread IDs across batches even when T3 adds a new thread", () =>
  Effect.gen(function* () {
    const { db, add } = yield* fixture;
    add("two");
    add("three");
    const reviewed = (yield* inspectT3(db)).summary.projects[0]!;
    expect(reviewed.eligible).toBe(3);

    let progress = 0;
    const { result } = yield* importT3(
      db,
      { projects: [reviewed] },
      undefined,
      undefined,
      undefined,
      {
        check: Effect.void,
        report: (event) =>
          Effect.sync(() => {
            expect(db.isTransaction).toBe(false);
            if (event.type === "selected") {
              expect(event.queue[0]?.threadIds).toHaveLength(3);
              add("unreviewed-mid-import");
            } else progress = event.processed;
          }),
      },
    );
    expect(progress).toBeGreaterThan(0);
    expect(result.projects[0]).toMatchObject({ imported: 3, alreadyImported: 0 });
    // Only the unreviewed thread remains eligible on a fresh scan.
    expect((yield* inspectT3(db)).summary.projects[0]?.eligible).toBe(1);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

// Distinct screenshots with identical name, type, and size.
const shots = [
  { id: "one-11111111-1111-4111-8111-111111111111", bytes: "AAA1" },
  { id: "one-22222222-2222-4222-8222-222222222222", bytes: "BBB2" },
] as const;
const shotId = (thread: ThreadId, index: 0 | 1) =>
  createDeterministicAttachmentId(thread, `t3-import:${shots[index].id}`);
const withShots = Effect.gen(function* () {
  const { db, root } = yield* fixture;
  const fs = yield* FileSystem.FileSystem;
  yield* fs.makeDirectory(root + "/attachments");
  const destination = root + "/copies";
  yield* fs.makeDirectory(destination);
  const attachments = shots.map(({ id }) => ({
    id,
    type: "image",
    name: "shot.png",
    mimeType: "image/png",
    sizeBytes: 4,
  }));
  db.exec(`UPDATE orchestration_v2_projection_turn_items
      SET payload_json=json_set(payload_json,'$.attachments',json('${JSON.stringify(attachments)}'))
      WHERE thread_id='one' AND ordinal=1`);
  const restore = (index: 0 | 1) =>
    fs.writeFileString(`${root}/attachments/${shots[index].id}.png`, shots[index].bytes);
  const importAll = Effect.gen(function* () {
    const project = (yield* inspectT3(db)).summary.projects[0]!;
    return yield* importT3(db, { projects: [project] }, undefined, destination);
  });
  const copiedIds = Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const copy = yield* projections.getThreadProjection(yield* copiedId());
    return copy.messages[0]?.attachments.map((attachment) => attachment.id);
  });
  const copiedBytes = Effect.gen(function* () {
    const files = yield* fs.readDirectory(destination);
    const contents = yield* Effect.forEach(files, (name) =>
      fs.readFileString(`${destination}/${name}`),
    );
    return contents.sort();
  });
  return { db, attachments, fs, destination, restore, importAll, copiedIds, copiedBytes };
});

it.effect("replaces and removes attachments on untouched messages and their timeline items", () =>
  Effect.gen(function* () {
    const { db, attachments, restore, importAll, copiedIds } = yield* withShots;
    yield* restore(0);
    yield* restore(1);
    const set = (day: number, files: typeof attachments) => {
      db.prepare(
        "UPDATE orchestration_v2_projection_turn_items SET payload_json=json_set(payload_json,'$.attachments',json(?)) WHERE thread_id='one' AND ordinal=1",
      ).run(JSON.stringify(files));
      db.prepare(
        "UPDATE orchestration_v2_projection_threads SET payload_json=json_set(payload_json,'$.updatedAt',?) WHERE thread_id='one'",
      ).run("2026-12-" + day + "T00:00:00Z");
    };
    set(10, attachments.slice(0, 1));
    yield* importAll;
    const id = yield* copiedId();
    expect(yield* copiedIds).toEqual([shotId(id, 0)]);
    set(11, attachments.slice(1));
    yield* importAll;
    expect(yield* copiedIds).toEqual([shotId(id, 1)]);
    set(12, []);
    const { sql } = yield* FideDatabase.FideDatabase;
    // The previous importer recorded a successful comparison even when a file was removed.
    yield* sql`UPDATE t3_import_threads SET source_revision=json_set(source_revision,'$[0]',3,'$[1]','2026-12-12T00:00:00Z') WHERE thread_id=${id}`;
    const content = { attachments: false, plans: true, toolHistory: true, fileChanges: true };
    const project = (yield* inspectT3(db, { content })).summary.projects[0]!;
    yield* importT3(db, { projects: [project], content });
    expect(yield* copiedIds).toEqual([shotId(id, 1)]);
    yield* importAll;
    expect(yield* copiedIds).toEqual([]);
    const store = yield* ProjectionStore.ProjectionStoreV2;
    expect((yield* store.getThreadProjection(id)).turnItems[0]).toMatchObject({ attachments: [] });
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect.each([0, 1] as const)(
  "keeps stable copy IDs when identical-name attachments arrive in either order (first: %s)",
  (first) =>
    Effect.gen(function* () {
      const { restore, importAll, copiedIds, copiedBytes } = yield* withShots;
      const second = first === 0 ? 1 : 0;
      yield* restore(first);
      const partial = yield* importAll;
      expect(partial.result.projects[0]?.imported).toBe(1);
      expect(partial.result.missingAttachments).toEqual([
        { threadTitle: "Original", fileName: "shot.png" },
      ]);
      const thread = yield* copiedId();
      expect(yield* copiedIds).toEqual([shotId(thread, first)]);
      yield* restore(second);
      const complete = yield* importAll;
      expect(complete.result.projects[0]?.imported).toBe(1);
      expect(complete.result.missingAttachments).toEqual([]);
      const ids = yield* copiedIds;
      expect(ids).toEqual([shotId(thread, first), shotId(thread, second)]);
      expect(ids?.every((id) => id.startsWith(`${thread}-`))).toBe(true);
      expect(yield* copiedBytes).toEqual(["AAA1", "BBB2"]);
      expect((yield* importAll).result.projects[0]?.imported).toBe(0);
      expect(yield* copiedIds).toEqual(ids);
    }).pipe(Effect.scoped, Effect.provide(layer)),
);

// The earlier importer's ID for a UUID thread: its deterministic UUID replaced the thread segment.
const legacyAttachmentUuid = (thread: ThreadId, sourceId: string) =>
  Effect.promise(async () => {
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(`${thread}\0${sourceId}`),
    );
    const bytes = new Uint8Array(digest.slice(0, 16));
    bytes[6] = (bytes[6]! & 0x0f) | 0x50;
    bytes[8] = (bytes[8]! & 0x3f) | 0x80;
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
  });

it.effect.each(["random", "wrong-prefix"] as const)(
  "keeps %s legacy copy IDs without confusing identical-name attachments",
  (legacy) =>
    Effect.gen(function* () {
      const { fs, destination, restore, importAll, copiedIds, copiedBytes } = yield* withShots;
      const main = yield* SqlClient.SqlClient;
      // These copies predate source ID reuse and have a UUID allocated by Fide.
      const { sql } = yield* FideDatabase.FideDatabase;
      yield* sql`INSERT INTO t3_import_threads(source_thread_id,thread_id) VALUES ('one','43d155aa-4006-4069-bac3-76d8da19d6b7')`;
      yield* restore(1);
      yield* importAll;
      const thread = yield* copiedId();
      const current = shotId(thread, 1)!;
      const random = "33333333-3333-4333-8333-333333333333";
      const legacyId =
        legacy === "random"
          ? `${thread}-${random}`
          : `${yield* legacyAttachmentUuid(thread, shots[1].id)}-${random}`;
      yield* fs.rename(`${destination}/${current}.png`, `${destination}/${legacyId}.png`);
      yield* main`UPDATE orchestration_v2_projection_turn_items
        SET payload_json=replace(payload_json,${current},${legacyId}) WHERE thread_id=${thread}`;
      yield* main`UPDATE orchestration_v2_projection_messages
        SET payload_json=replace(payload_json,${current},${legacyId}) WHERE thread_id=${thread}`;
      expect(yield* copiedIds).toEqual([legacyId]);
      // The first screenshot precedes the legacy copy and shares its name, type, and size.
      yield* restore(0);
      const result = yield* importAll;
      expect(result.result.missingAttachments).toEqual([]);
      expect(yield* copiedIds).toEqual([legacyId, shotId(thread, 0)]);
      expect(yield* copiedBytes).toEqual(["AAA1", "BBB2"]);
      expect((yield* importAll).result.missingAttachments).toEqual([]);
      expect(yield* copiedIds).toEqual([legacyId, shotId(thread, 0)]);
    }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect(
  "bounds history reads across 600 threads, including unreadable and unchanged retries",
  () =>
    Effect.gen(function* () {
      const { db, add } = yield* fixture;
      db.exec("BEGIN");
      for (let i = 1; i < 600; i++) add("thread-" + String(i).padStart(3, "0"));
      const reads = new Set<string>();
      db.function("read_item", (id, payload) => {
        reads.add(String(id));
        return payload;
      });
      db.exec(`
      INSERT INTO orchestration_v2_projection_turn_items (thread_id,type,ordinal,updated_at,payload_json)
        SELECT thread_id,'user_message',1,'2026-12-10T00:00:00.000Z',json_object('text',thread_id)
        FROM orchestration_v2_projection_threads WHERE thread_id LIKE 'thread-%';
      ALTER TABLE orchestration_v2_projection_turn_items RENAME TO items;
      CREATE INDEX tail ON items(thread_id,ordinal,turn_item_id);
      CREATE VIEW orchestration_v2_projection_turn_items AS
        SELECT thread_id,type,ordinal,updated_at,read_item(thread_id,payload_json) AS payload_json,
        turn_item_id,run_id FROM items;
      COMMIT;
    `);
      const { summary } = yield* inspectT3(db);
      const project = summary.projects[0]!;
      expect(project.eligible).toBe(600);
      const sourceProjectId = project.sourceProjectId;
      expect((yield* listT3Threads(db, { sourceProjectId })).threads).toHaveLength(50);
      expect((yield* listT3Threads(db, { sourceProjectId, limit: 500 })).threads).toHaveLength(200);
      const filtered = yield* listT3Threads(db, { sourceProjectId, query: "original", limit: 50 });
      expect(filtered.total).toBe(600);
      expect(filtered.remainingMatches).toHaveLength(550);
      expect(
        new Set(
          [...filtered.threads, ...(filtered.remainingMatches ?? [])].map((t) => t.sourceThreadId),
        ).size,
      ).toBe(600);
      expect(reads.size).toBe(0);
      const { result } = yield* importT3(
        db,
        { projects: [project] },
        undefined,
        undefined,
        undefined,
        {
          check: Effect.void,
          report: (event) =>
            Effect.sync(() => {
              if (event.type === "progress") expect(reads.size).toBe(event.processed);
            }),
        },
      );
      expect(result.projects[0]?.imported).toBe(600);
      expect(reads.size).toBe(600);
      const main = yield* SqlClient.SqlClient;
      expect(yield* main`SELECT thread_id FROM orchestration_v2_projection_threads`).toHaveLength(
        600,
      );
      const { sql } = yield* FideDatabase.FideDatabase;
      yield* sql`UPDATE t3_import_threads SET source_revision=NULL`;
      db.exec("UPDATE items SET payload_json='{}' WHERE thread_id='one'");
      reads.clear();
      expect((yield* inspectT3(db)).summary.projects[0]?.restorable).toBe(600);
      expect(reads.size).toBe(0);
      const retry = yield* importT3(db, {
        projects: [
          { ...project, includeThreadIds: [ThreadId.make("one"), ThreadId.make("thread-001")] },
        ],
      });
      expect(retry.result.projects[0]).toMatchObject({ imported: 0, unreadable: 1, upToDate: 1 });
      expect(retry.result.remainingThreads).toEqual([]);
      expect(reads).toEqual(new Set(["one", "thread-001"]));
      reads.clear();

      const next = yield* importT3(db, {
        projects: [
          {
            sourceProjectId,
            revision: project.revision,
            includeThreadIds: [ThreadId.make("thread-002")],
          },
        ],
        continuing: true,
      });
      expect(next.result.projects[0]).toMatchObject({ imported: 0, unreadable: 0, upToDate: 1 });
      expect(next.result.remainingThreads).toEqual([]);
      expect(reads).toEqual(new Set(["thread-002"]));
      expect(yield* main`SELECT thread_id FROM orchestration_v2_projection_threads`).toHaveLength(
        600,
      );
    }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect(
  "offers separate copies only for changed or unknown T3 revisions regardless of content preferences",
  () =>
    Effect.gen(function* () {
      const { db, message } = yield* fixture;
      const project = (yield* inspectT3(db)).summary.projects[0]!;
      yield* importT3(db, {
        projects: [project],
        content: { attachments: false, plans: false, toolHistory: false, fileChanges: false },
      });
      const id = yield* copiedId();
      const main = yield* SqlClient.SqlClient;
      yield* main`UPDATE orchestration_v2_projection_threads SET payload_json=json_set(payload_json,'$.activeProviderThreadId','local') WHERE thread_id=${id}`;
      const options = { copyContinued: true };
      const sourceProjectId = project.sourceProjectId;
      const unchanged = (yield* inspectT3(db, options)).summary.projects[0]!;
      expect(unchanged).toMatchObject({ continued: 0, eligible: 0, alreadyImported: 1 });
      expect((yield* listT3Threads(db, { sourceProjectId, ...options })).threads).toEqual([]);
      const result = yield* importT3(db, { projects: [unchanged], ...options });
      expect(result.result.projects[0]?.imported).toBe(0);
      expect(yield* copiedId()).toBe(id);

      const { sql } = yield* FideDatabase.FideDatabase;
      yield* sql`UPDATE t3_import_threads SET source_revision=json_set(source_revision,'$[0]',3) WHERE thread_id=${id}`;
      expect((yield* inspectT3(db, options)).summary.projects[0]?.continued).toBe(0);
      // The last item can change without a new thread timestamp.
      message("Another T3 question");
      expect((yield* inspectT3(db, options)).summary.projects[0]).toMatchObject({
        continued: 1,
        eligible: 1,
      });
      db.exec("DELETE FROM orchestration_v2_projection_turn_items WHERE ordinal=3");
      yield* sql`UPDATE t3_import_threads SET source_revision=NULL WHERE thread_id=${id}`;
      expect((yield* inspectT3(db)).summary.projects[0]).toMatchObject({
        continued: 1,
        eligible: 0,
      });
      expect((yield* listT3Threads(db, { sourceProjectId, ...options })).threads).toMatchObject([
        { sourceThreadId: "one", status: "continued" },
      ]);
    }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("lists only selectable threads by recency and imports only the selected threads", () =>
  Effect.gen(function* () {
    const { db, add } = yield* fixture;
    for (const id of ["branch", "legacy", "unchanged", "later"]) add(id);
    const project = (yield* inspectT3(db)).summary.projects[0]!;
    const sourceProjectId = project.sourceProjectId;
    const first = yield* importT3(db, {
      projects: [{ ...project, excludeThreadIds: [ThreadId.make("later")] }],
    });
    expect(first.result.projects[0]?.imported).toBe(4);
    const { sql } = yield* FideDatabase.FideDatabase;
    yield* sql`UPDATE t3_import_threads SET source_revision='[2,null,null]' WHERE source_thread_id='legacy'`;
    const main = yield* SqlClient.SqlClient;
    yield* main`UPDATE orchestration_v2_projection_threads SET payload_json=json_set(payload_json,'$.activeProviderThreadId','local')
      WHERE thread_id=${yield* copiedId("branch")}`;
    db.exec(`UPDATE orchestration_v2_projection_threads SET payload_json=json_set(payload_json,'$.updatedAt','2026-12-11T00:00:00.000Z') WHERE thread_id IN ('one','branch');
      UPDATE orchestration_v2_projection_threads SET payload_json=json_set(payload_json,'$.updatedAt',null,'$.title','Find Me','$.group',null) WHERE thread_id='later'`);
    const scan = (yield* inspectT3(db)).summary.projects[0]!;
    expect(scan).toMatchObject({
      eligible: 3,
      updated: 1,
      continued: 1,
      restorable: 1,
      alreadyImported: 1,
      active: 1,
    });
    expect(yield* listT3Threads(db, { sourceProjectId, upToDateOnly: true })).toEqual({
      threads: [],
      upToDate: [{ sourceThreadId: "unchanged", title: "Original" }],
      total: scan.alreadyImported,
      hasMore: false,
    });
    const midnight = Date.parse("2026-12-11T00:00:00.000Z");
    const recent = yield* listT3Threads(db, {
      sourceProjectId,
      query: "group",
      date: { field: "updatedAt", from: midnight },
    });
    expect(recent.threads.map((t) => t.sourceThreadId)).toEqual(["one"]);
    expect(
      (yield* listT3Threads(db, {
        sourceProjectId,
        date: { field: "createdAt", from: Date.parse(at), before: midnight },
      })).total,
    ).toBe(3);
    expect(
      (yield* listT3Threads(db, {
        sourceProjectId,
        date: { field: "updatedAt", before: midnight },
      })).total,
    ).toBe(1);
    const listed = yield* listT3Threads(db, { sourceProjectId });
    expect(listed.threads.map((item) => [item.sourceThreadId, item.status])).toEqual([
      ["one", "updated"],
      ["legacy", "restorable"],
      ["later", "new"],
    ]);
    expect(
      yield* listT3Threads(db, { sourceProjectId, query: "RoU", offset: 1, limit: 1 }),
    ).toEqual({
      total: 2,
      hasMore: false,
      threads: [listed.threads[1]],
    });
    expect(yield* listT3Threads(db, { sourceProjectId, query: "ind mE" })).toEqual({
      total: 1,
      hasMore: false,
      threads: [listed.threads[2]],
    });
    const selected = yield* importT3(db, {
      projects: [{ ...scan, includeThreadIds: [ThreadId.make("one"), ThreadId.make("legacy")] }],
    });
    expect(selected.result.remainingThreads).toEqual([]);
    expect(selected.result.projects[0]?.upToDate).toBe(2);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect(
  "imports heavy conversations with large tool output, plans, and attachments across batches",
  () =>
    Effect.gen(function* () {
      const { db, add, root } = yield* fixture;
      const fs = yield* FileSystem.FileSystem;
      yield* fs.makeDirectory(root + "/attachments");
      const destination = root + "/copies";
      yield* fs.makeDirectory(destination);
      const largeOutput = "line of output\n".repeat(400);
      db.exec("BEGIN");
      for (let i = 1; i <= 15; i++) {
        const id = `heavy-${String(i).padStart(2, "0")}`;
        add(id);
        const fileId = `${id}-33333333-3333-4333-8333-333333333333`;
        db.prepare(
          "INSERT INTO orchestration_v2_projection_turn_items (thread_id,type,ordinal,updated_at,payload_json) VALUES (?,?,?,?,?)",
        ).run(
          id,
          "user_message",
          1,
          at,
          JSON.stringify({
            text: `Prompt ${i}`,
            attachments: [
              {
                id: fileId,
                type: "file",
                name: `note-${i}.txt`,
                mimeType: "text/plain",
                sizeBytes: 6,
              },
            ],
          }),
        );
        const itemBase = {
          threadId: id,
          runId: null,
          nodeId: null,
          parentItemId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          title: null,
          status: "completed",
          startedAt: at,
          completedAt: at,
          updatedAt: at,
        };
        db.prepare(
          "INSERT INTO orchestration_v2_projection_turn_items (thread_id,type,ordinal,updated_at,payload_json) VALUES (?,?,?,?,?)",
        ).run(
          id,
          "proposed_plan",
          2,
          at,
          JSON.stringify({
            ...itemBase,
            id: `${id}:plan`,
            type: "proposed_plan",
            planId: `${id}:plan`,
            markdown: `# Plan ${i}\n\n- step 1\n- step 2`,
            streaming: false,
            ordinal: 2,
          }),
        );
        for (let j = 0; j < 6; j++) {
          db.prepare(
            "INSERT INTO orchestration_v2_projection_turn_items (thread_id,type,ordinal,updated_at,payload_json) VALUES (?,?,?,?,?)",
          ).run(
            id,
            "command_execution",
            3 + j,
            at,
            JSON.stringify({
              ...itemBase,
              id: `${id}:cmd:${j}`,
              type: "command_execution",
              input: `cmd ${j}`,
              output: largeOutput,
              exitCode: 0,
              outputIndicatesFailure: false,
              ordinal: 3 + j,
            }),
          );
        }
        db.prepare(
          "INSERT INTO orchestration_v2_projection_turn_items (thread_id,type,ordinal,updated_at,payload_json) VALUES (?,?,?,?,?)",
        ).run(id, "assistant_message", 10, at, JSON.stringify({ text: `Done ${i}` }));
      }
      db.exec("COMMIT");
      for (let i = 1; i <= 15; i++) {
        const id = `heavy-${String(i).padStart(2, "0")}`;
        yield* fs.writeFileString(
          `${root}/attachments/${id}-33333333-3333-4333-8333-333333333333.txt`,
          "hello!",
        );
      }
      const project = (yield* inspectT3(db)).summary.projects[0]!;
      expect(project.eligible).toBe(16);
      const { result } = yield* importT3(db, { projects: [project] }, undefined, destination);
      expect(result.projects[0]?.imported).toBe(16);
      expect(yield* fs.readDirectory(destination)).toHaveLength(15);
    }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("a restored worktree cannot expand the first batch after review", () =>
  Effect.gen(function* () {
    const { db, add, root } = yield* fixture;
    add("unavailable");
    const fs = yield* FileSystem.FileSystem;
    db.prepare(
      "UPDATE orchestration_v2_projection_threads SET payload_json=json_set(payload_json,'$.worktreePath',?) WHERE thread_id='unavailable'",
    ).run(root + "/tree");
    const review = (yield* inspectT3(db)).summary.projects[0]!;
    expect(review).toMatchObject({ eligible: 1, unavailable: 1 });
    yield* fs.makeDirectory(root + "/tree");
    expect((yield* inspectT3(db)).summary.projects[0]?.eligible).toBe(2);
    expect((yield* Effect.flip(importT3(db, { projects: [review] }))).message).toContain("Rescan");
    const { sql } = yield* FideDatabase.FideDatabase;
    expect(yield* sql`SELECT thread_id FROM t3_import_threads`).toHaveLength(0);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("source edits update untouched messages without resetting organization", () =>
  Effect.gen(function* () {
    const { db } = yield* fixture;
    yield* importFirst(db);
    const id = yield* copiedId();
    const main = yield* SqlClient.SqlClient;
    yield* main`UPDATE orchestration_v2_projection_threads SET payload_json=json_set(payload_json,'$.title','My title','$.group',null,'$.pinnedAt',null,'$.archivedAt',null) WHERE thread_id=${id}`;
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const before = yield* store.getThreadProjection(id);
    db.exec(`UPDATE orchestration_v2_projection_turn_items SET payload_json=json_set(payload_json,'$.text',CASE WHEN ordinal=1 THEN 'Edited question' ELSE 'Edited answer' END) WHERE thread_id='one';
      UPDATE orchestration_v2_projection_threads SET payload_json=json_set(payload_json,'$.updatedAt','2026-12-11T00:00:00Z') WHERE thread_id='one'`);
    expect((yield* importFirst(db)).result.projects[0]?.imported).toBe(1);
    expect(yield* copiedId()).toBe(id);
    const copy = yield* store.getThreadProjection(id);
    expect(copy.messages.map((m) => m.id)).toEqual(before.messages.map((m) => m.id));
    expect(copy.messages.map((m) => m.text)).toEqual(["Edited question", "Edited answer"]);
    expect(copy.turnItems.map((m) => ("text" in m ? m.text : null))).toEqual([
      "Edited question",
      "Edited answer",
    ]);
    expect(copy.thread).toMatchObject({
      title: "My title",
      group: null,
      pinnedAt: null,
      archivedAt: null,
    });
    expect((yield* importFirst(db)).result.projects[0]?.imported).toBe(0);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("a source rewind leaves a single organized copy and does not automatically branch", () =>
  Effect.gen(function* () {
    const { db, message } = yield* fixture;
    yield* importFirst(db);
    const old = yield* copiedId();
    expect(old).toBe("one");
    const main = yield* SqlClient.SqlClient;
    yield* main`UPDATE orchestration_v2_projection_threads SET payload_json=json_set(payload_json,'$.title','Keep my title','$.group',null) WHERE thread_id=${old}`;
    db.exec(
      "DELETE FROM orchestration_v2_projection_turn_items WHERE thread_id='one' AND ordinal=2",
    );
    expect((yield* importFirst(db)).result.projects[0]?.imported).toBe(1);
    const id = yield* copiedId();
    const store = yield* ProjectionStore.ProjectionStoreV2;
    expect(id).toBe(old);
    const copy = yield* store.getThreadProjection(id);
    expect(copy.messages.map((m) => m.text)).toEqual(["First question"]);
    expect(copy.thread).toMatchObject({ title: "Keep my title", group: null });
    expect(yield* main`SELECT thread_id FROM orchestration_v2_projection_threads`).toEqual([
      { thread_id: id },
    ]);
    expect((yield* importFirst(db)).result.projects[0]?.imported).toBe(0);
    const events = yield* EventStore.EventStoreV2;
    const log = yield* events.read({ threadId: old }).pipe(Stream.runCollect);
    const replayed = log.reduce(
      (state, row) => ProjectionStore.applyToProjection(state, row.event),
      ProjectionStore.emptyProjection({ payload: copy.thread, occurredAt: copy.thread.createdAt }),
    );
    expect(replayed.messages.map((m) => m.text)).toEqual(["First question"]);
    expect(replayed.visibleTurnItems).toHaveLength(1);
    message("After rewind");
    yield* importFirst(db);
    expect((yield* store.getThreadProjection(old)).messages.map((m) => m.text)).toEqual([
      "First question",
      "After rewind",
    ]);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("keeps an unrelated thread that already owns the T3 ID", () =>
  Effect.gen(function* () {
    const { db } = yield* fixture;
    yield* importFirst(db);
    const { sql } = yield* FideDatabase.FideDatabase;
    yield* sql`DELETE FROM t3_import_threads`;
    yield* sql`DELETE FROM t3_import_origins`;
    yield* sql`DELETE FROM t3_import_sessions`;
    db.exec(
      "UPDATE orchestration_v2_projection_turn_items SET payload_json=json_set(payload_json,'$.text','Different') WHERE ordinal=1",
    );
    yield* importFirst(db);
    const id = yield* copiedId();
    expect(id).not.toBe("one");
    const store = yield* ProjectionStore.ProjectionStoreV2;
    expect((yield* store.getThreadProjection(ThreadId.make("one"))).messages[0]?.text).toBe(
      "First question",
    );
    expect((yield* store.getThreadProjection(id)).messages[0]?.text).toBe("Different");
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect(
  "recovers only chosen missing threads, remembers their project and clears stale worktrees",
  () =>
    Effect.gen(function* () {
      const { db, root, add, message } = yield* fixture;
      const service = yield* ProjectService;
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const target = yield* service.create({
        commandId: CommandId.make("recover-folder"),
        projectId: destination,
        workspaceRoot: root + "/recovered",
        title: "Recovered",
        createWorkspaceRootIfMissing: true,
      });
      add("left-out");
      add("normal");
      db.prepare(
        "UPDATE orchestration_v2_projection_threads SET payload_json=json_set(payload_json,'$.worktreePath',?) WHERE thread_id IN ('one','left-out')",
      ).run(root + "/gone");
      const project = (yield* inspectT3(db)).summary.projects[0]!;
      expect(project.missingFolder?.threads.map((t) => t.sourceThreadId)).toEqual([
        "left-out",
        "one",
      ]);
      const ids = [ThreadId.make("one")] as const;
      const recovery = { projectId: target.id, threadIds: ids };
      const select = { ...project, includeThreadIds: ids, recovery };
      expect(
        (yield* Effect.flip(
          importT3(db, {
            projects: [
              { ...select, recovery: { ...recovery, projectId: ProjectId.make("invalid") } },
            ],
          }),
        )).message,
      ).toContain("unavailable");
      expect(
        (yield* Effect.flip(
          importT3(db, {
            projects: [
              { ...select, recovery: { ...recovery, threadIds: [ThreadId.make("normal")] } },
            ],
          }),
        )).message,
      ).toContain("changed");
      expect(
        (yield* Effect.flip(countT3Content(db, { threadCount: 2, projects: [select] }))).message,
      ).toContain("selected threads changed");
      expect((yield* countT3Content(db, { threadCount: 1, projects: [select] })).messages).toBe(2);
      const run = yield* importT3(db, { projects: [select] });
      expect(run.result.projects[0]).toMatchObject({ imported: 1, unavailable: 1 });
      const id = yield* copiedId();
      expect(id).toBe("one");
      expect((yield* store.getThreadProjection(id)).thread).toMatchObject({
        projectId: target.id,
        branch: null,
        worktreePath: null,
      });
      message("More history");
      const next = (yield* inspectT3(db)).summary.projects[0]!;
      expect(next.missingFolder?.previousProjectId).toBe(target.id);
      yield* importT3(db, { projects: [{ ...next, recovery }] });
      expect((yield* store.getThreadProjection(id)).messages.at(-1)?.text).toBe("More history");
      expect(
        (yield* store.getThreadProjection(yield* copiedId("normal"))).thread.projectId,
      ).not.toBe(target.id);
      expect((yield* inspectT3(db)).summary.projects[0]?.unavailable).toBe(1);
    }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect(
  "preserves fork relationships and runs without duplicating parent history",
  () =>
    Effect.gen(function* () {
      const { db, add } = yield* fixture;
      // Add a fork whose thread_id sorts before its parent ('one') to verify topological ordering.
      add("aaa-child");
      db.exec(`
        UPDATE orchestration_v2_projection_threads
        SET payload_json=json_set(payload_json,
          '$.forkedFrom', json('{"type":"run","threadId":"one","runId":"r1"}'),
          '$.lineage', json('{"parentThreadId":"one","relationshipToParent":"fork","rootThreadId":"one"}'))
        WHERE thread_id='aaa-child';
        INSERT INTO orchestration_v2_projection_runs VALUES
          ('one','completed','r1',1,'{}','2026-12-10T00:00:00Z'),
          ('one','completed','r2',2,'{}','2026-12-11T00:00:00Z'),
          ('aaa-child','completed','c1',1,'{}','2026-12-12T00:00:00Z');
        INSERT INTO orchestration_v2_projection_turn_items(thread_id,type,ordinal,updated_at,payload_json,run_id) VALUES
          ('one','user_message',3,'2026-12-10T00:00:00Z','{"text":"Parent turn 1"}','r1'),
          ('one','assistant_message',4,'2026-12-10T00:00:01Z','{"text":"Parent reply 1"}','r1'),
          ('one','user_message',5,'2026-12-11T00:00:00Z','{"text":"Parent turn 2"}','r2'),
          ('aaa-child','user_message',1,'2026-12-12T00:00:00Z','{"text":"Fork turn 1"}','c1');
      `);
      const first = yield* importFirst(db);
      expect(first.result.projects[0]).toMatchObject({ imported: 2 });
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const parentId = yield* copiedId("one");
      const childId = yield* copiedId("aaa-child");
      const child = yield* store.getThreadProjection(childId);
      expect(child.thread.lineage).toEqual({
        parentThreadId: parentId,
        relationshipToParent: "fork",
        rootThreadId: parentId,
      });
      expect(child.thread.forkedFrom).toEqual({
        type: "run",
        threadId: parentId,
        runId: `fide:t3-run:${parentId}:r1`,
      });
      // Child stores only its own turn item, not a duplicate copy of parent's items.
      const main = yield* SqlClient.SqlClient;
      const ownItems =
        yield* main`SELECT turn_item_id FROM orchestration_v2_projection_turn_items WHERE thread_id=${childId}`;
      expect(ownItems).toHaveLength(1);
      // Visible projection still includes inherited history up to r1 plus child's own turn.
      const visibleTexts = child.visibleTurnItems
        .map((entry) => entry.item)
        .filter((item) => item.type === "user_message" || item.type === "assistant_message")
        .map((item) => item.text);
      expect(visibleTexts).toEqual([
        "First question",
        "Original answer",
        "Parent turn 1",
        "Parent reply 1",
        "Fork turn 1",
      ]);
      // Repeat import recognizes both parent and preserved fork as up to date.
      const repeat = yield* importFirst(db);
      expect(repeat.result.projects[0]).toMatchObject({ imported: 0, alreadyImported: 2 });
    }).pipe(Effect.scoped, Effect.provide(layer)),
);

// Run explicitly with FIDE_IMPORT_SOURCE pointing at a T3 home. FIDE_IMPORT_SEED
// optionally names a Fide userdata directory. Only SQLite backups enter the scratch home.
const benchmarkSource = process.env.FIDE_IMPORT_SOURCE;
const seed = process.env.FIDE_IMPORT_SEED;
const size = Number(process.env.FIDE_BENCH_SIZE ?? 5);
if (benchmarkSource) {
  it.live("local import throughput", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const scratch = yield* fs.makeTempDirectoryScoped({ prefix: "fide-import-bench-" });
      if (seed) {
        yield* fs.makeDirectory(scratch + "/userdata");
        const sources = [];
        for (const file of ["statev2.sqlite", "fide-state.sqlite"]) {
          const source = yield* Effect.acquireRelease(
            Effect.sync(() => new NodeSqlite.DatabaseSync(seed + "/" + file, { readOnly: true })),
            (db) => Effect.sync(() => db.close()),
          );
          const version = () => source.prepare("PRAGMA data_version").get()?.data_version;
          sources.push({ source, file, version, before: version() });
        }
        for (const { source, file } of sources)
          yield* Effect.promise(() => NodeSqlite.backup(source, scratch + "/userdata/" + file));
        for (const { before, version } of sources) expect(version()).toBe(before);
      }
      yield* Effect.gen(function* () {
        const rpc = yield* makeT3ImportHandlers({
          isLoopback: true,
          session: { subject: "one-time-token", proofKeyThumbprint: "bench" },
        });
        const t3Home = benchmarkSource;
        const start = yield* Clock.currentTimeMillis;
        const scan = yield* rpc[WS_METHODS.fideT3ImportScan]({ t3Home, includeThreadIndex: true });
        if (!scan || !("threadIndex" in scan)) throw new Error("Missing index");
        const pick = scan.threadIndex.slice(0, size);
        const projects = scan.projects.flatMap(({ sourceProjectId, revision }) => {
          const [first, ...rest] = pick
            .filter((t) => t.sourceProjectId === sourceProjectId)
            .map((t) => t.sourceThreadId);
          return first
            ? [{ sourceProjectId, revision, includeThreadIds: [first, ...rest] as const }]
            : [];
        });
        expect(projects.length).toBeGreaterThan(0);
        const go = yield* Clock.currentTimeMillis;
        let firstMs: number | undefined;
        const last = yield* rpc[WS_METHODS.fideT3ImportRun]({ t3Home, projects }).pipe(
          Stream.tap((event) =>
            Effect.gen(function* () {
              if (event.type === "progress" && firstMs === undefined)
                firstMs = (yield* Clock.currentTimeMillis) - go;
            }),
          ),
          Stream.runLast,
        );
        const end = yield* Clock.currentTimeMillis;
        const event = Option.getOrThrow(last);
        if (event.type !== "complete") throw new Error("Missing completion");
        const sql = yield* SqlClient.SqlClient;
        const [stats] =
          yield* sql`SELECT (SELECT COUNT(*) FROM orchestration_v2_projection_messages) AS messages,(SELECT COUNT(*) FROM orchestration_v2_projection_turn_items) AS items,(SELECT COUNT(*) FROM orchestration_v2_projection_runs) AS runs,(SELECT COUNT(*) FROM orchestration_v2_projection_threads WHERE json_extract(payload_json,'$.forkedFrom.type')='run') AS forks`;
        const again = yield* rpc[WS_METHODS.fideT3ImportScan]({ t3Home, includeThreadIndex: true });
        if (!again || !("threadIndex" in again)) throw new Error("Missing repeat scan");
        const ids = new Set(pick.map((t) => t.sourceThreadId));
        const stillEligible = again.threadIndex.filter((t) => ids.has(t.sourceThreadId)).length;
        yield* Effect.log("BENCH", {
          seeded: !!seed,
          scanMs: go - start,
          firstMs,
          ms: end - go,
          selected: pick.length,
          eligible: scan.threadIndex.length,
          imported: event.result.projects.reduce((a, p) => a + p.imported, 0),
          stillEligible,
          ...stats,
        });
      }).pipe(Effect.provide(makeLayer(undefined, scratch)));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
}
