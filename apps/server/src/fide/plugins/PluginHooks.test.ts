import { assert, describe, it } from "@effect/vitest";
import {
  EventId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type FidePluginHook,
  type FidePluginMcpServerStatus,
  type OrchestrationV2AppThread,
  type OrchestrationV2Run,
  type OrchestrationV2StoredEvent,
  type ThreadPullRequestLink,
} from "@t3tools/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import type * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as FideDatabase from "../persistence/FideDatabase.ts";
import {
  hookEventsFor,
  makeHookDispatcher,
  makeHookLedger,
  type HookDispatcherDeps,
  type HookEvent,
  type HookEventReaders,
  type PluginHookNotice,
} from "./PluginHooks.ts";
import { threadSettledPayload, turnCompletedPayload } from "./PluginHookEvents.ts";
import type { ProjectPluginHooks } from "./PluginRecord.ts";

const at = DateTime.makeUnsafe("2026-03-01T10:00:00.000Z");
const projectId = ProjectId.make("project:1");
const threadId = ThreadId.make("thread:1");
const instanceId = ProviderInstanceId.make("claude");
const context = { project: { id: projectId, title: "Fide" }, driver: "claude" };

const thread = (overrides: Partial<OrchestrationV2AppThread> = {}): OrchestrationV2AppThread =>
  ({
    id: threadId,
    projectId,
    title: "Fix the thing",
    providerInstanceId: instanceId,
    modelSelection: { instanceId, model: "claude-model" },
    branch: "feature",
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
    createdAt: at,
    updatedAt: at,
    settledAt: DateTime.makeUnsafe("2026-03-01T11:00:00.000Z"),
    issues: [],
    pullRequests: [],
    ...overrides,
  }) as unknown as OrchestrationV2AppThread;

const run = (id: string, status: OrchestrationV2Run["status"] = "completed"): OrchestrationV2Run =>
  ({
    id: RunId.make(id),
    threadId,
    ordinal: 1,
    providerInstanceId: instanceId,
    modelSelection: { instanceId, model: "claude-model" },
    userMessageId: MessageId.make("message:1"),
    status,
    requestedAt: at,
    startedAt: at,
    completedAt: at,
  }) as unknown as OrchestrationV2Run;

const pullRequest = (
  number: number,
  state: "open" | "closed" | "merged" | null,
): ThreadPullRequestLink =>
  ({
    host: "github.com",
    repository: "fide/fide",
    number,
    url: `https://github.com/fide/fide/pull/${number}`,
    source: "agent",
    linkedAt: "2026-03-01T09:00:00.000Z",
    snapshot:
      state === null
        ? null
        : {
            state,
            title: `PR ${number}`,
            headBranch: "feature",
            baseBranch: "main",
            isDraft: false,
            updatedAt: null,
            syncedAt: "2026-03-01T09:30:00.000Z",
          },
    stack: null,
  }) as unknown as ThreadPullRequestLink;

const stamp = (id: string) => ({ id, occurredAt: at });

const turnEvent = (id: string, sequence: number, runId = "run:1"): HookEvent => ({
  sequence,
  key: `turn:${runId}:completed`,
  projectId,
  threadId,
  runId: RunId.make(runId),
  payload: turnCompletedPayload({
    event: stamp(id),
    run: run(runId),
    thread: thread(),
    userMessage: { role: "user", text: "hi", attachments: [] },
    context,
    finalReplyText: "All done.",
  })!,
});

const settledEvent = (sequence: number): HookEvent => ({
  sequence,
  key: "settled:thread:1",
  projectId,
  threadId,
  runId: undefined,
  payload: threadSettledPayload({
    event: stamp("event:settled"),
    thread: thread(),
    context,
    finalReplyText: "Merged.",
  }),
});

const commentHook: FidePluginHook = {
  event: "turn.completed",
  server: "linear",
  tool: "save_comment",
  input: { body: "${reply.text}" },
};

const entry = (
  overrides: Partial<ProjectPluginHooks> = {},
  hooks: ReadonlyArray<FidePluginHook> = [commentHook],
): ProjectPluginHooks => ({
  plugin: "linear",
  hooks,
  fingerprint: "sha256:a",
  pendingReview: false,
  ...overrides,
});

// A fresh in-memory database; each call is its own, and it closes with the test's scope.
const memoryDb = Effect.map(
  Layer.build(FideDatabase.layerMemory),
  (context) => Context.get(context, FideDatabase.FideDatabase).sql,
);

const connected: FidePluginMcpServerStatus = {
  name: "linear",
  status: "connected",
  toolCount: 1,
};

interface Harness {
  readonly calls: Array<{ tool: string; input: Readonly<Record<string, unknown>> }>;
  readonly notices: Array<PluginHookNotice>;
  readonly deps: HookDispatcherDeps;
  readonly plugins: Ref.Ref<ReadonlyArray<ProjectPluginHooks>>;
  readonly status: { current: FidePluginMcpServerStatus | undefined };
}

/** A dispatcher's dependencies over `sql`; `callTool` decides what each call does. */
const harness = (
  sql: SqlClient.SqlClient,
  options: {
    readonly callTool?: (
      harness: Harness,
      call: { tool: string; input: Readonly<Record<string, unknown>> },
    ) => ReturnType<HookDispatcherDeps["callTool"]>;
    readonly latestSequence?: number;
    /** What the plugin looks like from the second read on: at the call, after the event. */
    readonly afterEvent?: ReadonlyArray<ProjectPluginHooks>;
  } = {},
) =>
  Effect.gen(function* () {
    const ledger = yield* makeHookLedger(sql);
    const plugins = yield* Ref.make<ReadonlyArray<ProjectPluginHooks>>([entry()]);
    const status: Harness["status"] = { current: connected };
    const calls: Harness["calls"] = [];
    const notices: Array<PluginHookNotice> = [];
    let current: Harness | undefined;
    let reads = 0;
    const deps: HookDispatcherDeps = {
      hooksForProject: () => {
        reads += 1;
        return reads > 1 && options.afterEvent !== undefined
          ? Effect.succeed(options.afterEvent)
          : Ref.get(plugins);
      },
      serverStatus: () => status.current,
      callTool: (call) => {
        calls.push({ tool: call.tool, input: call.input });
        return options.callTool === undefined
          ? Effect.succeed({ isError: false, text: "ok" })
          : options.callTool(current!, call);
      },
      ledger,
      latestSequence: Effect.succeed(options.latestSequence ?? 100),
      notify: (notice) => Effect.sync(() => void notices.push(notice)),
      timeout: Duration.seconds(30),
    };
    current = { calls, notices, deps, plugins, status };
    return { ...current, ledger, dispatcher: yield* makeHookDispatcher(deps) };
  });

// Each call opens the database file anew, as a restarted server does, and closes it with `use`.
const reopen = <A, E, R>(
  dbPath: string,
  use: (sql: SqlClient.SqlClient) => Effect.Effect<A, E, R>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const context = yield* Layer.build(FideDatabase.layerFromPath(dbPath));
      return yield* use(Context.get(context, FideDatabase.FideDatabase).sql);
    }),
  ).pipe(Effect.provide(NodeServices.layer));

const tempDbPath = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return path.join(yield* fs.makeTempDirectoryScoped(), "fide", "state.sqlite");
}).pipe(Effect.provide(NodeServices.layer));

describe("PluginHooks dispatcher", () => {
  it.effect("calls a matching hook once with the rendered input", () =>
    Effect.gen(function* () {
      const { dispatcher, calls, notices } = yield* harness(yield* memoryDb);
      yield* dispatcher.dispatch(turnEvent("event:1", 10));
      yield* dispatcher.drain;
      assert.deepStrictEqual(calls, [{ tool: "save_comment", input: { body: "All done." } }]);
      assert.deepStrictEqual(notices, []);
    }),
  );

  it.effect("restores the cursor and skips claimed calls when replaying after a restart", () =>
    Effect.gen(function* () {
      const dbPath = yield* tempDbPath;
      yield* reopen(dbPath, (sql) =>
        Effect.gen(function* () {
          const first = yield* harness(sql);
          assert.isUndefined(first.ledger.cursor);
          yield* first.dispatcher.dispatch(turnEvent("event:1", 10));
          yield* first.ledger.setCursor(10);
          // A restart between dispatch and the next cursor write replays that event.
          yield* first.dispatcher.dispatch(turnEvent("event:2", 11, "run:2"));
          yield* first.dispatcher.drain;
          assert.lengthOf(first.calls, 2);
        }),
      );
      yield* reopen(dbPath, (sql) =>
        Effect.gen(function* () {
          const second = yield* harness(sql);
          assert.strictEqual(second.ledger.cursor, 10);
          yield* second.dispatcher.dispatch(turnEvent("event:2", 11, "run:2"));
          yield* second.dispatcher.dispatch(turnEvent("event:2-again", 12, "run:2"));
          yield* second.dispatcher.drain;
          assert.lengthOf(second.calls, 0);

          yield* second.dispatcher.dispatch(turnEvent("event:3", 13, "run:3"));
          yield* second.dispatcher.drain;
          assert.lengthOf(second.calls, 1);
        }),
      );
    }),
  );

  it.effect("claims before calling, so a call that never finishes is not repeated", () =>
    Effect.gen(function* () {
      const sql = yield* memoryDb;
      const called = yield* Deferred.make<void>();
      const first = yield* harness(sql, {
        callTool: () => Deferred.succeed(called, undefined).pipe(Effect.andThen(Effect.never)),
      });
      yield* first.dispatcher.dispatch(turnEvent("event:1", 10));
      yield* Deferred.await(called);
      assert.lengthOf(first.calls, 1);
      // The process dies mid-call; the restarted one does not call again.
      const second = yield* harness(sql);
      yield* second.dispatcher.dispatch(turnEvent("event:1", 10));
      yield* second.dispatcher.drain;
      assert.lengthOf(second.calls, 0);
    }),
  );

  it.effect("does not call a plugin turned off between the event and the call", () =>
    Effect.gen(function* () {
      // The user turns the plugin off after the event, before its call.
      const { dispatcher, calls, notices } = yield* harness(yield* memoryDb, {
        afterEvent: [],
      });
      yield* dispatcher.dispatch(turnEvent("event:1", 10));
      yield* dispatcher.drain;
      assert.deepStrictEqual(calls, []);
      assert.deepStrictEqual(notices, []);
    }),
  );

  it.effect("does not call a hook whose manifest changed between the event and the call", () =>
    Effect.gen(function* () {
      const { dispatcher, calls, notices } = yield* harness(yield* memoryDb, {
        afterEvent: [entry({ pendingReview: true, fingerprint: "sha256:b" })],
      });
      yield* dispatcher.dispatch(turnEvent("event:1", 10));
      yield* dispatcher.drain;
      assert.deepStrictEqual(calls, []);
      assert.lengthOf(notices, 1);
      assert.include(notices[0]!.message, "Settings → Plugins");
    }),
  );

  it.effect("shows a notice instead of calling when the server needs sign-in", () =>
    Effect.gen(function* () {
      const { dispatcher, calls, notices, status } = yield* harness(yield* memoryDb);
      status.current = { name: "linear", status: "needs-auth", problem: "token expired" };
      yield* dispatcher.dispatch(turnEvent("event:1", 10));
      yield* dispatcher.drain;
      assert.deepStrictEqual(calls, []);
      assert.lengthOf(notices, 1);
      assert.strictEqual(notices[0]!.threadId, threadId);
      assert.strictEqual(notices[0]!.runId, RunId.make("run:1"));
      assert.include(notices[0]!.message, "needs sign-in");
      assert.include(notices[0]!.message, "not retried");
    }),
  );

  it.effect("shows a notice when the call fails or the tool reports an error", () =>
    Effect.gen(function* () {
      const failing = yield* harness(yield* memoryDb, {
        callTool: () => Effect.fail({ message: "connection reset" }),
      });
      yield* failing.dispatcher.dispatch(turnEvent("event:1", 10));
      yield* failing.dispatcher.drain;
      assert.lengthOf(failing.notices, 1);
      assert.include(failing.notices[0]!.message, "connection reset");

      const erroring = yield* harness(yield* memoryDb, {
        callTool: () => Effect.succeed({ isError: true, text: "issue not found" }),
      });
      yield* erroring.dispatcher.dispatch(turnEvent("event:1", 10));
      yield* erroring.dispatcher.drain;
      assert.lengthOf(erroring.notices, 1);
      assert.include(erroring.notices[0]!.message, "issue not found");
    }),
  );

  it.effect("does not wait for a slow hook, and never retries one that times out", () =>
    Effect.gen(function* () {
      const { dispatcher, calls, notices } = yield* harness(yield* memoryDb, {
        callTool: () => Effect.never,
      });
      // dispatch returns while the call is still pending: the turn is not held up.
      yield* dispatcher.dispatch(turnEvent("event:1", 10));
      yield* Effect.yieldNow;
      assert.lengthOf(calls, 1);
      assert.deepStrictEqual(notices, []);

      yield* TestClock.adjust(Duration.seconds(31));
      yield* dispatcher.drain;
      assert.lengthOf(calls, 1);
      assert.lengthOf(notices, 1);
      assert.include(notices[0]!.message, "may still have completed");
    }),
  );

  it.effect("skips a hook whose path has no value without a failure", () =>
    Effect.gen(function* () {
      const linearHook: FidePluginHook = {
        event: "thread.settled",
        server: "linear",
        tool: "save_comment",
        input: { issue: "${issues.linear.0.key}" },
      };
      const { dispatcher, calls, notices, plugins } = yield* harness(yield* memoryDb);
      yield* Ref.set(plugins, [entry({}, [linearHook])]);
      yield* dispatcher.dispatch(settledEvent(10));
      yield* dispatcher.drain;
      assert.deepStrictEqual(calls, []);
      assert.deepStrictEqual(notices, []);
    }),
  );

  it.effect("holds hooks pending review with one notice per thread, and filters by event", () =>
    Effect.gen(function* () {
      const { dispatcher, calls, notices, plugins } = yield* harness(yield* memoryDb);
      yield* Ref.set(plugins, [entry({ pendingReview: true })]);
      yield* dispatcher.dispatch(turnEvent("event:1", 10));
      yield* dispatcher.dispatch(turnEvent("event:2", 20, "run:2"));
      // The hook listens for turn.completed only.
      yield* dispatcher.dispatch(settledEvent(30));
      yield* dispatcher.drain;
      assert.deepStrictEqual(calls, []);
      assert.lengthOf(notices, 1);
      assert.include(notices[0]!.message, "have not approved");
    }),
  );
});

describe("PluginHooks loop guard", () => {
  it.effect("ignores the turn a hook's tool started, not an unrelated one", () =>
    Effect.gen(function* () {
      let observe: ((sequence: number, runId: string) => void) | undefined;
      const result = yield* harness(yield* memoryDb, {
        latestSequence: 14,
        callTool: () =>
          Effect.sync(() => {
            // A message the tool sent starts a run inside the call's window.
            observe?.(11, "run:caused");
            return { isError: false, text: "ok" };
          }),
      });
      const { dispatcher, calls } = result;
      observe = (sequence, runId) =>
        dispatcher.observe({
          sequence,
          type: "run.created",
          threadId,
          runId: RunId.make(runId),
        });

      yield* dispatcher.dispatch(turnEvent("event:1", 10));
      yield* dispatcher.drain;
      assert.lengthOf(calls, 1);

      // Its turn ends later and would fire the hook again, which would loop.
      yield* dispatcher.dispatch(turnEvent("event:2", 20, "run:caused"));
      yield* dispatcher.drain;
      assert.lengthOf(calls, 1);

      // A run created after the call ended (sequence 14) is the user's.
      observe(15, "run:user");
      yield* dispatcher.dispatch(turnEvent("event:3", 30, "run:user"));
      yield* dispatcher.drain;
      assert.lengthOf(calls, 2);
    }),
  );

  it.effect("ignores a child thread opened during a hook call", () =>
    Effect.gen(function* () {
      let open: (() => void) | undefined;
      const { dispatcher, calls } = yield* harness(yield* memoryDb, {
        latestSequence: 14,
        callTool: () =>
          Effect.sync(() => {
            open?.();
            return { isError: false, text: "ok" };
          }),
      });
      const child = ThreadId.make("thread:child");
      open = () =>
        dispatcher.observe({
          sequence: 12,
          type: "thread.created",
          threadId: child,
          parentThreadId: threadId,
        });
      yield* dispatcher.dispatch(turnEvent("event:1", 10));
      yield* dispatcher.drain;
      assert.lengthOf(calls, 1);

      yield* dispatcher.dispatch({ ...turnEvent("event:2", 20, "run:child"), threadId: child });
      yield* dispatcher.drain;
      assert.lengthOf(calls, 1);
    }),
  );
});

describe("PluginHooks ledger", () => {
  const rows = (sql: SqlClient.SqlClient, table: string, column: string) =>
    sql
      .unsafe<Record<string, string>>(`SELECT ${column} FROM ${table} ORDER BY rowid`)
      .pipe(Effect.map((found) => found.map((row) => row[column]!)));

  it.effect("saves claims and cursors immediately", () =>
    Effect.gen(function* () {
      const sql = yield* memoryDb;
      const ledger = yield* makeHookLedger(sql);
      const savedCursor = () =>
        sql<{ last_sequence: number }>`SELECT last_sequence FROM event_cursors`.pipe(
          Effect.map((found) => found.map((row) => row.last_sequence)),
        );
      assert.isUndefined(ledger.cursor);
      assert.isTrue(yield* ledger.claim("a"));
      assert.isFalse(yield* ledger.claim("a"));
      assert.deepStrictEqual(yield* rows(sql, "plugin_hook_claims", "claim_key"), ["a"]);

      yield* ledger.setCursor(5);
      assert.deepStrictEqual(yield* savedCursor(), [5]);
      yield* ledger.setCursor(6);
      assert.deepStrictEqual(yield* savedCursor(), [6]);
    }),
  );

  it.effect("keeps the claim limit across a restart, evicting by timestamp then insertion", () =>
    Effect.gen(function* () {
      const dbPath = yield* tempDbPath;
      yield* reopen(dbPath, (sql) =>
        Effect.gen(function* () {
          yield* sql.withTransaction(
            Effect.forEach(
              Array.from({ length: 2_000 }, (_, index) => index),
              (index) =>
                sql`INSERT INTO plugin_hook_claims (claim_key, claimed_at)
                    VALUES (${`key:${index}`}, '2026-03-01T10:00:00.000Z')`,
              { discard: true },
            ),
          );
          // A row older than the tied ones goes first even though it was inserted last.
          yield* sql`INSERT INTO plugin_hook_claims (claim_key, claimed_at)
                     VALUES ('older', '2026-02-01T00:00:00.000Z')`;
        }),
      );
      yield* reopen(dbPath, (sql) =>
        Effect.gen(function* () {
          const ledger = yield* makeHookLedger(sql);
          yield* TestClock.setTime(Date.parse("2026-03-01T10:00:00.000Z"));
          assert.isTrue(yield* ledger.claim("new"));
          const kept = yield* rows(sql, "plugin_hook_claims", "claim_key");
          assert.lengthOf(kept, 2_000);
          assert.notInclude(kept, "older");
          assert.notInclude(kept, "key:0");
          assert.include(kept, "key:1");
          assert.include(kept, "new");
        }),
      );
      yield* reopen(dbPath, (sql) =>
        Effect.gen(function* () {
          const kept = yield* rows(sql, "plugin_hook_claims", "claim_key");
          assert.lengthOf(kept, 2_000);
          assert.strictEqual(kept.at(-1), "new");
        }),
      );
    }),
  );

  it.effect("moves a changed pull request state to the newest slot and evicts past its limit", () =>
    Effect.gen(function* () {
      const dbPath = yield* tempDbPath;
      yield* reopen(dbPath, (sql) =>
        Effect.gen(function* () {
          const ledger = yield* makeHookLedger(sql);
          yield* sql.withTransaction(
            Effect.forEach(
              Array.from({ length: 5_000 }, (_, index) => index),
              (index) =>
                sql`INSERT INTO plugin_hook_pull_request_states
                      (pull_request_key, state, updated_at)
                    VALUES (${`pr:${index}`}, 'open', '2026-03-01T10:00:00.000Z')`,
              { discard: true },
            ),
          );
          yield* TestClock.setTime(Date.parse("2026-03-01T10:00:00.000Z"));
          // pr:0 changes, so it becomes the newest row; an unchanged state writes nothing.
          yield* ledger.setPullRequestStates([
            ["pr:0", "merged"],
            ["pr:2", "open"],
          ]);
          yield* ledger.setPullRequestStates([["pr:new", "open"]]);
        }),
      );
      yield* reopen(dbPath, (sql) =>
        Effect.gen(function* () {
          const ledger = yield* makeHookLedger(sql);
          const kept = yield* rows(sql, "plugin_hook_pull_request_states", "pull_request_key");
          assert.lengthOf(kept, 5_000);
          assert.notInclude(kept, "pr:1");
          assert.include(kept, "pr:2");
          assert.deepStrictEqual(kept.slice(-2), ["pr:0", "pr:new"]);
          assert.strictEqual(yield* ledger.pullRequestState("pr:0"), "merged");
          assert.isUndefined(yield* ledger.pullRequestState("pr:1"));
        }),
      );
    }),
  );
});

describe("PluginHooks event mapping", () => {
  const readers = (
    state: { thread: OrchestrationV2AppThread | null },
    wanted = true,
  ): HookEventReaders => ({
    thread: () => Effect.succeed(state.thread),
    runMessage: () => Effect.succeed({ role: "user", text: "hi", attachments: [] }),
    reply: (_thread, runId) => Effect.succeed(runId === null ? "Thread reply." : "Turn reply."),
    context: () => Effect.succeed(context),
    wants: () => Effect.succeed(wanted),
  });

  const stored = (sequence: number, event: Record<string, unknown>): OrchestrationV2StoredEvent =>
    ({
      sequence,
      commandId: null,
      event: { id: EventId.make(`event:${sequence}`), threadId, occurredAt: at, ...event },
    }) as unknown as OrchestrationV2StoredEvent;

  it.effect("maps a terminal run once, keyed by run and status, with the turn's reply", () =>
    Effect.gen(function* () {
      const ledger = yield* makeHookLedger(yield* memoryDb);
      const first = yield* hookEventsFor(
        stored(7, { type: "run.updated", payload: run("run:1") }),
        readers({ thread: thread() }),
        ledger,
      );
      assert.lengthOf(first.events, 1);
      assert.strictEqual(first.events[0]!.key, "turn:run:1:completed");
      assert.strictEqual(first.events[0]!.sequence, 7);
      assert.strictEqual(first.events[0]!.payload.type, "turn.completed");
      assert.strictEqual(
        first.events[0]!.payload.type === "turn.completed" && first.events[0]!.payload.reply.text,
        "Turn reply.",
      );

      const running = yield* hookEventsFor(
        stored(8, { type: "run.updated", payload: run("run:1", "running") }),
        readers({ thread: thread() }),
        ledger,
      );
      assert.deepStrictEqual(running.events, []);
    }),
  );

  it.effect("reads nothing for an event no hook listens for", () =>
    Effect.gen(function* () {
      const ledger = yield* makeHookLedger(yield* memoryDb);
      for (const event of [
        { type: "run.updated", payload: run("run:1") },
        { type: "thread.created", payload: thread() },
        { type: "thread.settled", payload: thread() },
      ]) {
        const mapped = yield* hookEventsFor(
          stored(1, event),
          { ...readers({ thread: thread() }, false), reply: () => Effect.die("read") },
          ledger,
        );
        assert.deepStrictEqual(mapped.events, []);
      }
    }),
  );

  it.effect("fires a settled thread once per settlement, whichever event repeats it", () =>
    Effect.gen(function* () {
      const ledger = yield* makeHookLedger(yield* memoryDb);
      const keyOf = (sequence: number) =>
        hookEventsFor(
          stored(sequence, { type: "thread.settled", payload: thread() }),
          readers({ thread: thread() }),
          ledger,
        ).pipe(Effect.map((mapped) => mapped.events[0]?.key));
      assert.strictEqual(yield* keyOf(1), yield* keyOf(2));
    }),
  );

  it.effect("reports a pull request state change once, and never on a replay", () =>
    Effect.gen(function* () {
      const sql = yield* memoryDb;
      const ledger = yield* makeHookLedger(sql);
      const sync = (sequence: number, state: "open" | "merged" | null, state_: typeof ledger) =>
        hookEventsFor(
          stored(sequence, { type: "thread.pull-request-synced", payload: thread() }),
          readers({ thread: thread({ pullRequests: [pullRequest(5, state)] }) }),
          state_,
        ).pipe(
          Effect.tap((mapped) => mapped.afterDispatch),
          Effect.map((mapped) => mapped.events),
        );

      // A pull request seen for the first time with a state has nothing to compare to.
      assert.deepStrictEqual(yield* sync(1, "open", ledger), []);
      const merged = yield* sync(2, "merged", ledger);
      assert.lengthOf(merged, 1);
      const payload = merged[0]!.payload;
      assert.strictEqual(
        payload.type === "pull-request.changed" && payload.pullRequest.state,
        "merged",
      );
      assert.strictEqual(
        payload.type === "pull-request.changed" && payload.pullRequest.previousState,
        "open",
      );
      // The same state again, as a poll or a replay sees it, is not a change.
      assert.deepStrictEqual(yield* sync(3, "merged", ledger), []);
      const restarted = yield* makeHookLedger(sql);
      assert.deepStrictEqual(yield* sync(2, "merged", restarted), []);
    }),
  );

  it.effect("reports a pull request's first state after it was linked without one", () =>
    Effect.gen(function* () {
      const ledger = yield* makeHookLedger(yield* memoryDb);
      const sync = (sequence: number, state: "open" | null) =>
        hookEventsFor(
          stored(sequence, {
            type: "thread.pull-request-link-updated",
            payload: pullRequest(5, state),
          }),
          readers({ thread: thread({ pullRequests: [pullRequest(5, state)] }) }),
          ledger,
        ).pipe(
          Effect.tap((mapped) => mapped.afterDispatch),
          Effect.map((mapped) => mapped.events),
        );
      assert.deepStrictEqual(yield* sync(1, null), []);
      const opened = yield* sync(2, "open");
      assert.lengthOf(opened, 1);
      assert.strictEqual(
        opened[0]!.payload.type === "pull-request.changed" &&
          opened[0]!.payload.pullRequest.previousState,
        null,
      );
    }),
  );
});
