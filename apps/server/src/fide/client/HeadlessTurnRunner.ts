import {
  CommandId,
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
  managedRuntimeModeDenial,
  type AuthMcpClientAccess,
  type FideClientProjectEntry,
  type FideClientThreadVisibility,
  type ModelSelection,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
  type RuntimeMode,
} from "@t3tools/contracts";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import { coalesceThreadLiveStream } from "../../orchestration-v2/ThreadLiveEventCoalescer.ts";
import * as ThreadLaunchService from "../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { ExternalThreadScopeStore } from "../mcp/ExternalThreadScopeStore.ts";
import { FideRemoteMcpTurnGate } from "../providerTurnGuard.ts";
import { FideTurnGate } from "../turnGate.ts";
import { ClientAccessStore } from "./ClientAccessStore.ts";
import { ExternalTurnRegistry } from "./ExternalTurnRegistry.ts";
import { clampAccessToRuntimeMode, runtimeModeWithinCap } from "./McpKeyAuth.ts";
import {
  buildHistoryTurns,
  createHeadlessRunProjector,
  formatMetadataHeader,
  type HeadlessHistoryTurn,
  type HeadlessOrchestrationEvent,
  type HeadlessStreamEvent,
} from "./HeadlessStreamProjector.ts";

export type HeadlessTurnErrorCode =
  | "PROJECT_NOT_ENABLED"
  | "MODEL_NOT_CONFIGURED"
  | "RUNTIME_MODE_UNSUPPORTED"
  | "ACCESS_DENIED"
  | "PERSONAL_OAUTH_CONCURRENCY_LIMIT"
  | "THREAD_NOT_FOUND"
  | "THREAD_BUSY"
  | "NO_ACTIVE_RUN"
  | "RUN_NOT_FOUND"
  | "TURN_FAILED";

export class HeadlessTurnError extends Schema.TaggedError<HeadlessTurnError>()(
  "HeadlessTurnError",
  {
    code: Schema.Literals([
      "PROJECT_NOT_ENABLED",
      "MODEL_NOT_CONFIGURED",
      "RUNTIME_MODE_UNSUPPORTED",
      "ACCESS_DENIED",
      "PERSONAL_OAUTH_CONCURRENCY_LIMIT",
      "THREAD_NOT_FOUND",
      "THREAD_BUSY",
      "NO_ACTIVE_RUN",
      "RUN_NOT_FOUND",
      "TURN_FAILED",
    ]),
    message: Schema.String,
  },
) {}

const isRunNotFound = Schema.is(ThreadManagement.ThreadManagementRunNotFoundError);

/** A queued run also holds the thread: a client turn would only queue behind it. */
const isBusyRun = (run: OrchestrationV2Run): boolean =>
  run.status === "queued" || ThreadManagement.isActiveRun(run);

export interface DispatchedHeadlessTurn {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly afterSequence: number;
  readonly turnLimitSeconds: number;
}

export class HeadlessTurnRunner extends Context.Service<
  HeadlessTurnRunner,
  {
    readonly ensureThread: (input: {
      readonly projectId: ProjectId;
      readonly threadId?: ThreadId | undefined;
      readonly title?: string | undefined;
      /**
       * Makes a new-thread launch idempotent: a retry with the same key lands in the thread the
       * first attempt created. Ignored when `threadId` is given.
       */
      readonly idempotencyKey?: string | undefined;
      readonly callerAccess?: AuthMcpClientAccess | undefined;
      readonly threadVisibility?: FideClientThreadVisibility | undefined;
      readonly credentialId?: string | undefined;
    }) => Effect.Effect<ThreadId, HeadlessTurnError>;
    readonly dispatchTurn: (input: {
      readonly projectId: ProjectId;
      readonly threadId: ThreadId;
      readonly text: string;
      readonly messageId?: string | undefined;
      readonly metadata?: Readonly<Record<string, unknown>> | undefined;
      readonly callerAccess?: AuthMcpClientAccess | undefined;
      readonly threadVisibility?: FideClientThreadVisibility | undefined;
      readonly credentialId?: string | undefined;
    }) => Effect.Effect<DispatchedHeadlessTurn, HeadlessTurnError>;
    readonly streamRun: (input: {
      readonly projectId: ProjectId;
      readonly threadId: ThreadId;
      readonly runId: RunId;
      readonly afterSequence: number;
      readonly turnLimitSeconds: number;
    }) => Stream.Stream<HeadlessStreamEvent>;
    /** With `runId`, attaches only to that run and fails `NO_ACTIVE_RUN` once it has ended. */
    readonly subscribeActiveRun: (input: {
      readonly projectId: ProjectId;
      readonly threadId: ThreadId;
      readonly runId?: RunId | undefined;
      readonly threadVisibility?: FideClientThreadVisibility | undefined;
      readonly credentialId?: string | undefined;
    }) => Effect.Effect<
      {
        readonly runId: RunId;
        readonly status: OrchestrationV2Run["status"];
        readonly stream: Stream.Stream<HeadlessStreamEvent>;
      },
      HeadlessTurnError
    >;
    /** With `runId`, interrupts only that run and never a later one in the same thread. */
    readonly cancelRun: (input: {
      readonly projectId: ProjectId;
      readonly threadId: ThreadId;
      readonly runId?: RunId | undefined;
      readonly callerAccess?: AuthMcpClientAccess | undefined;
      readonly threadVisibility?: FideClientThreadVisibility | undefined;
      readonly credentialId?: string | undefined;
    }) => Effect.Effect<
      { readonly runId: RunId | null; readonly status: string },
      HeadlessTurnError
    >;
    readonly getHistory: (input: {
      readonly projectId: ProjectId;
      readonly threadId: ThreadId;
      /** Loads tool outputs the projection omitted for size; defaults to `true`. */
      readonly includeOmittedToolOutputs?: boolean | undefined;
      readonly threadVisibility?: FideClientThreadVisibility | undefined;
      readonly credentialId?: string | undefined;
    }) => Effect.Effect<ReadonlyArray<HeadlessHistoryTurn>, HeadlessTurnError>;
  }
>()("t3/fide/client/HeadlessTurnRunner") {
  static readonly layer = Layer.effect(
    HeadlessTurnRunner,
    Effect.gen(function* () {
      const accessStore = yield* ClientAccessStore;
      const projectStore = yield* ProjectStore.ProjectStoreV2;
      const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
      const serverSettings = yield* ServerSettings.ServerSettingsService;
      const threadLaunch = yield* ThreadLaunchService.ThreadLaunchService;
      const threadManagement = yield* ThreadManagement.ThreadManagementService;
      const remoteTurnGate = yield* Effect.serviceOption(FideRemoteMcpTurnGate);
      // The server provides it; upstream-shaped unit tests run without it.
      const externalThreads = yield* Effect.serviceOption(ExternalThreadScopeStore);
      const externalTurnRegistry = yield* Effect.serviceOption(ExternalTurnRegistry);
      const storeFailure = (error: { readonly problem: string }) =>
        new HeadlessTurnError({ code: "TURN_FAILED", message: error.problem });
      // By default ("own-threads") external clients only touch threads A2A or the Client API started;
      // keys explicitly configured with "all-threads" can access any thread in scope.
      const requireVisibleThread = (
        threadId: ThreadId,
        visibility: FideClientThreadVisibility | undefined,
        credentialId: string | undefined,
      ) =>
        visibility === "all-threads" || Option.isNone(externalThreads)
          ? Effect.void
          : (credentialId !== undefined
              ? externalThreads.value.isOwnedBy(threadId, credentialId)
              : externalThreads.value.isExternal(threadId)
            ).pipe(
              Effect.mapError(storeFailure),
              Effect.flatMap((visible) =>
                visible
                  ? Effect.void
                  : Effect.fail(
                      new HeadlessTurnError({
                        code: "THREAD_NOT_FOUND",
                        message:
                          "External clients with own-threads visibility can only access threads they created.",
                      }),
                    ),
              ),
            );
      const requireWriteCap = (
        callerAccess: AuthMcpClientAccess | undefined,
        projectCeiling: RuntimeMode,
      ): Effect.Effect<RuntimeMode, HeadlessTurnError> => {
        const effective = clampAccessToRuntimeMode(callerAccess, projectCeiling);
        if (effective === null) {
          return Effect.fail(
            new HeadlessTurnError({
              code: "ACCESS_DENIED",
              message: "Read-only credentials cannot start or modify threads.",
            }),
          );
        }
        const denial = managedRuntimeModeDenial(serverSettings.managedPolicy, effective);
        if (denial !== undefined) {
          return Effect.fail(
            new HeadlessTurnError({
              code: "RUNTIME_MODE_UNSUPPORTED",
              message: denial,
            }),
          );
        }
        return Effect.succeed(effective);
      };
      const resolveTurnGate = Effect.gen(function* () {
        if (Option.isSome(remoteTurnGate)) return remoteTurnGate.value;
        return yield* FideTurnGate;
      });

      const resolveEnabledProject = Effect.fn("HeadlessTurnRunner.resolveEnabledProject")(
        function* (projectId: ProjectId) {
          const entryOpt = yield* accessStore.get(projectId).pipe(
            Effect.mapError(
              () =>
                new HeadlessTurnError({
                  code: "PROJECT_NOT_ENABLED",
                  message: "Could not read Client API settings for this project.",
                }),
            ),
          );
          if (Option.isNone(entryOpt) || !entryOpt.value.enabled) {
            return yield* new HeadlessTurnError({
              code: "PROJECT_NOT_ENABLED",
              message: "Client API is not enabled for this project.",
            });
          }
          const entry: FideClientProjectEntry = entryOpt.value;
          const projectOpt = yield* projectStore.getShell(projectId).pipe(
            Effect.mapError(
              () =>
                new HeadlessTurnError({
                  code: "PROJECT_NOT_ENABLED",
                  message: "Project could not be loaded.",
                }),
            ),
          );
          if (Option.isNone(projectOpt)) {
            return yield* new HeadlessTurnError({
              code: "PROJECT_NOT_ENABLED",
              message: "Project does not exist.",
            });
          }
          const project = projectOpt.value;
          const settings = yield* serverSettings.getSettings.pipe(
            Effect.mapError(
              () =>
                new HeadlessTurnError({
                  code: "PROJECT_NOT_ENABLED",
                  message: "Could not read server settings.",
                }),
            ),
          );
          const modelSelection: ModelSelection | null =
            entry.modelSelection ??
            resolveProjectSettings(settings, project.id, project).settings.defaultModelSelection;
          if (modelSelection === null) {
            return yield* new HeadlessTurnError({
              code: "MODEL_NOT_CONFIGURED",
              message: "Project has no model configured for external clients.",
            });
          }
          const providers = yield* providerRegistry.getProviders;
          const provider = providers.find((p) => p.instanceId === modelSelection.instanceId);
          if (provider === undefined) {
            return yield* new HeadlessTurnError({
              code: "MODEL_NOT_CONFIGURED",
              message: "The configured model provider is not available on this environment.",
            });
          }
          const supported = provider.supportedRuntimeModes;
          if (
            supported !== undefined &&
            supported.length > 0 &&
            !supported.includes(entry.runtimeMode)
          ) {
            return yield* new HeadlessTurnError({
              code: "RUNTIME_MODE_UNSUPPORTED",
              message: `Configured runtime mode ${entry.runtimeMode} is not supported by this provider.`,
            });
          }
          const denial = managedRuntimeModeDenial(serverSettings.managedPolicy, entry.runtimeMode);
          if (denial !== undefined) {
            return yield* new HeadlessTurnError({
              code: "RUNTIME_MODE_UNSUPPORTED",
              message: denial,
            });
          }
          return {
            entry,
            project,
            modelSelection,
            runtimeMode: entry.runtimeMode as RuntimeMode,
          };
        },
      );

      const loadProjectThread = Effect.fn("HeadlessTurnRunner.loadProjectThread")(function* (
        projectId: ProjectId,
        threadId: ThreadId,
      ) {
        return yield* threadManagement
          .getProjectThreadRecords({ projectId, threadId }, ["runs", "messages", "turnItems"])
          .pipe(
            Effect.mapError(
              () =>
                new HeadlessTurnError({
                  code: "THREAD_NOT_FOUND",
                  message: `Thread ${threadId} was not found in this project.`,
                }),
            ),
          );
      });

      const interruptSafely = (projectId: ProjectId, threadId: ThreadId, runId: RunId) =>
        randomUuidV4.pipe(
          Effect.flatMap((id) =>
            threadManagement.interruptThread({
              projectId,
              threadId,
              runId,
              commandId: CommandId.make(id),
            }),
          ),
          Effect.ignore,
        );

      const streamRunImpl = (input: {
        readonly projectId: ProjectId;
        readonly threadId: ThreadId;
        readonly runId: RunId;
        readonly afterSequence: number;
        readonly turnLimitSeconds: number;
      }): Stream.Stream<HeadlessStreamEvent> =>
        Stream.unwrap(
          Effect.sync(() => {
            const projector = createHeadlessRunProjector(input.threadId, input.runId);
            const rawEvents = threadManagement
              .streamStoredEventsFrom({
                threadId: input.threadId,
                afterSequence: input.afterSequence,
              })
              .pipe(
                Stream.map(({ sequence, event }) => ({ kind: "event" as const, sequence, event })),
              );
            const coalesced = coalesceThreadLiveStream(rawEvents);

            let waitingTriggered = false;
            let finished = false;
            const startedEvent: HeadlessStreamEvent = {
              type: "run.started",
              threadId: input.threadId,
              runId: input.runId,
            };

            const eventStream = coalesced.pipe(
              Stream.mapEffect((item) =>
                Effect.gen(function* () {
                  if (item.kind !== "event")
                    return { events: [] as ReadonlyArray<HeadlessStreamEvent>, stop: false };
                  const result = projector.push(item.event as HeadlessOrchestrationEvent);
                  if (result.waitingDetected && !waitingTriggered) {
                    waitingTriggered = true;
                    yield* interruptSafely(input.projectId, input.threadId, input.runId);
                    return {
                      events: [
                        ...result.events,
                        {
                          type: "run.failed" as const,
                          threadId: input.threadId,
                          runId: input.runId,
                          code: "WAITING_FOR_APPROVAL",
                          message: "Turn paused for interactive approval and was stopped.",
                        },
                      ],
                      stop: true,
                    };
                  }
                  return { events: result.events, stop: result.terminal };
                }),
              ),
              Stream.tap((batch) =>
                Effect.sync(() => {
                  if (batch.stop) finished = true;
                }),
              ),
              Stream.takeUntil((batch) => batch.stop),
              Stream.map((batch) => batch.events),
              Stream.flattenIterable,
            );

            // Enforce turn-limit deadline on the stream as well as server-side watchdog.
            let timedOut = false;
            const deadline = Effect.sleep(Duration.seconds(input.turnLimitSeconds)).pipe(
              Effect.andThen(
                Effect.sync(() => {
                  timedOut = true;
                }),
              ),
              Effect.andThen(interruptSafely(input.projectId, input.threadId, input.runId)),
            );
            const runFailed = (code: string, message: string): HeadlessStreamEvent => ({
              type: "run.failed",
              threadId: input.threadId,
              runId: input.runId,
              code,
              message,
            });
            // Every stream ends with a terminal event, so a client never waits on a silent close.
            const closing = (): ReadonlyArray<HeadlessStreamEvent> => {
              if (finished) return [];
              if (timedOut) {
                return [
                  runFailed(
                    "TURN_LIMIT_EXCEEDED",
                    `Turn exceeded the ${input.turnLimitSeconds}s limit and was stopped.`,
                  ),
                ];
              }
              // The run itself keeps going on the server; only this view of it was lost.
              return [
                runFailed(
                  "STREAM_FAILED",
                  "Lost the run's live updates. It may still be running; reattach or reload history.",
                ),
              ];
            };
            const withTimeout = eventStream.pipe(
              Stream.interruptWhen(deadline),
              Stream.catch((error) =>
                Stream.fromEffect(Effect.logWarning("Client API run stream failed.", error)).pipe(
                  Stream.drain,
                ),
              ),
              Stream.concat(Stream.suspend(() => Stream.fromIterable(closing()))),
            );

            return Stream.concat(Stream.make(startedEvent), withTimeout);
          }),
        );

      return HeadlessTurnRunner.of({
        ensureThread: Effect.fn("HeadlessTurnRunner.ensureThread")(function* (input) {
          const { modelSelection, runtimeMode: projectCeiling } = yield* resolveEnabledProject(
            input.projectId,
          );
          const effectiveRuntimeMode = yield* requireWriteCap(input.callerAccess, projectCeiling);
          if (input.threadId !== undefined) {
            yield* requireVisibleThread(input.threadId, input.threadVisibility, input.credentialId);
            const records = yield* loadProjectThread(input.projectId, input.threadId);
            if (records.thread.deletedAt !== null || records.thread.archivedAt !== null) {
              return yield* new HeadlessTurnError({
                code: "THREAD_NOT_FOUND",
                message: `Thread ${input.threadId} is archived or deleted.`,
              });
            }
            if (!runtimeModeWithinCap(records.thread.runtimeMode, effectiveRuntimeMode)) {
              return yield* new HeadlessTurnError({
                code: "ACCESS_DENIED",
                message: `Thread ${input.threadId} runs in ${records.thread.runtimeMode} mode, which exceeds this credential's ${effectiveRuntimeMode} limit.`,
              });
            }
            return input.threadId;
          }
          const gate = yield* resolveTurnGate;
          yield* gate.checkTarget({ instanceId: modelSelection.instanceId }).pipe(
            Effect.mapError(
              (err) =>
                new HeadlessTurnError({
                  code: "MODEL_NOT_CONFIGURED",
                  message: err.message,
                }),
            ),
          );
          const launched = yield* threadLaunch
            .launch({
              commandId: CommandId.make(
                input.idempotencyKey === undefined
                  ? yield* randomUuidV4
                  : `fcli-launch:${input.projectId}:${input.idempotencyKey}`,
              ),
              projectId: input.projectId,
              title: input.title?.trim() || "Client conversation",
              generateTitle: input.title === undefined,
              modelSelection,
              runtimeMode: effectiveRuntimeMode,
              interactionMode: "default",
              workspaceStrategy: { type: "root" },
              createdBy: "user",
              creationSource: "server",
            })
            .pipe(
              Effect.provideService(FideTurnGate, gate),
              Effect.mapError(
                () =>
                  new HeadlessTurnError({
                    code: "TURN_FAILED",
                    message: "Could not start a new thread for this project.",
                  }),
              ),
            );
          if (Option.isSome(externalThreads)) {
            yield* externalThreads.value
              .markExternal(launched.threadId, input.credentialId)
              .pipe(Effect.mapError(storeFailure));
          }
          return launched.threadId;
        }),

        dispatchTurn: Effect.fn("HeadlessTurnRunner.dispatchTurn")(function* (input) {
          const { entry, runtimeMode: projectCeiling } = yield* resolveEnabledProject(
            input.projectId,
          );
          const effectiveRuntimeMode = yield* requireWriteCap(input.callerAccess, projectCeiling);
          yield* requireVisibleThread(input.threadId, input.threadVisibility, input.credentialId);
          const records = yield* loadProjectThread(input.projectId, input.threadId);
          if (records.thread.deletedAt !== null || records.thread.archivedAt !== null) {
            return yield* new HeadlessTurnError({
              code: "THREAD_NOT_FOUND",
              message: `Thread ${input.threadId} is archived or deleted.`,
            });
          }
          if (!runtimeModeWithinCap(records.thread.runtimeMode, effectiveRuntimeMode)) {
            return yield* new HeadlessTurnError({
              code: "ACCESS_DENIED",
              message: `Thread ${input.threadId} runs in ${records.thread.runtimeMode} mode, which exceeds this credential's ${effectiveRuntimeMode} limit.`,
            });
          }

          // Idempotency check before busy check: a retry with the same messageId returns that run.
          const clientMessageId = input.messageId?.trim() || undefined;
          if (clientMessageId !== undefined) {
            const existingRun = records.runs.find((run) => run.userMessageId === clientMessageId);
            if (existingRun !== undefined) {
              return {
                threadId: input.threadId,
                runId: existingRun.id,
                afterSequence: 0,
                turnLimitSeconds: entry.turnLimitSeconds,
              };
            }
          }

          if (records.runs.some(isBusyRun)) {
            return yield* new HeadlessTurnError({
              code: "THREAD_BUSY",
              message: "Another turn is already running in this thread.",
            });
          }

          const afterSequence = yield* threadManagement.getThreadEventSequence(input.threadId).pipe(
            Effect.mapError(
              () =>
                new HeadlessTurnError({
                  code: "TURN_FAILED",
                  message: "Could not read this thread's event position.",
                }),
            ),
          );

          const header = formatMetadataHeader(input.metadata);
          const fullText = `${header}${input.text}`;
          const messageId = MessageId.make(clientMessageId ?? (yield* randomUuidV4));
          const commandId = CommandId.make(
            clientMessageId === undefined
              ? yield* randomUuidV4
              : `fcli:${input.projectId}:${input.threadId}:${clientMessageId}`,
          );

          const gate = yield* resolveTurnGate;
          yield* gate.checkTarget({ threadId: input.threadId }).pipe(
            Effect.mapError(
              (err) =>
                new HeadlessTurnError({
                  code: "MODEL_NOT_CONFIGURED",
                  message: err.message,
                }),
            ),
          );

          const leaseId = yield* randomUuidV4;
          const releaseSlot = Option.isSome(externalTurnRegistry)
            ? yield* externalTurnRegistry.value
                .acquirePersonalOAuthSlot({
                  instanceId: records.thread.modelSelection.instanceId,
                  leaseId,
                })
                .pipe(
                  Effect.mapError(
                    (err) =>
                      new HeadlessTurnError({
                        code: "PERSONAL_OAUTH_CONCURRENCY_LIMIT",
                        message: err.message,
                      }),
                  ),
                )
            : Effect.void;

          const sent = yield* threadManagement
            .sendToThread({
              projectId: input.projectId,
              threadId: input.threadId,
              commandId,
              messageId,
              text: fullText,
              attachments: [],
              mode: "auto",
              createdBy: "user",
              creationSource: "server",
            })
            .pipe(
              Effect.provideService(FideTurnGate, gate),
              Effect.onExit((exit) => (Exit.isFailure(exit) ? releaseSlot : Effect.void)),
              Effect.mapError(
                () =>
                  new HeadlessTurnError({
                    code: "TURN_FAILED",
                    message: "Could not dispatch message to this thread.",
                  }),
              ),
            );

          if (Option.isSome(externalTurnRegistry)) {
            if (input.credentialId !== undefined) {
              yield* externalTurnRegistry.value.trackRun({
                credentialId: input.credentialId,
                projectId: input.projectId,
                threadId: input.threadId,
                runId: sent.run.id,
              });
            }
            yield* Effect.forkDetach(
              threadManagement
                .waitForThread({
                  projectId: input.projectId,
                  threadId: input.threadId,
                  runId: sent.run.id,
                  timeoutMs: (entry.turnLimitSeconds + 30) * 1000,
                })
                .pipe(
                  Effect.ignore,
                  Effect.ensuring(
                    externalTurnRegistry.value
                      .releaseRun(sent.run.id)
                      .pipe(Effect.andThen(releaseSlot)),
                  ),
                ),
            );
          }

          // Server-side turn-limit watchdog so a disconnected client never leaves a stalled run forever.
          yield* Effect.forkDetach(
            Effect.gen(function* () {
              yield* Effect.sleep(Duration.seconds(entry.turnLimitSeconds));
              const latest = yield* threadManagement
                .getProjectThreadRecords({ projectId: input.projectId, threadId: input.threadId }, [
                  "runs",
                ])
                .pipe(Effect.option);
              if (Option.isNone(latest)) return;
              const target = latest.value.runs.find((r) => r.id === sent.run.id);
              if (target !== undefined && isBusyRun(target)) {
                yield* interruptSafely(input.projectId, input.threadId, sent.run.id);
              }
            }),
          );

          return {
            threadId: input.threadId,
            runId: sent.run.id,
            afterSequence,
            turnLimitSeconds: entry.turnLimitSeconds,
          };
        }),

        streamRun: streamRunImpl,

        subscribeActiveRun: Effect.fn("HeadlessTurnRunner.subscribeActiveRun")(function* (input) {
          const { entry } = yield* resolveEnabledProject(input.projectId);
          yield* requireVisibleThread(input.threadId, input.threadVisibility, input.credentialId);
          const records = yield* loadProjectThread(input.projectId, input.threadId);
          const target =
            input.runId === undefined
              ? records.runs.findLast(isBusyRun)
              : records.runs.find((run) => run.id === input.runId);
          if (input.runId !== undefined && target === undefined) {
            return yield* new HeadlessTurnError({
              code: "RUN_NOT_FOUND",
              message: `Run ${input.runId} was not found in this thread.`,
            });
          }
          if (target === undefined || !isBusyRun(target)) {
            return yield* new HeadlessTurnError({
              code: "NO_ACTIVE_RUN",
              message:
                input.runId === undefined
                  ? "No active run in this thread."
                  : `Run ${input.runId} has already ended.`,
            });
          }
          const active = target;
          return {
            runId: active.id,
            status: active.status,
            stream: streamRunImpl({
              projectId: input.projectId,
              threadId: input.threadId,
              runId: active.id,
              afterSequence: 0,
              turnLimitSeconds: entry.turnLimitSeconds,
            }),
          };
        }),

        cancelRun: Effect.fn("HeadlessTurnRunner.cancelRun")(function* (input) {
          const { runtimeMode: projectCeiling } = yield* resolveEnabledProject(input.projectId);
          yield* requireWriteCap(input.callerAccess, projectCeiling);
          yield* requireVisibleThread(input.threadId, input.threadVisibility, input.credentialId);
          yield* loadProjectThread(input.projectId, input.threadId);
          const result = yield* threadManagement
            .interruptThread({
              projectId: input.projectId,
              threadId: input.threadId,
              commandId: CommandId.make(yield* randomUuidV4),
              ...(input.runId === undefined ? {} : { runId: input.runId }),
            })
            .pipe(
              Effect.mapError((error) =>
                isRunNotFound(error)
                  ? new HeadlessTurnError({
                      code: "RUN_NOT_FOUND",
                      message: `Run ${input.runId ?? ""} was not found in this thread.`,
                    })
                  : new HeadlessTurnError({
                      code: "TURN_FAILED",
                      message: "Could not interrupt the active run.",
                    }),
              ),
            );
          if (result.type === "no_active_run") {
            return { runId: null, status: "idle" };
          }
          if (result.type === "already_terminal") {
            return { runId: result.run.id, status: result.run.status };
          }
          // Wait briefly for the run to settle so callers get the final status when it stops fast.
          const waited = yield* threadManagement
            .waitForThread({
              projectId: input.projectId,
              threadId: input.threadId,
              runId: result.run.id,
              timeoutMs: 3000,
            })
            .pipe(Effect.option);
          const settledStatus =
            Option.isSome(waited) && waited.value.run !== null
              ? waited.value.run.status
              : result.run.status;
          return { runId: result.run.id, status: settledStatus };
        }),

        getHistory: Effect.fn("HeadlessTurnRunner.getHistory")(function* (input) {
          yield* resolveEnabledProject(input.projectId);
          yield* requireVisibleThread(input.threadId, input.threadVisibility, input.credentialId);
          const records = yield* loadProjectThread(input.projectId, input.threadId);
          // Hydrate omitted tool outputs so reloaded history matches streamed tool cards.
          const hydrate = input.includeOmittedToolOutputs ?? true;
          const hydratedItems: OrchestrationV2TurnItem[] = [];
          for (const item of records.turnItems) {
            if (
              hydrate &&
              (item.type === "dynamic_tool" || item.type === "command_execution") &&
              item.outputOmitted === true
            ) {
              const full = yield* threadManagement
                .getTurnItem({ threadId: input.threadId, itemId: item.id })
                .pipe(Effect.option);
              if (Option.isSome(full) && full.value.item !== null) {
                hydratedItems.push(full.value.item);
                continue;
              }
            }
            hydratedItems.push(item);
          }
          return buildHistoryTurns({
            runs: records.runs,
            messages: records.messages,
            turnItems: hydratedItems,
          });
        }),
      });
    }),
  );
}
