import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type FideThreadSuggestion,
  type FideThreadSuggestionsSnapshot,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { useState } from "react";

import { guestBubbleClassName } from "~/components/chat/guestMessageStyle";
import { Button } from "~/components/ui/button";
import { toastManager } from "~/components/ui/toast";
import { m } from "~/i18n/messages";
import { cn } from "~/lib/utils";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { useFideProviderEligibility } from "../useFideProviderEligibility";
import {
  resolveThreadSuggestionCommand,
  threadSuggestionsSubscription,
} from "./suggestionCommands";

const EMPTY_SUGGESTIONS_ATOM: Atom.Atom<
  AsyncResult.AsyncResult<FideThreadSuggestionsSnapshot, never>
> = Atom.make(AsyncResult.initial<FideThreadSuggestionsSnapshot, never>());

const EMPTY_SNAPSHOT: FideThreadSuggestionsSnapshot = {
  suggestions: [],
  canSend: false,
  callerUserId: null,
};

/**
 * Live pending teammate message suggestions for an open thread on a `Shared` Fide server.
 * Skips subscribing on `local`, `personal`, and stock T3 servers.
 */
export function useFideThreadSuggestions(
  threadRef: ScopedThreadRef | null,
): FideThreadSuggestionsSnapshot {
  const eligibility = useFideProviderEligibility(threadRef?.environmentId ?? null);
  const shouldSubscribe =
    threadRef !== null &&
    eligibility.status === "loaded" &&
    eligibility.result.accessScope === "shared";
  const result = useAtomValue(
    shouldSubscribe
      ? threadSuggestionsSubscription({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId },
        })
      : EMPTY_SUGGESTIONS_ATOM,
  );
  return AsyncResult.getOrElse(result, () => EMPTY_SNAPSHOT);
}

/** Shown above the composer input when a teammate's selected provider is in Suggest mode. */
export function FideSuggestModeBar() {
  return (
    <div
      role="status"
      className="flex items-center justify-between gap-2 border-b border-dashed border-guest/40 bg-guest-surface/35 px-3 py-1.5 text-xs text-guest-foreground sm:px-4"
    >
      <span>Suggesting a message. The environment owner can send or dismiss it.</span>
    </div>
  );
}

/**
 * Pending teammate suggestions at the bottom of the timeline, matching Guest links' dashed bubble
 * treatment: the environment owner can Send or Dismiss, and the author can Withdraw.
 */
export function FidePendingSuggestions({
  threadRef,
  snapshot,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly snapshot: FideThreadSuggestionsSnapshot;
}) {
  const canOperate = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const resolveCommand = useAtomCommand(resolveThreadSuggestionCommand, { reportFailure: false });
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(new Set());

  if (snapshot.suggestions.length === 0) return null;

  const resolve = async (suggestion: FideThreadSuggestion, decision: "send" | "dismiss") => {
    setBusyIds((ids) => new Set(ids).add(suggestion.id));
    const result = await resolveCommand({
      environmentId: threadRef.environmentId,
      input: {
        threadId: threadRef.threadId,
        suggestionId: suggestion.id,
        decision,
      },
    });
    setBusyIds((ids) => {
      const next = new Set(ids);
      next.delete(suggestion.id);
      return next;
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const cause = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title:
          decision === "send" ? "Could not send suggested message" : "Could not dismiss suggestion",
        description: thrownErrorMessage(cause, m) ?? "Try again.",
      });
    }
  };

  const count = snapshot.suggestions.length;
  return (
    <ol
      className="chat-content-lane flex flex-col gap-4 pb-4"
      aria-label={`${count} suggested ${count === 1 ? "message" : "messages"} waiting`}
      aria-live="polite"
    >
      {snapshot.suggestions.map((suggestion) => {
        const busy = busyIds.has(suggestion.id);
        const isMine =
          snapshot.callerUserId !== null && suggestion.authorUserId === snapshot.callerUserId;
        return (
          <li key={suggestion.id} className="flex flex-col items-end gap-1">
            <p className="me-1 text-2xs text-guest-foreground">
              {suggestion.authorName} · suggested
            </p>
            <div
              className={cn(
                "flex min-w-0 max-w-[80%] flex-col gap-2 rounded-2xl p-3 text-foreground",
                guestBubbleClassName(true),
              )}
            >
              <p className="text-sm leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
                {suggestion.text}
              </p>
            </div>
            {canOperate && snapshot.canSend ? (
              <div className="flex items-center gap-1 pe-1">
                <Button
                  size="xs"
                  variant="ghost-muted"
                  disabled={busy}
                  aria-label={`Dismiss suggested message from ${suggestion.authorName}`}
                  onClick={() => void resolve(suggestion, "dismiss")}
                >
                  Dismiss
                </Button>
                <Button
                  size="xs"
                  disabled={busy}
                  aria-label={`Send suggested message from ${suggestion.authorName}`}
                  onClick={() => void resolve(suggestion, "send")}
                >
                  Send
                </Button>
              </div>
            ) : (
              <div className="flex items-center gap-2 pe-1">
                <span className="text-2xs text-muted-foreground">
                  Waiting for environment owner
                </span>
                {canOperate && isMine ? (
                  <Button
                    size="xs"
                    variant="ghost-muted"
                    disabled={busy}
                    aria-label="Withdraw your suggested message"
                    onClick={() => void resolve(suggestion, "dismiss")}
                  >
                    Withdraw
                  </Button>
                ) : null}
              </div>
            )}
          </li>
        );
      })}
    </ol>
  );
}
