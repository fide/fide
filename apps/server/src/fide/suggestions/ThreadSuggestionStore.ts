import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  FIDE_PENDING_SUGGESTION_LIMIT,
  FIDE_SUGGESTION_AUTHOR_NAME_MAX_LENGTH,
  FIDE_SUGGESTION_MAX_LENGTH,
  type FidePendingSuggestionThreadSummary,
  FideThreadSuggestion,
  IsoDateTime,
  ModelSelection,
  NonNegativeInt,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import type * as SqlError from "effect/sql/SqlError";
import * as SqlSchema from "effect/sql/SqlSchema";

import * as FideDatabase from "../persistence/FideDatabase.ts";

const DEFAULT_AUTHOR_NAME = "Teammate";
// Same single-line safety filter as guest names: keeps attribution clean and resists bidi spoofing.
const NAME_BREAKING_CHARACTER =
  /[\p{Cc}\p{Zl}\p{Zp}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu;

export class ThreadSuggestionStoreError extends Schema.TaggedError<ThreadSuggestionStoreError>()(
  "ThreadSuggestionStoreError",
  {
    problem: Schema.String,
  },
) {
  override get message(): string {
    return this.problem;
  }
}

const SuggestionRow = Schema.Struct({
  suggestion_id: TrimmedNonEmptyString,
  thread_id: ThreadId,
  author_user_id: Schema.NullOr(Schema.String),
  author_name: TrimmedNonEmptyString,
  text: Schema.String,
  model_selection_json: Schema.NullOr(Schema.fromJsonString(ModelSelection)),
  created_at: IsoDateTime,
});

const fromRow = (row: typeof SuggestionRow.Type): FideThreadSuggestion => ({
  id: row.suggestion_id,
  threadId: row.thread_id,
  authorUserId: row.author_user_id,
  authorName: row.author_name,
  text: row.text,
  ...(row.model_selection_json === null ? {} : { modelSelection: row.model_selection_json }),
  createdAt: row.created_at,
});

const toRow = (suggestion: FideThreadSuggestion): typeof SuggestionRow.Type => ({
  suggestion_id: suggestion.id,
  thread_id: suggestion.threadId,
  author_user_id: suggestion.authorUserId,
  author_name: suggestion.authorName,
  text: suggestion.text,
  model_selection_json: suggestion.modelSelection ?? null,
  created_at: suggestion.createdAt,
});

export function sanitizeSuggestionAuthorName(
  raw: string | undefined,
): typeof TrimmedNonEmptyString.Type {
  const cleaned = (raw ?? "")
    .replace(NAME_BREAKING_CHARACTER, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, FIDE_SUGGESTION_AUTHOR_NAME_MAX_LENGTH)
    .trim();
  return TrimmedNonEmptyString.make(cleaned.length > 0 ? cleaned : DEFAULT_AUTHOR_NAME);
}

export class ThreadSuggestionStore extends Context.Service<
  ThreadSuggestionStore,
  {
    readonly list: (
      threadId: ThreadId,
    ) => Effect.Effect<ReadonlyArray<FideThreadSuggestion>, ThreadSuggestionStoreError>;
    readonly changes: (
      threadId: ThreadId,
    ) => Stream.Stream<ReadonlyArray<FideThreadSuggestion>, ThreadSuggestionStoreError>;
    readonly summaryChanges: () => Stream.Stream<
      ReadonlyArray<FidePendingSuggestionThreadSummary>,
      ThreadSuggestionStoreError
    >;
    readonly get: (input: {
      readonly threadId: ThreadId;
      readonly suggestionId: string;
    }) => Effect.Effect<FideThreadSuggestion | null, ThreadSuggestionStoreError>;
    readonly add: (input: {
      readonly threadId: ThreadId;
      readonly authorUserId: string | null;
      readonly authorName?: string | undefined;
      readonly text: string;
      readonly modelSelection?: ModelSelection | undefined;
    }) => Effect.Effect<FideThreadSuggestion, ThreadSuggestionStoreError>;
    readonly remove: (input: {
      readonly threadId: ThreadId;
      readonly suggestionId: string;
    }) => Effect.Effect<FideThreadSuggestion, ThreadSuggestionStoreError>;
    readonly claimForSend: (input: {
      readonly threadId: ThreadId;
      readonly suggestionId: string;
    }) => Effect.Effect<FideThreadSuggestion, ThreadSuggestionStoreError>;
    readonly finishSend: (input: {
      readonly threadId: ThreadId;
      readonly suggestionId: string;
      readonly sent: boolean;
    }) => Effect.Effect<void, ThreadSuggestionStoreError>;
    readonly clearThread: (threadId: ThreadId) => Effect.Effect<void, ThreadSuggestionStoreError>;
  }
>()("t3/fide/suggestions/ThreadSuggestionStore") {
  static readonly layer = Layer.effect(
    ThreadSuggestionStore,
    Effect.gen(function* () {
      const { sql } = yield* FideDatabase.FideDatabase;
      const random = yield* SecureRandom.SecureRandom;
      const lock = yield* Semaphore.make(1);
      const changed = yield* PubSub.unbounded<ThreadId>();
      const sendingIds = new Set<string>();

      const db = <A, R>(
        effect: Effect.Effect<
          A,
          SqlError.SqlError | Schema.SchemaError | ThreadSuggestionStoreError,
          R
        >,
      ): Effect.Effect<A, ThreadSuggestionStoreError, R> =>
        effect.pipe(
          Effect.mapError((cause) =>
            cause._tag === "ThreadSuggestionStoreError"
              ? cause
              : new ThreadSuggestionStoreError({
                  problem: Schema.isSchemaError(cause)
                    ? `A suggested message in Fide's database (fide-state.sqlite) is malformed (${cause.message}). Fix or delete that thread_suggestions row to reset it.`
                    : `Fide's database (fide-state.sqlite) could not be used for suggested messages (${cause.message}).`,
                }),
          ),
        );

      // Tied timestamps fall back to insertion order, so the last row is always the latest.
      const listThreadRows = SqlSchema.findAll({
        Request: ThreadId,
        Result: SuggestionRow,
        execute: (threadId) => sql`
          SELECT * FROM thread_suggestions WHERE thread_id = ${threadId}
          ORDER BY created_at, rowid
        `,
      });
      const listAllRows = SqlSchema.findAll({
        Request: Schema.Void,
        Result: SuggestionRow,
        execute: () => sql`SELECT * FROM thread_suggestions ORDER BY created_at, rowid`,
      });
      const insertRow = SqlSchema.void({
        Request: SuggestionRow,
        execute: (row) => sql`
          INSERT INTO thread_suggestions (
            suggestion_id, thread_id, author_user_id, author_name, text, model_selection_json,
            created_at
          ) VALUES (
            ${row.suggestion_id}, ${row.thread_id}, ${row.author_user_id}, ${row.author_name},
            ${row.text}, ${row.model_selection_json}, ${row.created_at}
          )
        `,
      });
      const deleteRow = SqlSchema.void({
        Request: Schema.Struct({ thread_id: ThreadId, suggestion_id: Schema.String }),
        execute: ({ thread_id, suggestion_id }) => sql`
          DELETE FROM thread_suggestions
          WHERE thread_id = ${thread_id} AND suggestion_id = ${suggestion_id}
        `,
      });
      const deleteThreadRows = SqlSchema.void({
        Request: ThreadId,
        execute: (threadId) => sql`DELETE FROM thread_suggestions WHERE thread_id = ${threadId}`,
      });

      const readList = (threadId: ThreadId) =>
        db(listThreadRows(threadId)).pipe(Effect.map((rows) => rows.map(fromRow)));

      const readSummary = () =>
        db(listAllRows()).pipe(
          Effect.map((rows): ReadonlyArray<FidePendingSuggestionThreadSummary> => {
            const byThread = new Map<ThreadId, Array<FideThreadSuggestion>>();
            for (const row of rows) {
              const list = byThread.get(row.thread_id) ?? [];
              list.push(fromRow(row));
              byThread.set(row.thread_id, list);
            }
            const entries: FidePendingSuggestionThreadSummary[] = [];
            for (const [threadId, list] of byThread) {
              const latest = list.at(-1)!;
              entries.push({
                threadId,
                count: NonNegativeInt.make(list.length),
                latestSuggestionId: latest.id,
                latestAuthorName: latest.authorName,
                latestText: latest.text,
                latestCreatedAt: latest.createdAt,
              });
            }
            return entries;
          }),
        );

      return ThreadSuggestionStore.of({
        list: Effect.fn("ThreadSuggestionStore.list")(readList),

        changes: (threadId) =>
          Stream.unwrap(
            Effect.gen(function* () {
              const subscription = yield* PubSub.subscribe(changed);
              const initial = yield* readList(threadId);
              const updates = Stream.fromSubscription(subscription).pipe(
                Stream.filter((changedThreadId) => changedThreadId === threadId),
                Stream.mapEffect(() => readList(threadId)),
              );
              return Stream.concat(Stream.succeed(initial), updates);
            }),
          ),

        summaryChanges: () =>
          Stream.unwrap(
            Effect.gen(function* () {
              const subscription = yield* PubSub.subscribe(changed);
              const initial = yield* readSummary();
              const updates = Stream.fromSubscription(subscription).pipe(
                Stream.mapEffect(() => readSummary()),
              );
              return Stream.concat(Stream.succeed(initial), updates);
            }),
          ),

        get: Effect.fn("ThreadSuggestionStore.get")(function* ({ threadId, suggestionId }) {
          const list = yield* readList(threadId);
          return list.find((item) => item.id === suggestionId) ?? null;
        }),

        add: Effect.fn("ThreadSuggestionStore.add")(function* (input) {
          const text = input.text.trim();
          if (text.length === 0) {
            return yield* new ThreadSuggestionStoreError({
              problem: "Write a message before suggesting it.",
            });
          }
          if (text.length > FIDE_SUGGESTION_MAX_LENGTH) {
            return yield* new ThreadSuggestionStoreError({
              problem: `Suggested messages can be at most ${FIDE_SUGGESTION_MAX_LENGTH} characters.`,
            });
          }
          return yield* lock.withPermits(1)(
            Effect.gen(function* () {
              const suggestion = yield* db(
                sql.withTransaction(
                  Effect.gen(function* () {
                    const existing = yield* readList(input.threadId);
                    if (existing.length >= FIDE_PENDING_SUGGESTION_LIMIT) {
                      return yield* new ThreadSuggestionStoreError({
                        problem:
                          "Wait for the environment owner to review earlier suggested messages.",
                      });
                    }
                    const id = TrimmedNonEmptyString.make(yield* random.uuidV4());
                    const now = yield* DateTime.now;
                    const suggestion: FideThreadSuggestion = {
                      id,
                      threadId: input.threadId,
                      authorUserId: input.authorUserId,
                      authorName: sanitizeSuggestionAuthorName(input.authorName),
                      text,
                      ...(input.modelSelection === undefined
                        ? {}
                        : { modelSelection: input.modelSelection }),
                      createdAt: IsoDateTime.make(DateTime.formatIso(now)),
                    };
                    yield* db(insertRow(toRow(suggestion)));
                    return suggestion;
                  }),
                ),
              );
              yield* PubSub.publish(changed, input.threadId);
              return suggestion;
            }),
          );
        }),

        remove: Effect.fn("ThreadSuggestionStore.remove")(function* ({ threadId, suggestionId }) {
          return yield* lock.withPermits(1)(
            Effect.gen(function* () {
              if (sendingIds.has(suggestionId)) {
                return yield* new ThreadSuggestionStoreError({
                  problem: "This suggested message is already being sent.",
                });
              }
              const target = yield* db(
                sql.withTransaction(
                  Effect.gen(function* () {
                    const target = (yield* readList(threadId)).find(
                      (item) => item.id === suggestionId,
                    );
                    if (target === undefined) {
                      return yield* new ThreadSuggestionStoreError({
                        problem: "This suggested message is no longer pending.",
                      });
                    }
                    yield* db(deleteRow({ thread_id: threadId, suggestion_id: suggestionId }));
                    return target;
                  }),
                ),
              );
              yield* PubSub.publish(changed, threadId);
              return target;
            }),
          );
        }),

        claimForSend: Effect.fn("ThreadSuggestionStore.claimForSend")(function* ({
          threadId,
          suggestionId,
        }) {
          return yield* lock.withPermits(1)(
            Effect.gen(function* () {
              if (sendingIds.has(suggestionId)) {
                return yield* new ThreadSuggestionStoreError({
                  problem: "This suggested message is already being sent.",
                });
              }
              const target = (yield* readList(threadId)).find((item) => item.id === suggestionId);
              if (target === undefined) {
                return yield* new ThreadSuggestionStoreError({
                  problem: "This suggested message is no longer pending.",
                });
              }
              sendingIds.add(suggestionId);
              return target;
            }),
          );
        }),

        finishSend: Effect.fn("ThreadSuggestionStore.finishSend")(function* ({
          threadId,
          suggestionId,
          sent,
        }) {
          return yield* lock.withPermits(1)(
            Effect.gen(function* () {
              sendingIds.delete(suggestionId);
              if (!sent) return;
              const removed = yield* db(
                sql.withTransaction(
                  Effect.gen(function* () {
                    const existing = yield* readList(threadId);
                    if (!existing.some((item) => item.id === suggestionId)) return false;
                    yield* db(deleteRow({ thread_id: threadId, suggestion_id: suggestionId }));
                    return true;
                  }),
                ),
              );
              if (removed) yield* PubSub.publish(changed, threadId);
            }),
          );
        }),

        clearThread: Effect.fn("ThreadSuggestionStore.clearThread")(function* (threadId) {
          return yield* lock.withPermits(1)(
            Effect.gen(function* () {
              const removed = yield* db(
                sql.withTransaction(
                  Effect.gen(function* () {
                    const existing = yield* readList(threadId);
                    if (existing.length > 0) yield* db(deleteThreadRows(threadId));
                    return existing;
                  }),
                ),
              );
              if (removed.length === 0) return;
              for (const item of removed) sendingIds.delete(item.id);
              yield* PubSub.publish(changed, threadId);
            }),
          );
        }),
      });
    }),
  ).pipe(Layer.provide(NodeCrypto.layer));
}
