import { ThreadId } from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../../config.ts";

const recordVersion = 1;

export class ExternalThreadScopeStoreError extends Schema.TaggedError<ExternalThreadScopeStoreError>()(
  "ExternalThreadScopeStoreError",
  {
    /** What is wrong and what to change. */
    problem: Schema.String,
  },
) {
  override get message(): string {
    return this.problem;
  }
}

const RecordFile = Schema.Struct({
  version: Schema.Literal(recordVersion),
  externallyScopedThreadIds: Schema.Array(ThreadId),
});
const decodeRecordFile = Schema.decodeUnknownEffect(Schema.fromJsonString(RecordFile));
const recordText = (threadIds: ReadonlySet<ThreadId>) =>
  `${JSON.stringify({ version: recordVersion, externallyScopedThreadIds: [...threadIds] }, null, 2)}\n`;

/**
 * Threads that A2A or the Client SDK started, and the threads they started in turn. Only the
 * flag is kept: the thread's project is read fresh on each request, so moving it stays correct.
 */
export class ExternalThreadScopeStore extends Context.Service<
  ExternalThreadScopeStore,
  {
    readonly isExternal: (
      threadId: ThreadId,
    ) => Effect.Effect<boolean, ExternalThreadScopeStoreError>;
    readonly markExternal: (
      threadId: ThreadId,
    ) => Effect.Effect<void, ExternalThreadScopeStoreError>;
    /** Marks `childThreadId` when `parentThreadId` is marked; returns whether it did. */
    readonly inheritIfExternal: (
      parentThreadId: ThreadId,
      childThreadId: ThreadId,
    ) => Effect.Effect<boolean, ExternalThreadScopeStoreError>;
  }
>()("t3/fide/mcp/ExternalThreadScopeStore") {
  static readonly layer = Layer.effect(
    ExternalThreadScopeStore,
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const io = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
      const file = path.join(config.stateDir, "fide", "external-threads.json");
      const lock = yield* Semaphore.make(1);
      // Read on every MCP request, so the decoded file is kept; this service is its only writer.
      let cache: ReadonlySet<ThreadId> | undefined;

      const corrupt = (detail: string) =>
        new ExternalThreadScopeStoreError({
          problem: `${file} ${detail}. Fix the file; deleting it lifts the project limit from every A2A and Client SDK thread.`,
        });

      const load = Effect.gen(function* () {
        if (cache !== undefined) return cache;
        const present = yield* fs
          .exists(file)
          .pipe(Effect.mapError((cause) => corrupt(`cannot be inspected (${cause.message})`)));
        if (!present) {
          cache = new Set();
          return cache;
        }
        const text = yield* fs
          .readFileString(file)
          .pipe(Effect.mapError((cause) => corrupt(`cannot be read (${cause.message})`)));
        const decoded = yield* decodeRecordFile(text).pipe(
          Effect.mapError((cause) =>
            corrupt(`is not a valid external thread record (${cause.message})`),
          ),
        );
        cache = new Set(decoded.externallyScopedThreadIds);
        return cache;
      });

      const add = Effect.fn("ExternalThreadScopeStore.add")(function* (threadId: ThreadId) {
        const current = yield* load;
        if (current.has(threadId)) return;
        const next = new Set(current).add(threadId);
        yield* writeFileStringAtomically({
          filePath: file,
          contents: recordText(next),
        }).pipe(
          Effect.provide(io),
          Effect.mapError(
            (cause) =>
              new ExternalThreadScopeStoreError({
                problem: `${file} could not be written (${cause.message}); check that the folder is writable.`,
              }),
          ),
        );
        cache = next;
      });

      return ExternalThreadScopeStore.of({
        isExternal: Effect.fn("ExternalThreadScopeStore.isExternal")(function* (threadId) {
          return (yield* lock.withPermits(1)(load)).has(threadId);
        }),
        markExternal: Effect.fn("ExternalThreadScopeStore.markExternal")(function* (threadId) {
          yield* lock.withPermits(1)(add(threadId));
        }),
        inheritIfExternal: Effect.fn("ExternalThreadScopeStore.inheritIfExternal")(
          function* (parentThreadId, childThreadId) {
            return yield* lock.withPermits(1)(
              Effect.gen(function* () {
                if (!(yield* load).has(parentThreadId)) return false;
                yield* add(childThreadId);
                return true;
              }),
            );
          },
        ),
      });
    }),
  );
}
