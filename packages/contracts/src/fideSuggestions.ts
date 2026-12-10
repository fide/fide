import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";

import { EnvironmentAuthorizationError } from "./auth.ts";
import {
  IsoDateTime,
  NonNegativeInt,
  ThreadId,
  TrimmedNonEmptyString,
  TrimmedString,
} from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";

export const FIDE_SUGGESTION_MAX_LENGTH = 4_000;
export const FIDE_SUGGESTION_AUTHOR_NAME_MAX_LENGTH = 40;
export const FIDE_PENDING_SUGGESTION_LIMIT = 10;

export const FideThreadSuggestion = Schema.Struct({
  id: TrimmedNonEmptyString,
  threadId: ThreadId,
  authorUserId: Schema.NullOr(Schema.String),
  authorName: TrimmedNonEmptyString,
  text: Schema.String,
  /** Optional provider/model the teammate selected when suggesting the message. */
  modelSelection: Schema.optional(ModelSelection),
  createdAt: IsoDateTime,
});
export type FideThreadSuggestion = typeof FideThreadSuggestion.Type;

export const FideThreadSuggestionsSnapshot = Schema.Struct({
  suggestions: Schema.Array(FideThreadSuggestion),
  /** True for the environment owner or unrestricted sessions, who may approve and send. */
  canSend: Schema.Boolean,
  /** Verified caller identity on a shared Fide Connect link, for matching own suggestions. */
  callerUserId: Schema.NullOr(Schema.String),
});
export type FideThreadSuggestionsSnapshot = typeof FideThreadSuggestionsSnapshot.Type;

export const FideSuggestionsSubscribeInput = Schema.Struct({
  threadId: ThreadId,
});
export type FideSuggestionsSubscribeInput = typeof FideSuggestionsSubscribeInput.Type;

export const FidePendingSuggestionThreadSummary = Schema.Struct({
  threadId: ThreadId,
  count: NonNegativeInt,
  latestSuggestionId: TrimmedNonEmptyString,
  latestAuthorName: TrimmedNonEmptyString,
  latestText: Schema.String,
  latestCreatedAt: IsoDateTime,
});
export type FidePendingSuggestionThreadSummary = typeof FidePendingSuggestionThreadSummary.Type;

export const FidePendingSuggestionsSummary = Schema.Struct({
  /** True for the environment owner or unrestricted sessions, who should be notified. */
  canSend: Schema.Boolean,
  threads: Schema.Array(FidePendingSuggestionThreadSummary),
});
export type FidePendingSuggestionsSummary = typeof FidePendingSuggestionsSummary.Type;

export const FideSuggestionsSubscribeSummaryInput = Schema.Struct({});
export type FideSuggestionsSubscribeSummaryInput = typeof FideSuggestionsSubscribeSummaryInput.Type;

export const FideSuggestionsSubmitInput = Schema.Struct({
  threadId: ThreadId,
  text: TrimmedNonEmptyString.check(Schema.isMaxLength(FIDE_SUGGESTION_MAX_LENGTH)),
  authorName: Schema.optionalKey(
    TrimmedString.check(Schema.isMaxLength(FIDE_SUGGESTION_AUTHOR_NAME_MAX_LENGTH)),
  ),
  modelSelection: Schema.optionalKey(ModelSelection),
});
export type FideSuggestionsSubmitInput = typeof FideSuggestionsSubmitInput.Type;

export const FideSuggestionsSubmitResult = Schema.Struct({
  suggestion: FideThreadSuggestion,
});
export type FideSuggestionsSubmitResult = typeof FideSuggestionsSubmitResult.Type;

export const FideSuggestionsResolveDecision = Schema.Literals(["send", "dismiss"]);
export type FideSuggestionsResolveDecision = typeof FideSuggestionsResolveDecision.Type;

export const FideSuggestionsResolveInput = Schema.Struct({
  threadId: ThreadId,
  suggestionId: TrimmedNonEmptyString,
  decision: FideSuggestionsResolveDecision,
});
export type FideSuggestionsResolveInput = typeof FideSuggestionsResolveInput.Type;

export const FideSuggestionsResolveResult = Schema.Struct({
  status: Schema.Literals(["sent", "dismissed"]),
});
export type FideSuggestionsResolveResult = typeof FideSuggestionsResolveResult.Type;

export class FideSuggestionsError extends Schema.TaggedError<FideSuggestionsError>()(
  "FideSuggestionsError",
  { message: Schema.String },
) {}

export const FIDE_SUGGESTIONS_WS_METHODS = {
  fideSuggestionsSubscribe: "fide.suggestions.subscribe",
  fideSuggestionsSubscribeSummary: "fide.suggestions.subscribeSummary",
  fideSuggestionsSubmit: "fide.suggestions.submit",
  fideSuggestionsResolve: "fide.suggestions.resolve",
} as const;

export const FideSuggestionsRpcs = [
  Rpc.make(FIDE_SUGGESTIONS_WS_METHODS.fideSuggestionsSubscribe, {
    payload: FideSuggestionsSubscribeInput,
    success: FideThreadSuggestionsSnapshot,
    error: Schema.Union([FideSuggestionsError, EnvironmentAuthorizationError]),
    stream: true,
  }),
  Rpc.make(FIDE_SUGGESTIONS_WS_METHODS.fideSuggestionsSubscribeSummary, {
    payload: FideSuggestionsSubscribeSummaryInput,
    success: FidePendingSuggestionsSummary,
    error: Schema.Union([FideSuggestionsError, EnvironmentAuthorizationError]),
    stream: true,
  }),
  Rpc.make(FIDE_SUGGESTIONS_WS_METHODS.fideSuggestionsSubmit, {
    payload: FideSuggestionsSubmitInput,
    success: FideSuggestionsSubmitResult,
    error: Schema.Union([FideSuggestionsError, EnvironmentAuthorizationError]),
  }),
  Rpc.make(FIDE_SUGGESTIONS_WS_METHODS.fideSuggestionsResolve, {
    payload: FideSuggestionsResolveInput,
    success: FideSuggestionsResolveResult,
    error: Schema.Union([FideSuggestionsError, EnvironmentAuthorizationError]),
  }),
] as const;
