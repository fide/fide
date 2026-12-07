// @effect-diagnostics-next-line nodeBuiltinImport:off -- Short stable SHA-256 ids for ledger keys.
import * as NodeCrypto from "node:crypto";
import {
  CommandId,
  FIDE_PLUGIN_HOOK_TURN_STATUSES,
  type FidePluginHook,
  type FidePluginHookEvent,
  type FidePluginHookPayload,
  type FidePluginMcpServerStatus,
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2StoredEvent,
  type ProjectId,
  type RunId,
  type ThreadId,
  type ThreadPullRequestLink,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { visibleThreadPullRequests } from "@t3tools/shared/threadPullRequests";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import { ServerConfig } from "../../config.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as ProviderInstanceRegistry from "../../provider/ProviderInstanceRegistry.ts";
import { forkParked } from "../../serverActivation.ts";
import {
  clip,
  describeServer,
  hookMatchesPayload,
  pullRequestChangedPayload,
  pullRequestStateChanges,
  renderHookInput,
  threadCreatedPayload,
  threadSettledPayload,
  turnCompletedPayload,
  type HookEventContext,
} from "./PluginHookEvents.ts";
import { installPromptGate, makePromptGate, PROMPT_GATE_DEADLINE } from "./PluginPromptGate.ts";
import { PluginRecord, type ProjectPluginHooks } from "./PluginRecord.ts";
import {
  PluginToolCatalog,
  type PluginHookToolCall,
  type PluginHookToolResult,
} from "./PluginToolCatalog.ts";

// Dispatches plugin hooks (docs/plans/backlog/plugin-hooks.md, 1e step 3). Each committed event
// reaches every enabled, approved hook of its project once, in the background, and a hook's
// failure shows in the thread instead of delaying or retrying anything.

/** A hook's tool call is not retried after this, so the plugin may have finished it anyway. */
export const HOOK_CALL_TIMEOUT = Duration.seconds(30);
const FIRED_LIMIT = 2_000;
const PULL_REQUEST_STATE_LIMIT = 5_000;
/** The cursor is saved this often; a claim saves it too, so a restart replays at most this many. */
const CURSOR_SAVE_EVERY = 100;
const WINDOWS_PER_THREAD = 20;
const CAUSED_LIMIT = 1_000;

export class PluginHookLedgerError extends Schema.TaggedError<PluginHookLedgerError>()(
  "PluginHookLedgerError",
  {
    /** What is wrong and what to change; names the file. */
    problem: Schema.String,
  },
) {
  override get message(): string {
    return this.problem;
  }
}

export interface HookLedgerState {
  /** The stream position every earlier event is dispatched through; undefined before the first run. */
  readonly cursor: number | undefined;
  /** Claimed `event × hook` keys, oldest first; a key here never fires again. */
  readonly fired: ReadonlyArray<string>;
  /** Last seen state of each linked pull request, so a replay sees changes, not just states. */
  readonly pullRequestStates: Readonly<Record<string, string>>;
}

const LedgerFile = Schema.Struct({
  version: Schema.Literal(1),
  cursor: Schema.optionalKey(Schema.Number),
  fired: Schema.Array(Schema.String),
  pullRequestStates: Schema.Record(Schema.String, Schema.String),
});
const decodeLedgerFile = Schema.decodeUnknownEffect(Schema.fromJsonString(LedgerFile));

export interface HookLedgerStorage {
  readonly load: Effect.Effect<HookLedgerState | undefined, PluginHookLedgerError>;
  readonly save: (state: HookLedgerState) => Effect.Effect<void, PluginHookLedgerError>;
}

/**
 * What survives a restart or a projection rebuild: which hook calls were claimed (before the call,
 * so a crash loses a call instead of repeating it) and how far the event stream was read.
 */
export const makeHookLedger = Effect.fn("PluginHooks.makeHookLedger")(function* (
  storage: HookLedgerStorage,
) {
  const loaded = yield* storage.load;
  let cursor = loaded?.cursor;
  let savedCursor = loaded?.cursor;
  const fired: Array<string> = [...(loaded?.fired ?? [])];
  const firedSet = new Set(fired);
  const pullRequestStates = new Map(Object.entries(loaded?.pullRequestStates ?? {}));
  const lock = yield* Semaphore.make(1);

  const snapshot = (): HookLedgerState => ({
    cursor,
    fired: [...fired],
    pullRequestStates: Object.fromEntries(pullRequestStates),
  });
  const persist = Effect.suspend(() => {
    savedCursor = cursor;
    return storage.save(snapshot());
  });

  return {
    /** Undefined on the first run, which starts at the stream's end instead of replaying history. */
    cursor: () => cursor,
    /** Records `key` and saves it; false when an earlier claim already holds it. */
    claim: (key: string) =>
      lock.withPermits(1)(
        Effect.suspend(() => {
          if (firedSet.has(key)) return Effect.succeed(false);
          fired.push(key);
          firedSet.add(key);
          while (fired.length > FIRED_LIMIT) firedSet.delete(fired.shift()!);
          return persist.pipe(Effect.as(true));
        }),
      ),
    setCursor: (sequence: number) =>
      lock.withPermits(1)(
        Effect.suspend(() => {
          cursor = sequence;
          return savedCursor === undefined || sequence - savedCursor >= CURSOR_SAVE_EVERY
            ? persist
            : Effect.void;
        }),
      ),
    flush: lock.withPermits(1)(persist),
    pullRequestState: (key: string): string | undefined => pullRequestStates.get(key),
    setPullRequestStates: (entries: ReadonlyArray<readonly [string, string]>) =>
      lock.withPermits(1)(
        Effect.suspend(() => {
          let changed = false;
          for (const [key, state] of entries) {
            if (pullRequestStates.get(key) === state) continue;
            // Re-inserted last, so the oldest entries are the ones dropped at the limit.
            pullRequestStates.delete(key);
            pullRequestStates.set(key, state);
            changed = true;
          }
          while (pullRequestStates.size > PULL_REQUEST_STATE_LIMIT) {
            pullRequestStates.delete(pullRequestStates.keys().next().value!);
          }
          return changed ? persist : Effect.void;
        }),
      ),
  };
});
export type HookLedger = Effect.Success<ReturnType<typeof makeHookLedger>>;

/** Saves the ledger as `<stateDir>/fide/plugin-hooks.json`; an unreadable file stops hooks. */
const fileStorage = Effect.fn("PluginHooks.fileStorage")(function* () {
  const config = yield* ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const io = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const file = path.join(config.stateDir, "fide", "plugin-hooks.json");
  const unreadable = (detail: string) =>
    new PluginHookLedgerError({
      problem: `${file} ${detail}, so plugin hooks are not running. Fix or delete the file; deleting it forgets which hook calls were made.`,
    });
  return {
    load: Effect.gen(function* () {
      if (!(yield* fs.exists(file).pipe(Effect.mapError((cause) => unreadable(cause.message))))) {
        return undefined;
      }
      const text = yield* fs
        .readFileString(file)
        .pipe(Effect.mapError((cause) => unreadable(cause.message)));
      const decoded = yield* decodeLedgerFile(text).pipe(
        Effect.mapError((cause) => unreadable(`is not a valid hook ledger (${cause.message})`)),
      );
      return {
        cursor: decoded.cursor,
        fired: decoded.fired,
        pullRequestStates: decoded.pullRequestStates,
      } satisfies HookLedgerState;
    }),
    save: (state) =>
      writeFileStringAtomically({
        filePath: file,
        contents: `${JSON.stringify({ version: 1, ...state }, null, 2)}\n`,
      }).pipe(
        Effect.provide(io),
        Effect.mapError(
          (cause) =>
            new PluginHookLedgerError({
              problem: `${file} could not be written (${cause.message}); check that the folder is writable. Plugin hooks stop until it can be.`,
            }),
        ),
      ),
  } satisfies HookLedgerStorage;
});

/** One event for hooks to react to, with where it was committed and where to show a failure. */
export interface HookEvent {
  /** The orchestration event's stream position. */
  readonly sequence: number;
  /** Names the event for dedupe: its id, or for events that repeat, what makes one occurrence. */
  readonly key: string;
  readonly payload: FidePluginHookPayload;
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
  /** The run a failure notice goes under; the thread's latest run when absent. */
  readonly runId: RunId | undefined;
}

export interface PluginHookNotice {
  readonly threadId: ThreadId;
  readonly runId: RunId | undefined;
  /** Keeps one notice from being written twice for the same cause. */
  readonly key: string;
  readonly title: string;
  readonly message: string;
}

export interface HookDispatcherDeps {
  readonly hooksForProject: (
    projectId: ProjectId,
  ) => Effect.Effect<ReadonlyArray<ProjectPluginHooks>, { readonly message: string }>;
  readonly serverStatus: (plugin: string, server: string) => FidePluginMcpServerStatus | undefined;
  readonly callTool: (
    call: PluginHookToolCall,
  ) => Effect.Effect<PluginHookToolResult, { readonly message: string }>;
  readonly ledger: Pick<HookLedger, "claim">;
  readonly latestSequence: Effect.Effect<number>;
  readonly notify: (notice: PluginHookNotice) => Effect.Effect<void>;
  readonly timeout: Duration.Duration;
}

const hookId = (hook: FidePluginHook) =>
  NodeCrypto.createHash("sha256")
    .update(JSON.stringify([hook.event, hook.server, hook.tool, hook.input]))
    .digest("hex")
    .slice(0, 16);

interface HookWindow {
  readonly start: number;
  end: number | undefined;
}

export const makeHookDispatcher = Effect.fn("PluginHooks.makeHookDispatcher")(function* (
  deps: HookDispatcherDeps,
) {
  const background = yield* FiberSet.make<void, never>();
  const announcedReviews = new Set<string>();
  // What a hook's tool does can start runs and threads whose own events must not fire hooks
  // again, or a hook that sends a message would loop. A hook call on a thread covers the stream
  // positions from its event to the call's end; a run or child thread created there is the
  // call's. Other threads a tool touches cannot be attributed to it.
  const windows = new Map<ThreadId, Array<HookWindow>>();
  const causedRuns = new Set<RunId>();
  const causedThreads = new Set<ThreadId>();
  const remember = <A>(set: Set<A>, value: A) => {
    set.add(value);
    if (set.size > CAUSED_LIMIT) set.delete(set.values().next().value!);
  };
  const inWindow = (threadId: ThreadId, sequence: number) =>
    windows
      .get(threadId)
      ?.some(
        (window) => sequence > window.start && (window.end === undefined || sequence <= window.end),
      ) === true;

  /** Call for every stored event, in order, before `dispatch`. */
  const observe = (stored: {
    readonly sequence: number;
    readonly type: string;
    readonly threadId: ThreadId;
    readonly runId?: RunId | undefined;
    readonly parentThreadId?: ThreadId | null | undefined;
  }) => {
    if (stored.type === "run.created" && stored.runId !== undefined) {
      if (inWindow(stored.threadId, stored.sequence)) remember(causedRuns, stored.runId);
    } else if (
      stored.type === "thread.created" &&
      stored.parentThreadId != null &&
      inWindow(stored.parentThreadId, stored.sequence)
    ) {
      remember(causedThreads, stored.threadId);
    }
  };

  const causedByHook = (event: HookEvent) =>
    causedThreads.has(event.threadId) ||
    (event.payload.type === "turn.completed" && causedRuns.has(event.payload.turn.id as RunId));

  const noticeReview = (event: HookEvent, entry: ProjectPluginHooks) => {
    const announced = `${event.threadId}\u0000${entry.plugin}\u0000${entry.fingerprint}`;
    if (announcedReviews.has(announced)) return Effect.void;
    announcedReviews.add(announced);
    return deps.notify({
      threadId: event.threadId,
      runId: event.runId,
      key: `plugin-hooks-review:${entry.plugin}:${entry.fingerprint}`,
      title: `Review ${entry.plugin} hooks`,
      message: `Plugin "${entry.plugin}" has hooks you have not approved, so they did not run. Review them in Settings → Plugins, then approve.`,
    });
  };

  const run = Effect.fn("PluginHooks.run")(function* (
    event: HookEvent,
    plugin: string,
    hook: FidePluginHook,
    input: Readonly<Record<string, unknown>>,
  ) {
    const window: HookWindow = { start: event.sequence, end: undefined };
    const opened = windows.get(event.threadId) ?? [];
    opened.push(window);
    while (opened.length > WINDOWS_PER_THREAD) opened.shift();
    windows.set(event.threadId, opened);
    const noticeKey = `plugin-hook:${plugin}:${hookId(hook)}:${event.key}`;
    const fail = (title: string, message: string) =>
      deps.notify({
        threadId: event.threadId,
        runId: event.runId,
        key: noticeKey,
        title,
        message,
      });
    const what = `its ${hook.event} hook (${hook.tool} on ${hook.server})`;
    yield* Effect.gen(function* () {
      // The plugin may have been turned off, edited, or signed out since the event.
      const current = yield* deps.hooksForProject(event.projectId).pipe(
        Effect.catch((error) =>
          Effect.logWarning("plugin hooks could not be read before a call", {
            plugin,
            problem: error.message,
          }).pipe(Effect.as([] as ReadonlyArray<ProjectPluginHooks>)),
        ),
      );
      const entry = current.find((candidate) => candidate.plugin === plugin);
      if (
        entry === undefined ||
        !entry.hooks.some((candidate) => hookId(candidate) === hookId(hook))
      ) {
        return;
      }
      if (entry.pendingReview) return yield* noticeReview(event, entry);
      const unavailable = describeServer(deps.serverStatus(plugin, hook.server));
      if (unavailable !== undefined) {
        return yield* fail(
          `${plugin} hook did not run`,
          `Plugin "${plugin}" could not run ${what}: server "${hook.server}" ${unavailable}. This event's hook was not run and is not retried.`,
        );
      }
      const outcome = yield* deps
        .callTool({ plugin, server: hook.server, tool: hook.tool, input })
        .pipe(Effect.timeoutOption(deps.timeout), Effect.result);
      if (outcome._tag === "Failure") {
        return yield* fail(
          `${plugin} hook failed`,
          `Plugin "${plugin}" could not run ${what}: ${clip(outcome.failure.message)}. It is not retried.`,
        );
      }
      if (Option.isNone(outcome.success)) {
        return yield* fail(
          `${plugin} hook timed out`,
          `Plugin "${plugin}" did not finish ${what} within ${Duration.toSeconds(deps.timeout)}s. It is not retried, so it may still have completed.`,
        );
      }
      if (outcome.success.value.isError) {
        return yield* fail(
          `${plugin} hook failed`,
          `Plugin "${plugin}" ran ${what}, and the tool reported an error: ${clip(outcome.success.value.text)}`,
        );
      }
    }).pipe(
      Effect.ensuring(
        deps.latestSequence.pipe(
          Effect.tap((sequence) => Effect.sync(() => void (window.end = sequence))),
        ),
      ),
    );
  });

  /** Whether any hook of the project's plugins, approved or not, listens for this event. */
  const wants = (projectId: ProjectId, event: FidePluginHookEvent) =>
    deps.hooksForProject(projectId).pipe(
      Effect.map((entries) =>
        entries.some((entry) => entry.hooks.some((hook) => hook.event === event)),
      ),
      Effect.catch((error) =>
        Effect.logWarning("plugin hooks could not be read", { problem: error.message }).pipe(
          Effect.as(false),
        ),
      ),
    );

  /** Starts each matching hook's call in the background, once; returns without waiting for any. */
  const dispatch = Effect.fn("PluginHooks.dispatch")(function* (event: HookEvent) {
    if (causedByHook(event)) return;
    const entries = yield* deps
      .hooksForProject(event.projectId)
      .pipe(
        Effect.catch((error) =>
          Effect.logWarning("plugin hooks could not be read", { problem: error.message }).pipe(
            Effect.as([] as ReadonlyArray<ProjectPluginHooks>),
          ),
        ),
      );
    for (const entry of entries) {
      const matching = entry.hooks.filter((hook) => hookMatchesPayload(hook, event.payload));
      if (matching.length === 0) continue;
      if (entry.pendingReview) {
        yield* noticeReview(event, entry);
        continue;
      }
      for (const hook of matching) {
        const claimed = yield* deps.ledger.claim(
          `${event.key}\u0000${entry.plugin}\u0000${hookId(hook)}`,
        );
        if (!claimed) continue;
        const rendered = renderHookInput(hook.input, event.payload);
        // A path with no value (a thread with no Linear link) is not a failure.
        if (rendered.kind === "skip") continue;
        yield* run(event, entry.plugin, hook, rendered.input).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("plugin hook call failed unexpectedly", {
              plugin: entry.plugin,
              cause,
            }),
          ),
          FiberSet.run(background),
        );
      }
    }
  });

  return { observe, wants, dispatch, drain: FiberSet.awaitEmpty(background) };
});
export type HookDispatcher = Effect.Success<ReturnType<typeof makeHookDispatcher>>;

/** What mapping a stored event to hook events reads; the layer backs it with the projections. */
export interface HookEventReaders {
  readonly thread: (threadId: ThreadId) => Effect.Effect<OrchestrationV2AppThread | null>;
  readonly runMessage: (
    threadId: ThreadId,
    runId: RunId,
  ) => Effect.Effect<
    Pick<OrchestrationV2ConversationMessage, "role" | "text" | "attachments"> | undefined
  >;
  /** The agent's last message in the run, or in the thread when `runId` is null. */
  readonly reply: (threadId: ThreadId, runId: RunId | null) => Effect.Effect<string | null>;
  /** The thread's project and provider driver; null when the project is gone. */
  readonly context: (thread: OrchestrationV2AppThread) => Effect.Effect<HookEventContext | null>;
  readonly wants: (projectId: ProjectId, event: FidePluginHookEvent) => Effect.Effect<boolean>;
}

const pullRequestKey = (
  threadId: ThreadId,
  link: Pick<ThreadPullRequestLink, "host" | "repository" | "number">,
) => `${threadId}\u0000${link.host}\u0000${link.repository}\u0000${link.number}`;

const isHookTurnStatus = (status: string) =>
  (FIDE_PLUGIN_HOOK_TURN_STATUSES as ReadonlyArray<string>).includes(status);

/**
 * The hook events one stored event stands for, plus what to record once they are dispatched.
 * `thread.settled` is the event `ThreadSettlementService` also acts on (its settle script), so a
 * hook and a project's settle action share one definition of settled.
 */
export const hookEventsFor = Effect.fn("PluginHooks.hookEventsFor")(function* (
  stored: OrchestrationV2StoredEvent,
  readers: HookEventReaders,
  ledger: Pick<HookLedger, "pullRequestState" | "setPullRequestStates">,
) {
  const { event, sequence } = stored;
  const none = { events: [] as ReadonlyArray<HookEvent>, afterDispatch: Effect.void };
  const stamp = { id: event.id as string, occurredAt: event.occurredAt };
  switch (event.type) {
    case "thread.created": {
      const thread = event.payload;
      if (!(yield* readers.wants(thread.projectId, "thread.created"))) return none;
      const context = yield* readers.context(thread);
      if (context === null) return none;
      return {
        ...none,
        events: [
          {
            sequence,
            key: event.id,
            projectId: thread.projectId,
            threadId: thread.id,
            runId: undefined,
            payload: threadCreatedPayload({ event: stamp, thread, context }),
          },
        ],
      };
    }
    case "thread.settled": {
      const thread = event.payload;
      if (!(yield* readers.wants(thread.projectId, "thread.settled"))) return none;
      const context = yield* readers.context(thread);
      if (context === null) return none;
      const settledAt = thread.settledAt === null ? null : DateTime.formatIso(thread.settledAt);
      return {
        ...none,
        events: [
          {
            sequence,
            // A repeated `thread.settled` keeps `settledAt`: one firing per settlement.
            key: settledAt === null ? event.id : `settled:${thread.id}:${settledAt}`,
            projectId: thread.projectId,
            threadId: thread.id,
            runId: undefined,
            payload: threadSettledPayload({
              event: stamp,
              thread,
              context,
              finalReplyText: yield* readers.reply(thread.id, null),
            }),
          },
        ],
      };
    }
    case "run.updated": {
      const run = event.payload;
      if (!isHookTurnStatus(run.status)) return none;
      const thread = yield* readers.thread(run.threadId);
      if (thread === null || !(yield* readers.wants(thread.projectId, "turn.completed"))) {
        return none;
      }
      const context = yield* readers.context(thread);
      if (context === null) return none;
      const payload = turnCompletedPayload({
        event: stamp,
        run,
        thread,
        // A run whose message is gone cannot be a compaction.
        userMessage: (yield* readers.runMessage(run.threadId, run.id)) ?? {
          role: "user",
          text: "",
          attachments: [],
        },
        context,
        finalReplyText: yield* readers.reply(run.threadId, run.id),
      });
      if (payload === undefined) return none;
      return {
        ...none,
        events: [
          {
            sequence,
            // A run reports its terminal status again when its delegated work finishes.
            key: `turn:${run.id}:${run.status}`,
            projectId: thread.projectId,
            threadId: thread.id,
            runId: run.id,
            payload,
          },
        ],
      };
    }
    case "thread.pull-request-synced":
    case "thread.pull-request-link-updated": {
      const thread = yield* readers.thread(event.threadId);
      if (thread === null) return none;
      const links = visibleThreadPullRequests(thread.pullRequests ?? []);
      const recorded = links.map(
        (link) => [pullRequestKey(thread.id, link), link.snapshot?.state ?? "none"] as const,
      );
      const remember = Effect.suspend(() => ledger.setPullRequestStates(recorded));
      if (!(yield* readers.wants(thread.projectId, "pull-request.changed"))) {
        return { ...none, afterDispatch: remember };
      }
      // The state each link had when last seen; a link not seen before has no change to report.
      const before = links.map((link): ThreadPullRequestLink => {
        const known = ledger.pullRequestState(pullRequestKey(thread.id, link));
        if (known === undefined || link.snapshot === null) return link;
        return {
          ...link,
          snapshot:
            known === "none"
              ? null
              : { ...link.snapshot, state: known as "open" | "closed" | "merged" },
        };
      });
      const changes = pullRequestStateChanges(before, links);
      const context = changes.length === 0 ? null : yield* readers.context(thread);
      if (context === null) return { ...none, afterDispatch: remember };
      return {
        events: changes.map((change): HookEvent => ({
          sequence,
          key: `${event.id}\u0000${pullRequestKey(thread.id, change.link)}`,
          projectId: thread.projectId,
          threadId: thread.id,
          runId: undefined,
          payload: pullRequestChangedPayload({ event: stamp, thread, context, change }),
        })),
        afterDispatch: remember,
      };
    }
    default:
      return none;
  }
});

/** Runs plugin hooks as Fide's events happen; mounted with the plugin layers. */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const record = yield* PluginRecord;
    const catalog = yield* PluginToolCatalog;
    const eventSink = yield* EventSink.EventSinkV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const projects = yield* ProjectStore.ProjectStoreV2;
    const registry = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
    const ids = yield* IdAllocator.IdAllocatorV2;
    const ledgerResult = yield* Effect.result(
      Effect.flatMap(fileStorage(), (storage) => makeHookLedger(storage)),
    );

    const readContext = Effect.fn("PluginHooks.readContext")(function* (
      thread: OrchestrationV2AppThread,
    ) {
      const project = yield* projects.get(thread.projectId);
      if (Option.isNone(project)) return null;
      const instance = yield* registry.getInstance(thread.modelSelection.instanceId);
      return {
        project: { id: project.value.projectId, title: project.value.title },
        driver: instance?.driverKind ?? null,
      } satisfies HookEventContext;
    });

    const readers: HookEventReaders = {
      thread: (threadId) => projections.findThread(threadId).pipe(Effect.orElseSucceed(() => null)),
      runMessage: (threadId, runId) =>
        projections.getRunMessage(threadId, runId).pipe(Effect.orElseSucceed(() => undefined)),
      reply: (threadId, runId) =>
        projections
          .getTimelinePage(threadId, {
            view: "messages",
            beforePosition: Number.POSITIVE_INFINITY,
            limit: 50,
          })
          .pipe(
            Effect.map((page) => {
              const reply = page.items.findLast(
                ({ item }) =>
                  item.type === "assistant_message" &&
                  item.delivery !== "async" &&
                  (runId === null || item.runId === runId),
              )?.item;
              return reply?.type === "assistant_message" ? reply.text : null;
            }),
            Effect.orElseSucceed(() => null),
          ),
      context: (thread) => readContext(thread).pipe(Effect.orElseSucceed(() => null)),
      wants: (projectId, hookEvent) =>
        record.hooksForProject(projectId).pipe(
          Effect.map((entries) =>
            entries.some((entry) => entry.hooks.some((hook) => hook.event === hookEvent)),
          ),
          Effect.orElseSucceed(() => false),
        ),
    };

    const notify = Effect.fn("PluginHooks.notify")(
      function* (notice: PluginHookNotice) {
        const { threadId } = notice;
        const records = yield* projections.getThreadRecords(threadId, ["runs"]);
        const run =
          notice.runId === undefined
            ? records.runs.toSorted((left, right) => right.ordinal - left.ordinal)[0]
            : records.runs.find((candidate) => candidate.id === notice.runId);
        if (run === undefined || run.providerThreadId === null) {
          yield* Effect.logWarning("a plugin hook notice has no run to show under", {
            threadId,
            title: notice.title,
          });
          return;
        }
        const now = yield* DateTime.now;
        const commandId = CommandId.make(`command:plugin-hook:${notice.key}`);
        yield* eventSink.write({
          events: [
            {
              id: yield* ids.allocate.event({ threadId, commandId }),
              type: "turn-item.updated",
              threadId,
              runId: run.id,
              ...(run.rootNodeId === null ? {} : { nodeId: run.rootNodeId }),
              providerInstanceId: run.providerInstanceId,
              occurredAt: now,
              payload: {
                id: ids.derive.runSignalTurnItem({ runId: run.id, signal: notice.key }),
                threadId,
                runId: run.id,
                nodeId: run.rootNodeId,
                providerThreadId: run.providerThreadId,
                providerTurnId: null,
                nativeItemRef: null,
                parentItemId: null,
                // EventSink allocates the real position.
                ordinal: 0,
                status: "completed",
                type: "system_notice",
                level: "warning",
                title: notice.title,
                message: notice.message,
                startedAt: now,
                completedAt: now,
                updatedAt: now,
              },
            },
          ],
        });
      },
      (effect, notice) =>
        effect.pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("a plugin hook notice could not be written", {
              threadId: notice.threadId,
              cause,
            }),
          ),
        ),
    );

    // Gating a prompt keeps no ledger, so an unreadable ledger leaves it running.
    yield* installPromptGate(
      makePromptGate({
        hooksForProject: record.hooksForProject,
        serverStatus: catalog.serverStatus,
        callTool: catalog.callHookTool,
        readThread: readers.thread,
        readContext: readers.context,
        notify,
        timeout: PROMPT_GATE_DEADLINE,
      }),
    );

    if (ledgerResult._tag === "Failure") {
      yield* Effect.logError(ledgerResult.failure.message);
      return;
    }
    const ledger = ledgerResult.success;

    const dispatcher = yield* makeHookDispatcher({
      hooksForProject: record.hooksForProject,
      serverStatus: catalog.serverStatus,
      callTool: catalog.callHookTool,
      ledger,
      latestSequence: eventSink.latestSequence().pipe(Effect.orElseSucceed(() => 0)),
      notify,
      timeout: HOOK_CALL_TIMEOUT,
    });

    yield* forkParked(
      Effect.gen(function* () {
        let cursor = ledger.cursor();
        if (cursor === undefined) {
          // First run: hooks react to what happens from now on, never to history. Pull requests
          // that already have a state keep it as their starting point.
          cursor = yield* eventSink.latestSequence();
          const threads = yield* projections.getThreadsWithPullRequests();
          yield* ledger.setPullRequestStates(
            threads.flatMap((thread) =>
              visibleThreadPullRequests(thread.pullRequests ?? []).map(
                (link) =>
                  [pullRequestKey(thread.id, link), link.snapshot?.state ?? "none"] as const,
              ),
            ),
          );
          yield* ledger.setCursor(cursor);
          yield* ledger.flush;
        }
        yield* Stream.runForEach(
          eventSink.stream({ afterSequence: cursor }),
          Effect.fn("PluginHooks.processEvent")(
            function* (stored) {
              dispatcher.observe({
                sequence: stored.sequence,
                type: stored.event.type,
                threadId: stored.event.threadId,
                runId: stored.event.type === "run.created" ? stored.event.payload.id : undefined,
                parentThreadId:
                  stored.event.type === "thread.created"
                    ? stored.event.payload.lineage.parentThreadId
                    : undefined,
              });
              const { events, afterDispatch } = yield* hookEventsFor(stored, readers, ledger);
              for (const hookEvent of events) yield* dispatcher.dispatch(hookEvent);
              yield* afterDispatch;
              yield* ledger.setCursor(stored.sequence);
            },
            Effect.catchCause((cause) =>
              Effect.logWarning("plugin hooks could not process an event", { cause }),
            ),
          ),
        );
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logError("plugin hooks stopped; restart Fide to run them again", { cause }),
        ),
      ),
    );
    yield* Effect.addFinalizer(() => ledger.flush.pipe(Effect.ignore));
  }),
);
