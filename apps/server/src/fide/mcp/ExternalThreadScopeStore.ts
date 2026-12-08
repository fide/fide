import { ProjectId, ThreadId } from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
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
  threadOwners: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  threadProjectScopes: Schema.optional(Schema.Record(Schema.String, Schema.Array(ProjectId))),
  detachedWorkRefusedThreadIds: Schema.optional(Schema.Array(ThreadId)),
});
const decodeRecordFile = Schema.decodeUnknownEffect(Schema.fromJsonString(RecordFile));

interface ExternalThreadState {
  readonly externallyScoped: ReadonlySet<ThreadId>;
  readonly owners: ReadonlyMap<ThreadId, string>;
  readonly projectScopes: ReadonlyMap<ThreadId, ReadonlyArray<ProjectId>>;
  readonly detachedWorkRefused: ReadonlySet<ThreadId>;
}

const recordText = (state: ExternalThreadState) => {
  const payload: {
    version: typeof recordVersion;
    externallyScopedThreadIds: Array<ThreadId>;
    threadOwners?: Record<string, string>;
    threadProjectScopes?: Record<string, Array<ProjectId>>;
    detachedWorkRefusedThreadIds?: Array<ThreadId>;
  } = {
    version: recordVersion,
    externallyScopedThreadIds: [...state.externallyScoped],
  };
  if (state.owners.size > 0) {
    payload.threadOwners = Object.fromEntries(state.owners);
  }
  if (state.projectScopes.size > 0) {
    payload.threadProjectScopes = Object.fromEntries(
      [...state.projectScopes.entries()].map(([id, projects]) => [id, [...projects]]),
    );
  }
  if (state.detachedWorkRefused.size > 0) {
    payload.detachedWorkRefusedThreadIds = [...state.detachedWorkRefused];
  }
  return `${JSON.stringify(payload, null, 2)}\n`;
};

/**
 * Threads started by external credentials (A2A, Client SDK, or scoped MCP), and threads they
 * started in turn. Tracks external status, owning credential ID, optional project scope, and
 * whether the thread may start work that runs later on its own.
 */
export class ExternalThreadScopeStore extends Context.Service<
  ExternalThreadScopeStore,
  {
    readonly isExternal: (
      threadId: ThreadId,
    ) => Effect.Effect<boolean, ExternalThreadScopeStoreError>;
    readonly getOwner: (
      threadId: ThreadId,
    ) => Effect.Effect<Option.Option<string>, ExternalThreadScopeStoreError>;
    readonly isOwnedBy: (
      threadId: ThreadId,
      credentialId: string,
    ) => Effect.Effect<boolean, ExternalThreadScopeStoreError>;
    readonly markExternal: (
      threadId: ThreadId,
      ownerCredentialId?: string,
    ) => Effect.Effect<void, ExternalThreadScopeStoreError>;
    readonly markScopedProjects: (
      threadId: ThreadId,
      projectIds: ReadonlyArray<ProjectId>,
    ) => Effect.Effect<void, ExternalThreadScopeStoreError>;
    readonly getScopedProjects: (
      threadId: ThreadId,
    ) => Effect.Effect<Option.Option<ReadonlyArray<ProjectId>>, ExternalThreadScopeStoreError>;
    readonly markDetachedWorkRefused: (
      threadId: ThreadId,
    ) => Effect.Effect<void, ExternalThreadScopeStoreError>;
    readonly refusesDetachedWork: (
      threadId: ThreadId,
    ) => Effect.Effect<boolean, ExternalThreadScopeStoreError>;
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
      const file = path.join(config.stateDir, "fide", "external-thread-scopes.json");
      const lock = yield* Semaphore.make(1);
      // Read on every MCP request, so the decoded file is kept; this service is its only writer.
      let cache: ExternalThreadState | undefined;

      const corrupt = (detail: string) =>
        new ExternalThreadScopeStoreError({
          problem: `${file} ${detail}. Fix the file; deleting it lifts the limits from every thread an outside credential started.`,
        });

      const load = Effect.gen(function* () {
        if (cache !== undefined) return cache;
        const present = yield* fs
          .exists(file)
          .pipe(Effect.mapError((cause) => corrupt(`cannot be inspected (${cause.message})`)));
        if (!present) {
          cache = {
            externallyScoped: new Set(),
            owners: new Map(),
            projectScopes: new Map(),
            detachedWorkRefused: new Set(),
          };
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
        const owners = new Map<ThreadId, string>();
        for (const [id, owner] of Object.entries(decoded.threadOwners ?? {})) {
          owners.set(ThreadId.make(id), owner);
        }
        const projectScopes = new Map<ThreadId, ReadonlyArray<ProjectId>>();
        for (const [id, projects] of Object.entries(decoded.threadProjectScopes ?? {})) {
          projectScopes.set(ThreadId.make(id), projects);
        }
        cache = {
          externallyScoped: new Set(decoded.externallyScopedThreadIds),
          owners,
          projectScopes,
          detachedWorkRefused: new Set(decoded.detachedWorkRefusedThreadIds ?? []),
        };
        return cache;
      });

      const persist = Effect.fn("ExternalThreadScopeStore.persist")(function* (
        next: ExternalThreadState,
      ) {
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

      const add = Effect.fn("ExternalThreadScopeStore.add")(function* (
        threadId: ThreadId,
        ownerCredentialId?: string,
      ) {
        const current = yield* load;
        const alreadyExternal = current.externallyScoped.has(threadId);
        const existingOwner = current.owners.get(threadId);
        const needsOwner = ownerCredentialId !== undefined && existingOwner !== ownerCredentialId;
        if (alreadyExternal && !needsOwner) return;
        const nextExternal = new Set(current.externallyScoped).add(threadId);
        const nextOwners = new Map(current.owners);
        if (ownerCredentialId !== undefined) {
          nextOwners.set(threadId, ownerCredentialId);
        }
        yield* persist({ ...current, externallyScoped: nextExternal, owners: nextOwners });
      });

      const setScopedProjects = Effect.fn("ExternalThreadScopeStore.setScopedProjects")(function* (
        threadId: ThreadId,
        projectIds: ReadonlyArray<ProjectId>,
      ) {
        const current = yield* load;
        const unique = [...new Set(projectIds)];
        const nextScopes = new Map(current.projectScopes);
        nextScopes.set(threadId, unique);
        yield* persist({ ...current, projectScopes: nextScopes });
      });

      const refuseDetachedWork = Effect.fn("ExternalThreadScopeStore.refuseDetachedWork")(
        function* (threadId: ThreadId) {
          const current = yield* load;
          if (current.detachedWorkRefused.has(threadId)) return;
          yield* persist({
            ...current,
            detachedWorkRefused: new Set(current.detachedWorkRefused).add(threadId),
          });
        },
      );

      return ExternalThreadScopeStore.of({
        isExternal: Effect.fn("ExternalThreadScopeStore.isExternal")(function* (threadId) {
          return (yield* lock.withPermits(1)(load)).externallyScoped.has(threadId);
        }),
        getOwner: Effect.fn("ExternalThreadScopeStore.getOwner")(function* (threadId) {
          return Option.fromNullishOr((yield* lock.withPermits(1)(load)).owners.get(threadId));
        }),
        isOwnedBy: Effect.fn("ExternalThreadScopeStore.isOwnedBy")(
          function* (threadId, credentialId) {
            const state = yield* lock.withPermits(1)(load);
            return (
              state.externallyScoped.has(threadId) && state.owners.get(threadId) === credentialId
            );
          },
        ),
        markExternal: Effect.fn("ExternalThreadScopeStore.markExternal")(
          function* (threadId, ownerCredentialId) {
            yield* lock.withPermits(1)(add(threadId, ownerCredentialId));
          },
        ),
        markScopedProjects: Effect.fn("ExternalThreadScopeStore.markScopedProjects")(
          function* (threadId, projectIds) {
            yield* lock.withPermits(1)(setScopedProjects(threadId, projectIds));
          },
        ),
        getScopedProjects: Effect.fn("ExternalThreadScopeStore.getScopedProjects")(
          function* (threadId) {
            return Option.fromNullishOr(
              (yield* lock.withPermits(1)(load)).projectScopes.get(threadId),
            );
          },
        ),
        markDetachedWorkRefused: Effect.fn("ExternalThreadScopeStore.markDetachedWorkRefused")(
          function* (threadId) {
            yield* lock.withPermits(1)(refuseDetachedWork(threadId));
          },
        ),
        refusesDetachedWork: Effect.fn("ExternalThreadScopeStore.refusesDetachedWork")(
          function* (threadId) {
            return (yield* lock.withPermits(1)(load)).detachedWorkRefused.has(threadId);
          },
        ),
        inheritIfExternal: Effect.fn("ExternalThreadScopeStore.inheritIfExternal")(
          function* (parentThreadId, childThreadId) {
            return yield* lock.withPermits(1)(
              Effect.gen(function* () {
                const state = yield* load;
                const parentExternal = state.externallyScoped.has(parentThreadId);
                const parentOwner = state.owners.get(parentThreadId);
                const parentScope = state.projectScopes.get(parentThreadId);
                const parentRefuses = state.detachedWorkRefused.has(parentThreadId);
                if (!parentExternal && parentScope === undefined && !parentRefuses) return false;
                if (parentExternal) {
                  yield* add(childThreadId, parentOwner);
                }
                if (parentRefuses) {
                  yield* refuseDetachedWork(childThreadId);
                }
                if (parentScope !== undefined) {
                  yield* setScopedProjects(childThreadId, parentScope);
                }
                return parentExternal;
              }),
            );
          },
        ),
      });
    }),
  );
}
