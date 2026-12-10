import {
  CommandId,
  type FidePendingSuggestionsSummary,
  FideSuggestionsError,
  type FideSuggestionsResolveInput,
  type FideSuggestionsResolveResult,
  type FideSuggestionsSubmitInput,
  type FideSuggestionsSubmitResult,
  type FideSuggestionsSubscribeInput,
  type FideThreadSuggestion,
  type FideThreadSuggestionsSnapshot,
  type GuestMessageAttribution,
  GuestMessageId,
  GuestShareId,
  MessageId,
  type OrchestrationV2ServerCommand,
  type ThreadId,
  WS_METHODS,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Stream from "effect/Stream";

import type * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import { providerEligibilityExemption } from "../providerEligibility.ts";
import { guardTurnCommand, type ProviderTurnGuard } from "../providerTurnGuard.ts";
import { FideTurnGate, type FideTurnGateShape } from "../turnGate.ts";
import type { ThreadSuggestionStore, ThreadSuggestionStoreError } from "./ThreadSuggestionStore.ts";

const trustedSuggestionGuestAttributions = new WeakSet<GuestMessageAttribution>();

export function isTrustedSuggestionGuestAttribution(
  guest: GuestMessageAttribution | undefined,
): boolean {
  return guest !== undefined && trustedSuggestionGuestAttributions.has(guest);
}

/** Returns the teammate's suggested message text verbatim once approved by the environment owner. */
export function formatSuggestedMessagePrompt(
  suggestion: Pick<FideThreadSuggestion, "authorName" | "text">,
): string {
  return suggestion.text;
}

const toRpcError = (error: ThreadSuggestionStoreError) =>
  new FideSuggestionsError({ message: error.message });

export interface ThreadSuggestionRpcDeps {
  readonly turnGuard: ProviderTurnGuard;
  readonly turnGate: FideTurnGateShape;
  readonly threadManagement: Pick<
    ThreadManagementService.ThreadManagementService["Service"],
    "getThreadShell" | "dispatch"
  >;
}

export function makeThreadSuggestionRpcHandlers(
  store: ThreadSuggestionStore["Service"],
  deps: ThreadSuggestionRpcDeps,
) {
  const readCallerContext = deps.turnGuard.readContext.pipe(
    Effect.mapError(
      () =>
        new FideSuggestionsError({
          message: "Fide couldn't verify your environment access. Try again.",
        }),
    ),
  );

  const requireThread = Effect.fn("fide.suggestions.requireThread")(function* (
    threadId: ThreadId,
    options: { readonly allowArchived: boolean },
  ) {
    const shell = yield* deps.threadManagement
      .getThreadShell(threadId)
      .pipe(
        Effect.mapError(() => new FideSuggestionsError({ message: "Could not read this thread." })),
      );
    if (shell === null || shell.deletedAt !== null) {
      return yield* new FideSuggestionsError({ message: "This thread no longer exists." });
    }
    if (!options.allowArchived && shell.archivedAt !== null) {
      return yield* new FideSuggestionsError({
        message: "Archived threads cannot accept suggested messages.",
      });
    }
  });

  return {
    [WS_METHODS.fideSuggestionsSubscribe]: ({ threadId }: FideSuggestionsSubscribeInput) =>
      Stream.unwrap(
        requireThread(threadId, { allowArchived: true }).pipe(
          Effect.as(
            store.changes(threadId).pipe(
              Stream.mapError(toRpcError),
              Stream.mapEffect((suggestions) =>
                readCallerContext.pipe(
                  Effect.map((context): FideThreadSuggestionsSnapshot => ({
                    suggestions,
                    canSend: providerEligibilityExemption(context) !== null,
                    callerUserId: context.callerUserId,
                  })),
                ),
              ),
            ),
          ),
        ),
      ),

    [WS_METHODS.fideSuggestionsSubscribeSummary]: () =>
      store.summaryChanges().pipe(
        Stream.mapError(toRpcError),
        Stream.mapEffect((threads) =>
          readCallerContext.pipe(
            Effect.map((context): FidePendingSuggestionsSummary => {
              const canSend = providerEligibilityExemption(context) !== null;
              return {
                canSend,
                threads: canSend ? threads : [],
              };
            }),
          ),
        ),
      ),

    [WS_METHODS.fideSuggestionsSubmit]: Effect.fn("fide.suggestions.submit")(function* (
      input: FideSuggestionsSubmitInput,
    ): Effect.fn.Return<FideSuggestionsSubmitResult, FideSuggestionsError> {
      yield* requireThread(input.threadId, { allowArchived: false });
      const context = yield* readCallerContext;
      if (context.accessScope === "shared" && context.ownerUserId === null) {
        return yield* new FideSuggestionsError({
          message:
            "This shared environment has no owner to approve suggested messages. Ask a workspace admin to connect a usage-billed credential.",
        });
      }
      const suggestion = yield* store
        .add({
          threadId: input.threadId,
          authorUserId: context.callerUserId,
          authorName: input.authorName,
          text: input.text,
          modelSelection: input.modelSelection,
        })
        .pipe(Effect.mapError(toRpcError));
      return { suggestion };
    }),

    [WS_METHODS.fideSuggestionsResolve]: Effect.fn("fide.suggestions.resolve")(function* (
      input: FideSuggestionsResolveInput,
    ): Effect.fn.Return<FideSuggestionsResolveResult, FideSuggestionsError> {
      const context = yield* readCallerContext;
      const canSend = providerEligibilityExemption(context) !== null;

      if (input.decision === "dismiss") {
        const existing = yield* store
          .get({ threadId: input.threadId, suggestionId: input.suggestionId })
          .pipe(Effect.mapError(toRpcError));
        if (existing === null) {
          return yield* new FideSuggestionsError({
            message: "This suggested message is no longer pending.",
          });
        }
        const isAuthor =
          context.callerUserId !== null && existing.authorUserId === context.callerUserId;
        if (!canSend && !isAuthor) {
          return yield* new FideSuggestionsError({
            message:
              "Only the environment owner or the person who suggested this message can dismiss it.",
          });
        }
        yield* store
          .remove({ threadId: input.threadId, suggestionId: input.suggestionId })
          .pipe(Effect.mapError(toRpcError));
        return { status: "dismissed" as const };
      }

      if (!canSend) {
        return yield* new FideSuggestionsError({
          message: "Only the environment owner can send suggested messages.",
        });
      }

      yield* requireThread(input.threadId, { allowArchived: false });
      // Keep claim/release uninterruptible so a dropped socket never leaves a suggestion stuck.
      return yield* Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const suggestion = yield* store
            .claimForSend({ threadId: input.threadId, suggestionId: input.suggestionId })
            .pipe(Effect.mapError(toRpcError));

          // Deterministic per-suggestion commandId ensures retries replay idempotently.
          const commandId = CommandId.make(`fide:suggestion:${suggestion.id}`);
          const guest: GuestMessageAttribution = {
            guestMessageId: GuestMessageId.make(suggestion.id),
            name: suggestion.authorName,
            text: suggestion.text,
            shareId: GuestShareId.make("fide-suggestion"),
          };
          trustedSuggestionGuestAttributions.add(guest);
          const command: Extract<
            OrchestrationV2ServerCommand,
            { readonly type: "message.dispatch" }
          > = {
            type: "message.dispatch",
            commandId,
            threadId: suggestion.threadId,
            messageId: MessageId.make(commandId),
            text: formatSuggestedMessagePrompt(suggestion),
            attachments: [],
            ...(suggestion.modelSelection === undefined
              ? {}
              : { modelSelection: suggestion.modelSelection }),
            context: {
              version: 1,
              records: [],
              guest,
              fideSender: {
                userId: suggestion.authorUserId,
                name: suggestion.authorName,
              },
            },
            dispatchMode: { type: "queue_after_active" },
            createdBy: "user",
            creationSource: "web",
          };

          const exit = yield* Effect.exit(
            restore(
              guardTurnCommand(deps.turnGuard, command).pipe(
                Effect.mapError((error) => new FideSuggestionsError({ message: error.message })),
                Effect.andThen(
                  deps.threadManagement.dispatch(command).pipe(
                    Effect.provideService(FideTurnGate, deps.turnGate),
                    Effect.mapError(
                      (error) =>
                        new FideSuggestionsError({
                          message: error.message || "Could not send this suggested message.",
                        }),
                    ),
                  ),
                ),
              ),
            ),
          );
          if (Exit.isFailure(exit)) {
            yield* store
              .finishSend({
                threadId: input.threadId,
                suggestionId: input.suggestionId,
                sent: false,
              })
              .pipe(Effect.ignore);
            return yield* Effect.failCause(exit.cause);
          }
          yield* store
            .finishSend({
              threadId: input.threadId,
              suggestionId: input.suggestionId,
              sent: true,
            })
            .pipe(Effect.mapError(toRpcError));
          return { status: "sent" as const };
        }),
      );
    }),
  };
}
