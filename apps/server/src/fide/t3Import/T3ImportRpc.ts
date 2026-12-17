import * as Stream from "effect/Stream";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import {
  type AgentSessionImportInput,
  FideT3ImportError,
  type FideT3ImportRunInput,
  type FideT3ImportProgress,
  type FideT3ImportCountInput,
  type FideT3ImportListThreadsInput,
  type FideT3ImportSourceInput,
  type FideT3ImportScanInput,
  type ThreadId,
  WS_METHODS,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as ServerConfig from "../../config.ts";
import type { EventSinkV2 } from "../../orchestration-v2/EventSink.ts";
import type { AgentSessionScanner } from "../../project/AgentSessionScanner.ts";
import type { AgentSessionImporter } from "../../project/AgentSessionImporter.ts";
import type { ProjectService } from "../../project/ProjectService.ts";
import type { TaskFolderStore } from "../../workspace/TaskFolderStore.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { ServerSecretStore } from "../../auth/ServerSecretStore.ts";
import { readCallerContext, type FideCaller } from "../linkIdentity.ts";
import { FideDatabase } from "../persistence/FideDatabase.ts";
import { importedSessionKeys, T3ImportedSessions, withImportLock } from "./sessionIdentity.ts";
import { countT3Content, importT3, inspectT3, listT3Threads } from "./T3StateImporter.ts";
import { inspectIntegrations } from "./T3Integrations.ts";
import { guardT3Source, hasT3State, openT3Reader, T3ReadError } from "./T3StateReader.ts";

const isReadError = Schema.is(T3ReadError);
const failure = (stage: string) => (cause: unknown) =>
  Effect.gen(function* () {
    if (isReadError(cause)) return yield* new FideT3ImportError({ message: cause.message });
    const database = cause instanceof Error && "_tag" in cause && cause._tag === "SqlError";
    const category = database ? "database" : "environment";
    yield* Effect.logWarning("T3 Code import failed", { stage, category });
    const detail = database
      ? "Database operation failed. Check the Fide server version and database on the selected environment."
      : "Check that the selected environment can read the source and write to Fide.";
    return yield* new FideT3ImportError({ message: `Could not ${stage}. ${detail}` });
  });

export const makeAgentSessionHandlers = Effect.fn("T3Import.agentSessionHandlers")(function* (
  scanner: Pick<AgentSessionScanner["Service"], "scan">,
  importer: Pick<AgentSessionImporter["Service"], "importRecentAgentThreads">,
) {
  // Capture the connection's databases, but read committed keys anew inside each operation.
  const databases = yield* Effect.context<FideDatabase | SqlClient.SqlClient>();
  const sessions = importedSessionKeys.pipe(Effect.provide(databases));
  return {
    scan: () => scanner.scan.pipe(Effect.provideServiceEffect(T3ImportedSessions, sessions)),
    importRecentAgentThreads: (input: AgentSessionImportInput) =>
      withImportLock(
        sessions.pipe(Effect.flatMap((keys) => importer.importRecentAgentThreads(input, keys))),
      ),
  };
});

export const makeT3ImportHandlers = Effect.fn("T3Import.handlers")(function* (
  caller: FideCaller,
  open: typeof openT3Reader = openT3Reader,
) {
  const context = yield* Effect.context<
    | SqlClient.SqlClient
    | FideDatabase
    | ProjectService
    | TaskFolderStore
    | EventSinkV2
    | FileSystem.FileSystem
    | Path.Path
  >();
  const secrets = yield* ServerSecretStore;
  const settings = yield* ServerSettingsService;
  const serverConfig = Option.getOrUndefined(
    yield* Effect.serviceOption(ServerConfig.ServerConfig),
  );
  const ownDbPath = serverConfig?.dbPath;
  const authorized = Effect.gen(function* () {
    const access = yield* readCallerContext(secrets, caller);
    if (
      access.accessScope === "shared" &&
      !access.isLoopback &&
      (!access.ownerUserId || access.callerUserId !== access.ownerUserId)
    ) {
      return false;
    }
    return true;
  });
  const requireOwner = Effect.gen(function* () {
    if (!(yield* authorized))
      return yield* new T3ReadError({
        message: "Only the environment owner can import private T3 Code history.",
      });
  });
  return {
    [WS_METHODS.fideT3ImportThreadOrigin]: Effect.fn("T3Import.threadOriginRpc")(
      function* ({ threadId }: { readonly threadId: ThreadId }) {
        const sql = yield* SqlClient.SqlClient;
        const [thread] = yield* sql`SELECT 1 FROM orchestration_v2_projection_threads
          WHERE thread_id = ${threadId} AND deleted_at IS NULL`;
        if (!thread) return false;
        const fide = yield* FideDatabase;
        const [origin] = yield* fide.sql`
          SELECT 1 FROM t3_import_threads WHERE thread_id = ${threadId}
          UNION ALL SELECT 1 FROM t3_import_origins WHERE thread_id = ${threadId}
          LIMIT 1`;
        return origin !== undefined;
      },
      Effect.provide(context),
      Effect.catch(failure("check thread origin")),
    ),
    [WS_METHODS.fideT3ImportAvailable]: (input?: FideT3ImportSourceInput) =>
      authorized.pipe(
        Effect.flatMap((allowed) =>
          allowed ? hasT3State({ t3Home: input?.t3Home, ownDbPath }) : Effect.succeed(false),
        ),
        Effect.catch(failure("check for T3 Code history")),
      ),
    [WS_METHODS.fideT3ImportScan]: Effect.fn("T3Import.scan")(
      function* (input: FideT3ImportScanInput) {
        yield* requireOwner;
        const db = yield* open({ t3Home: input?.t3Home, ownDbPath });
        if (!db) return null;
        const { summary, threads, statuses } = yield* inspectT3(db, input);
        const integrations = yield* inspectIntegrations(db, yield* settings.getSettings);
        if (!input.includeThreadIndex) return { ...summary, ...integrations };
        const threadIndex = threads.flatMap(({ sourceThreadId, sourceProjectId, title, group }) => {
          const status = statuses.get(sourceThreadId);
          return status
            ? [{ sourceProjectId, sourceThreadId, title, groupName: group?.name ?? null, status }]
            : [];
        });
        return { ...summary, ...integrations, threadIndex };
      },
      Effect.scoped,
      Effect.provide(context),
      Effect.catch(failure("scan T3 Code history")),
    ),
    [WS_METHODS.fideT3ImportCounts]: Effect.fn("T3Import.countRpc")(
      function* (input: FideT3ImportCountInput) {
        yield* requireOwner;
        const db = yield* open({ t3Home: input.t3Home, ownDbPath });
        if (!db)
          return yield* new T3ReadError({
            message: "T3 Code data is no longer available. Rescan and try again.",
          });
        return yield* countT3Content(db, input);
      },
      Effect.scoped,
      Effect.provide(context),
      Effect.catch(failure("count T3 Code items")),
    ),
    [WS_METHODS.fideT3ImportListThreads]: Effect.fn("T3Import.listThreadsRpc")(
      function* (input: FideT3ImportListThreadsInput) {
        yield* requireOwner;
        const db = yield* open({ t3Home: input.t3Home, ownDbPath });
        if (!db)
          return yield* new T3ReadError({
            message: "T3 Code data is no longer available. Rescan and try again.",
          });
        return yield* listT3Threads(db, input);
      },
      Effect.scoped,
      Effect.provide(context),
      Effect.catch(failure("list T3 Code threads")),
    ),
    [WS_METHODS.fideT3ImportRun]: (input: FideT3ImportRunInput) =>
      Stream.callback<FideT3ImportProgress, FideT3ImportError>(
        (queue) =>
          Effect.gen(function* () {
            yield* requireOwner;
            const db = yield* open({ t3Home: input.t3Home, ownDbPath });
            if (!db)
              return yield* new T3ReadError({
                message: "T3 Code data is no longer available. Rescan and try again.",
              });
            const guard = yield* guardT3Source(db);
            // An earlier import may still be running. Pin the confirmation view under the lock.
            if (db.isTransaction) db.exec("ROLLBACK");
            const report = (event: FideT3ImportProgress) =>
              Queue.offer(queue, event).pipe(Effect.asVoid);
            const { result, processed } = yield* importT3(
              db,
              input,
              settings.managedPolicy?.limits?.maxRuntimeMode,
              serverConfig?.attachmentsDir,
              settings,
              { check: requireOwner.pipe(Effect.andThen(guard)), report },
            );
            yield* report({ type: "complete", result, processed });
            yield* Queue.end(queue);
          }).pipe(
            Effect.scoped,
            Effect.provide(context),
            Effect.catch(failure("copy T3 Code history")),
          ),
        { bufferSize: 1 },
      ),
  };
});
