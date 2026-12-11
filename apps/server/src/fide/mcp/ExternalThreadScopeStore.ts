import { ProjectId, ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as SqlError from "effect/sql/SqlError";
import * as SqlSchema from "effect/sql/SqlSchema";

import * as FideDatabase from "../persistence/FideDatabase.ts";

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

const SqliteFlag = Schema.Literals([0, 1]);

const ExternalThreadRow = Schema.Struct({
  thread_id: ThreadId,
  externally_scoped: SqliteFlag,
  credential_id: Schema.NullOr(Schema.String),
  /** `NULL` = unrestricted; `[]` = no projects. */
  project_ids_json: Schema.NullOr(Schema.fromJsonString(Schema.Array(ProjectId))),
  detached_work_refused: SqliteFlag,
});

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
      const { sql } = yield* FideDatabase.FideDatabase;

      const db = <A, R>(
        effect: Effect.Effect<A, SqlError.SqlError | Schema.SchemaError, R>,
      ): Effect.Effect<A, ExternalThreadScopeStoreError, R> =>
        effect.pipe(
          Effect.mapError(
            (cause) =>
              new ExternalThreadScopeStoreError({
                problem: Schema.isSchemaError(cause)
                  ? `An external thread record in Fide's database (fide-state.sqlite) is malformed (${cause.message}). Fix or delete that external_threads row; deleting it lifts the limits from that thread.`
                  : `Fide's database (fide-state.sqlite) could not be used for external thread records (${cause.message}).`,
              }),
          ),
        );

      const findThread = SqlSchema.findOneOption({
        Request: Schema.Struct({ thread_id: ThreadId }),
        Result: ExternalThreadRow,
        execute: ({ thread_id }) =>
          sql`SELECT * FROM external_threads WHERE thread_id = ${thread_id}`,
      });

      // Each fact has its own upsert, so recording one never changes the others.
      const upsertExternal = SqlSchema.void({
        Request: Schema.Struct({
          thread_id: ThreadId,
          credential_id: Schema.NullOr(Schema.String),
        }),
        execute: ({ thread_id, credential_id }) => sql`
          INSERT INTO external_threads (thread_id, externally_scoped, credential_id)
          VALUES (${thread_id}, 1, ${credential_id})
          ON CONFLICT(thread_id) DO UPDATE SET
            externally_scoped = 1,
            credential_id = COALESCE(excluded.credential_id, external_threads.credential_id)
        `,
      });
      const upsertScopedProjects = SqlSchema.void({
        Request: Schema.Struct({
          thread_id: ThreadId,
          project_ids_json: Schema.fromJsonString(Schema.Array(ProjectId)),
        }),
        execute: ({ thread_id, project_ids_json }) => sql`
          INSERT INTO external_threads (thread_id, project_ids_json)
          VALUES (${thread_id}, ${project_ids_json})
          ON CONFLICT(thread_id) DO UPDATE SET project_ids_json = excluded.project_ids_json
        `,
      });
      const upsertDetachedWorkRefused = SqlSchema.void({
        Request: Schema.Struct({ thread_id: ThreadId }),
        execute: ({ thread_id }) => sql`
          INSERT INTO external_threads (thread_id, detached_work_refused)
          VALUES (${thread_id}, 1)
          ON CONFLICT(thread_id) DO UPDATE SET detached_work_refused = 1
        `,
      });

      const markExternal = (threadId: ThreadId, ownerCredentialId: string | undefined) =>
        upsertExternal({ thread_id: threadId, credential_id: ownerCredentialId ?? null });
      const markScopedProjects = (threadId: ThreadId, projectIds: ReadonlyArray<ProjectId>) =>
        upsertScopedProjects({ thread_id: threadId, project_ids_json: [...new Set(projectIds)] });
      const markDetachedWorkRefused = (threadId: ThreadId) =>
        upsertDetachedWorkRefused({ thread_id: threadId });

      return ExternalThreadScopeStore.of({
        isExternal: Effect.fn("ExternalThreadScopeStore.isExternal")(function* (threadId) {
          const row = yield* db(findThread({ thread_id: threadId }));
          return Option.isSome(row) && row.value.externally_scoped === 1;
        }),
        getOwner: Effect.fn("ExternalThreadScopeStore.getOwner")(function* (threadId) {
          const row = yield* db(findThread({ thread_id: threadId }));
          return Option.flatMap(row, (value) => Option.fromNullishOr(value.credential_id));
        }),
        isOwnedBy: Effect.fn("ExternalThreadScopeStore.isOwnedBy")(
          function* (threadId, credentialId) {
            const row = yield* db(findThread({ thread_id: threadId }));
            return (
              Option.isSome(row) &&
              row.value.externally_scoped === 1 &&
              row.value.credential_id === credentialId
            );
          },
        ),
        markExternal: Effect.fn("ExternalThreadScopeStore.markExternal")(
          function* (threadId, ownerCredentialId) {
            yield* db(markExternal(threadId, ownerCredentialId));
          },
        ),
        markScopedProjects: Effect.fn("ExternalThreadScopeStore.markScopedProjects")(
          function* (threadId, projectIds) {
            yield* db(markScopedProjects(threadId, projectIds));
          },
        ),
        getScopedProjects: Effect.fn("ExternalThreadScopeStore.getScopedProjects")(
          function* (threadId) {
            const row = yield* db(findThread({ thread_id: threadId }));
            return Option.flatMap(row, (value) => Option.fromNullishOr(value.project_ids_json));
          },
        ),
        markDetachedWorkRefused: Effect.fn("ExternalThreadScopeStore.markDetachedWorkRefused")(
          function* (threadId) {
            yield* db(markDetachedWorkRefused(threadId));
          },
        ),
        refusesDetachedWork: Effect.fn("ExternalThreadScopeStore.refusesDetachedWork")(
          function* (threadId) {
            const row = yield* db(findThread({ thread_id: threadId }));
            return Option.isSome(row) && row.value.detached_work_refused === 1;
          },
        ),
        inheritIfExternal: Effect.fn("ExternalThreadScopeStore.inheritIfExternal")(
          function* (parentThreadId, childThreadId) {
            return yield* db(
              sql.withTransaction(
                Effect.gen(function* () {
                  const parent = yield* findThread({ thread_id: parentThreadId });
                  if (Option.isNone(parent)) return false;
                  const {
                    externally_scoped,
                    credential_id,
                    project_ids_json,
                    detached_work_refused,
                  } = parent.value;
                  const parentExternal = externally_scoped === 1;
                  if (!parentExternal && project_ids_json === null && detached_work_refused === 0) {
                    return false;
                  }
                  if (parentExternal) {
                    yield* markExternal(childThreadId, credential_id ?? undefined);
                  }
                  if (detached_work_refused === 1) {
                    yield* markDetachedWorkRefused(childThreadId);
                  }
                  if (project_ids_json !== null) {
                    yield* markScopedProjects(childThreadId, project_ids_json);
                  }
                  return parentExternal;
                }),
              ),
            );
          },
        ),
      });
    }),
  );
}
