import * as Schema from "effect/Schema";
import {
  type AgentSessionImportInput,
  FideT3ImportError,
  type FideT3ImportRunInput,
  type FideT3ImportSourceInput,
  WS_METHODS,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";
import type * as SqlClient from "effect/sql/SqlClient";
import * as ServerConfig from "../../config.ts";
import type { EventSinkV2 } from "../../orchestration-v2/EventSink.ts";
import type { AgentSessionScanner } from "../../project/AgentSessionScanner.ts";
import type { AgentSessionImporter } from "../../project/AgentSessionImporter.ts";
import type { ProjectService } from "../../project/ProjectService.ts";
import type { TaskFolderStore } from "../../workspace/TaskFolderStore.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { ServerSecretStore } from "../../auth/ServerSecretStore.ts";
import { readCallerContext, type FideCaller } from "../linkIdentity.ts";
import type { FideDatabase } from "../persistence/FideDatabase.ts";
import { importedSessionKeys, T3ImportedSessions, withImportLock } from "./sessionIdentity.ts";
import { importT3, inspectT3 } from "./T3StateImporter.ts";
import { hasT3State, openT3Reader, T3ReadError } from "./T3StateReader.ts";

const isReadError = Schema.is(T3ReadError);
const failure = (cause: unknown) =>
  new FideT3ImportError({
    message: isReadError(cause)
      ? cause.message
      : "Could not import T3 Code history. Check access to the source and destination and retry.",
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
    [WS_METHODS.fideT3ImportAvailable]: (input?: FideT3ImportSourceInput) =>
      authorized.pipe(
        Effect.flatMap((allowed) =>
          allowed ? hasT3State({ t3Home: input?.t3Home, ownDbPath }) : Effect.succeed(false),
        ),
        Effect.mapError(failure),
      ),
    [WS_METHODS.fideT3ImportScan]: Effect.fn("T3Import.scan")(
      function* (input?: FideT3ImportSourceInput) {
        yield* requireOwner;
        const db = yield* open({ t3Home: input?.t3Home, ownDbPath });
        return db ? (yield* inspectT3(db)).summary : null;
      },
      Effect.scoped,
      Effect.provide(context),
      Effect.mapError(failure),
    ),
    [WS_METHODS.fideT3ImportRun]: Effect.fn("T3Import.runRpc")(
      function* (input: FideT3ImportRunInput) {
        yield* requireOwner;
        const db = yield* open({ t3Home: input.t3Home, ownDbPath });
        if (!db)
          return yield* new T3ReadError({
            message: "T3 Code data is no longer available. Rescan and try again.",
          });
        const { result, importedGroup } = yield* importT3(
          db,
          input,
          settings.managedPolicy?.limits?.maxRuntimeMode,
        );
        if (
          input.enableThreadGroups &&
          importedGroup &&
          !(yield* settings.getSettings).threadGroupsEnabled
        ) {
          yield* settings.updateSettings({ threadGroupsEnabled: true }).pipe(
            Effect.tapError((cause) =>
              Effect.logWarning("Could not enable thread groups after T3 import.", { cause }),
            ),
            Effect.mapError(
              () =>
                new T3ReadError({
                  message:
                    "Threads imported. Enable Thread groups in Settings → Labs to see their groups.",
                }),
            ),
          );
        }
        return result;
      },
      Effect.scoped,
      Effect.provide(context),
      Effect.mapError(failure),
    ),
  };
});
