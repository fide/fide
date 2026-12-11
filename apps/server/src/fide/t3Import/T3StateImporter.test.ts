import { ServerSecretStore } from "../../auth/ServerSecretStore.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import * as Option from "effect/Option";
import { recordPairingIdentity } from "../linkIdentity.ts";
import { makeAgentSessionHandlers, makeT3ImportHandlers } from "./T3ImportRpc.ts";
import { readVisibleMessages } from "./T3History.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeSqlite from "node:sqlite";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  ServerSettingsError,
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
} from "../../orchestration-v2/testkit/CapturingCodexAdapter.ts";
import { layerWithRegistry } from "../../orchestration-v2/testkit/ProviderReplayHarness.ts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as EventStore from "../../orchestration-v2/EventStore.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as Persistence from "../../persistence/Sqlite.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import * as TaskFolders from "../../workspace/TaskFolderStore.ts";
import * as FideDatabase from "../persistence/FideDatabase.ts";
import * as Pairing from "../../auth/PairingGrantStore.ts";
import * as ServerConfig from "../../config.ts";
import { stockPeer } from "./stockPeer.testkit.ts";
import { importedSessionKeys, T3ImportedSessions } from "./sessionIdentity.ts";
import { importT3, inspectT3 } from "./T3StateImporter.ts";

const at = "2026-12-10T00:00:00.000Z";
const destination = ProjectId.make("existing");
const stores = Layer.mergeAll(EventStore.layer, ProjectionStore.layer, TaskFolders.layer).pipe(
  Layer.provideMerge(Persistence.layerMemory),
  Layer.provide(NodeServices.layer),
);
const layer = EventSink.layer.pipe(
  Layer.provideMerge(stores),
  Layer.provide(NodeCrypto.layer),
  Layer.merge(FideDatabase.layerMemory),
  Layer.merge(NodeServices.layer),
  Layer.merge(
    Layer.mock(ProjectService)({
      bootstrap: ({ title, workspaceRoot }) =>
        Effect.succeed({
          created: false,
          project: {
            id: destination,
            title,
            workspaceRoot,
            scripts: [],
            defaultModelSelection: null,
            createdAt: at,
            updatedAt: at,
            deletedAt: null,
          },
        }),
    }),
  ),
);
const fixture = Effect.gen(function* () {
  const db = yield* Effect.acquireRelease(
    Effect.sync(() => new NodeSqlite.DatabaseSync(":memory:")),
    (db) => Effect.sync(() => db.close()),
  );
  const root = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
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
        "INSERT INTO orchestration_v2_projection_turn_items VALUES ('one','user_message',1,?,?,NULL,NULL)",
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
    expect(rows[0]!.thread_id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    return rows[0]!.thread_id;
  });
const importFirst = (db: NodeSqlite.DatabaseSync) =>
  Effect.gen(function* () {
    const { summary } = yield* inspectT3(db);
    return yield* importT3(db, { projects: [summary.projects[0]!] });
  });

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

it.effect("concurrent imports copy a selected thread once and keep later changes independent", () =>
  Effect.gen(function* () {
    const { db, add, message, root } = yield* fixture;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const run = importFirst(db);
    const results = yield* Effect.all([run, run], { concurrency: 2 });
    expect(results.map((r) => r.result.projects[0]?.imported).sort()).toEqual([0, 1]);
    expect(results.map((r) => r.importedGroup).sort()).toEqual([false, true]);
    expect(yield* importedSessionKeys).toEqual(
      new Set([JSON.stringify(["codex", "codex", "session-one"])]),
    );
    message("Later T3 turn");
    add("two");
    const next = yield* run;
    expect(next.result.projects).toEqual([
      {
        sourceProjectId: "p",
        active: 1,
        alreadyImported: 1,
        imported: 1,
        settled: 0,
        unreadable: 0,
        ambiguous: 0,
        unavailable: 0,
      },
    ]);
    const projection = yield* projections.getThreadProjection(yield* copiedId());
    expect(projection.thread).toMatchObject({
      projectId: destination,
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
    ]);
    expect((yield* inspectT3(db)).summary.projects.map((p) => p.eligible)).toEqual([0, 1]);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect(
  "recreates the destination for new threads without replaying a deleted project receipt",
  () =>
    Effect.gen(function* () {
      const { db, add } = yield* fixture;
      const service = yield* ProjectService;
      const deleted = new Set<ProjectId>();
      const receipts = new Map<CommandId, ProjectId>();
      const run = importFirst(db).pipe(
        Effect.provide(
          Layer.mock(ProjectService)({
            bootstrap: (input) =>
              Effect.gen(function* () {
                const { project } = yield* service.bootstrap(input);
                const id = receipts.get(input.commandId) ?? input.projectId;
                receipts.set(input.commandId, id);
                return {
                  created: true,
                  project: { ...project, id, deletedAt: deleted.has(id) ? at : null },
                };
              }),
          }),
        ),
      );
      yield* run;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const old = (yield* projections.getThreadProjection(yield* copiedId())).thread.projectId;
      deleted.add(old);
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE orchestration_v2_projection_threads SET deleted_at='now' WHERE project_id=${old}`;
      add("later");
      expect((yield* run).result.projects[0]).toMatchObject({ imported: 1, alreadyImported: 1 });
      const next = (yield* projections.getThreadProjection(yield* copiedId("later"))).thread;
      expect(next.projectId).not.toBe(old);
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

it.live(
  "the first Fide turn receives only the copied history and the second reuses its fresh session",
  () =>
    Effect.gen(function* () {
      const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };
      const replay = layerWithRegistry(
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
          makeCapturingCodexAdapter(turns, { response: "Fixture reply", modelSelection }),
        ),
        { databaseLayer: Persistence.layerMemory },
      );
      yield* Effect.gen(function* () {
        const { db, message } = yield* fixture;
        db.exec(
          `UPDATE orchestration_v2_projection_threads SET payload_json=json_set(payload_json,'$.archivedAt',null,'$.worktreePath',null,'$.branch',null) WHERE thread_id='one'`,
        );
        yield* importFirst(db);
        message("Later T3 turn");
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
        const sent = yield* Ref.get(turns);
        expect(sent).toHaveLength(2);
        expect(sent[0]?.text).toContain("First question");
        expect(sent[0]?.text).toContain("Original answer");
        expect(sent[0]?.text).not.toContain("Later T3 turn");
        expect(sent[1]?.text).not.toContain("First question");
        expect(sent[1]?.providerThreadId).toEqual(sent[0]?.providerThreadId);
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
    expect(readVisibleMessages(db, ThreadId.make("leaf")).map((m) => m.text)).toEqual([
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
    expect(readVisibleMessages(db, ThreadId.make("leaf")).map((m) => m.text)).toEqual([
      "First question",
      "Original answer",
      "end",
      "middle",
      "delivered",
    ]);
    db.exec(
      "UPDATE orchestration_v2_projection_threads SET payload_json=json_set(payload_json,'$.forkedFrom.threadId','leaf','$.forkedFrom.runId','delivered') WHERE thread_id='child'",
    );
    expect(() => readVisibleMessages(db, ThreadId.make("leaf"))).toThrow("Cyclic");
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect(
  "skips missing roots and worktrees, recovers reservations and respects deleted copies",
  () =>
    Effect.gen(function* () {
      const { db, root, add } = yield* fixture;
      const { sql } = yield* FideDatabase.FideDatabase;
      const reserved = "43d155aa-4006-4069-bac3-76d8da19d6b7";
      yield* sql`INSERT INTO t3_import_threads VALUES ('one',${reserved})`;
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
        alreadyImported: 1,
        missingPaths: [root + "/gone-tree"],
      });
    }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect.each([
  "enable",
  "already on",
  "no consent",
  "ungrouped",
  "write failure",
  "revoked",
] as const)("checks the shared owner and closes each direct read for %s", (mode) =>
  Effect.gen(function* () {
    const secrets = yield* ServerSecretStore;
    const settings = yield* ServerSettingsService;
    let opens = 0,
      closed = 0,
      writes = 0;
    const { db } = yield* fixture;
    const open = () =>
      Effect.gen(function* () {
        opens++;
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            closed++;
          }),
        );
        if (mode === "ungrouped")
          db.exec(
            "UPDATE orchestration_v2_projection_threads SET payload_json=json_set(payload_json,'$.group',null)",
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
    ).pipe(
      Effect.provideService(ServerSettingsService, {
        ...settings,
        updateSettings: (patch) => {
          writes++;
          return mode === "write failure"
            ? Effect.fail(
                new ServerSettingsError({ operation: "normalize", settingsPath: "fixture" }),
              )
            : settings.updateSettings(patch);
        },
      }),
    );
    const scan = handlers[WS_METHODS.fideT3ImportScan];
    const run = handlers[WS_METHODS.fideT3ImportRun];
    yield* identify("other");
    expect((yield* Effect.flip(scan())).message).toContain("owner");
    expect(opens).toBe(0);
    yield* identify("owner");
    const result = yield* scan();
    expect(closed).toBe(1);
    if (!result) throw new Error("Missing scan");
    if (mode === "revoked") yield* identify("other");
    const action = run({
      projects: [result.projects[0]!],
      ...(mode === "no consent" ? {} : { enableThreadGroups: true as const }),
    });
    if (mode === "revoked" || mode === "write failure")
      expect((yield* Effect.flip(action)).message).toContain(
        mode === "revoked" ? "owner" : "Threads imported",
      );
    else expect((yield* action).projects[0]?.imported).toBe(1);
    expect(writes).toBe(mode === "enable" || mode === "write failure" ? 1 : 0);
    expect((yield* settings.getSettings).threadGroupsEnabled).toBe(
      mode === "enable" || mode === "already on",
    );
    expect(opens).toBe(mode === "revoked" ? 1 : 2);
    expect(closed).toBe(opens);
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(
        layer,
        ServerSettingsService.layerTest({ threadGroupsEnabled: mode === "already on" }),
        Layer.sync(ServerSecretStore, () => {
          const entries = new Map<string, Uint8Array>();
          return ServerSecretStore.of({
            get: (key) => Effect.succeed(Option.fromNullishOr(entries.get(key))),
            set: (key, value) =>
              Effect.sync(() => {
                entries.set(key, value);
              }),
            remove: (key) =>
              Effect.sync(() => {
                entries.delete(key);
              }),
            create: () => Effect.die("unexpected create"),
            getOrCreateRandom: () => Effect.die("unexpected random"),
          });
        }),
      ),
    ),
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
    db.exec("DROP TABLE orchestration_v2_projection_turn_items");
    expect((yield* Effect.flip(importFirst(db)))._tag).toBe("T3ReadError");
  }).pipe(Effect.scoped, Effect.provide(layer)),
);
