import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  FIDE_PENDING_SUGGESTION_LIMIT,
  FIDE_SUGGESTION_AUTHOR_NAME_MAX_LENGTH,
  FIDE_SUGGESTION_MAX_LENGTH,
  type FidePendingSuggestionThreadSummary,
  FideThreadSuggestion,
  IsoDateTime,
  type ModelSelection,
  NonNegativeInt,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../../config.ts";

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

const RecordFile = Schema.Struct({
  threads: Schema.Record(Schema.String, Schema.Array(FideThreadSuggestion)),
});
const decodeRecordFile = Schema.decodeUnknownEffect(Schema.fromJsonString(RecordFile));

type SuggestionsByThread = Readonly<Record<string, ReadonlyArray<FideThreadSuggestion>>>;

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
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const random = yield* SecureRandom.SecureRandom;
      const io = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
      const file = path.join(config.stateDir, "fide", "thread-suggestions.json");
      const lock = yield* Semaphore.make(1);
      const changed = yield* PubSub.unbounded<ThreadId>();
      const sendingIds = new Set<string>();
      let cache: SuggestionsByThread | undefined;

      const corrupt = (detail: string) =>
        new ThreadSuggestionStoreError({
          problem: `${file} ${detail}. Fix or delete the file to reset pending suggested messages.`,
        });

      const load = Effect.gen(function* () {
        if (cache !== undefined) return cache;
        const present = yield* fs
          .exists(file)
          .pipe(Effect.mapError((cause) => corrupt(`cannot be inspected (${cause.message})`)));
        if (!present) {
          cache = {};
          return cache;
        }
        const text = yield* fs
          .readFileString(file)
          .pipe(Effect.mapError((cause) => corrupt(`cannot be read (${cause.message})`)));
        const decoded = yield* decodeRecordFile(text).pipe(
          Effect.mapError((cause) =>
            corrupt(`is not a valid thread suggestions store (${cause.message})`),
          ),
        );
        cache = decoded.threads;
        return cache;
      });

      const save = (next: SuggestionsByThread) =>
        writeFileStringAtomically({
          filePath: file,
          contents: `${JSON.stringify({ threads: next }, null, 2)}\n`,
        }).pipe(
          Effect.provide(io),
          Effect.mapError(
            (cause) =>
              new ThreadSuggestionStoreError({
                problem: `${file} could not be written (${cause.message}); check that the folder is writable.`,
              }),
          ),
        );

      const withThreadUpdated = (
        current: SuggestionsByThread,
        threadId: ThreadId,
        nextList: ReadonlyArray<FideThreadSuggestion>,
      ): SuggestionsByThread => {
        const { [threadId]: _previous, ...others } = current;
        return nextList.length === 0 ? others : { ...others, [threadId]: nextList };
      };

      const readList = (threadId: ThreadId) =>
        lock
          .withPermits(1)(load)
          .pipe(Effect.map((byThread) => byThread[threadId] ?? []));

      const readSummary = () =>
        lock
          .withPermits(1)(load)
          .pipe(
            Effect.map((byThread): ReadonlyArray<FidePendingSuggestionThreadSummary> => {
              const entries: FidePendingSuggestionThreadSummary[] = [];
              for (const [rawThreadId, list] of Object.entries(byThread)) {
                const latest = list.at(-1);
                if (!latest) continue;
                entries.push({
                  threadId: ThreadId.make(rawThreadId),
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
              const current = yield* load;
              const existing = current[input.threadId] ?? [];
              if (existing.length >= FIDE_PENDING_SUGGESTION_LIMIT) {
                return yield* new ThreadSuggestionStoreError({
                  problem: "Wait for the environment owner to review earlier suggested messages.",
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
              const next = withThreadUpdated(current, input.threadId, [...existing, suggestion]);
              yield* save(next);
              cache = next;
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
              const current = yield* load;
              const existing = current[threadId] ?? [];
              const target = existing.find((item) => item.id === suggestionId);
              if (target === undefined) {
                return yield* new ThreadSuggestionStoreError({
                  problem: "This suggested message is no longer pending.",
                });
              }
              const next = withThreadUpdated(
                current,
                threadId,
                existing.filter((item) => item.id !== suggestionId),
              );
              yield* save(next);
              cache = next;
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
              const current = yield* load;
              const target = (current[threadId] ?? []).find((item) => item.id === suggestionId);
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
              const current = yield* load;
              const existing = current[threadId] ?? [];
              if (!existing.some((item) => item.id === suggestionId)) return;
              const next = withThreadUpdated(
                current,
                threadId,
                existing.filter((item) => item.id !== suggestionId),
              );
              yield* save(next);
              cache = next;
              yield* PubSub.publish(changed, threadId);
            }),
          );
        }),

        clearThread: Effect.fn("ThreadSuggestionStore.clearThread")(function* (threadId) {
          return yield* lock.withPermits(1)(
            Effect.gen(function* () {
              const current = yield* load;
              const existing = current[threadId];
              if (existing === undefined || existing.length === 0) return;
              for (const item of existing) sendingIds.delete(item.id);
              const next = withThreadUpdated(current, threadId, []);
              yield* save(next);
              cache = next;
              yield* PubSub.publish(changed, threadId);
            }),
          );
        }),
      });
    }),
  ).pipe(Layer.provide(NodeCrypto.layer));
}
