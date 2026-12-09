import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, FidePendingSuggestionsSummary, ThreadId } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { useEffect, useRef } from "react";

import { toastManager } from "~/components/ui/toast";
import { environmentPresentations } from "~/state/presentation";
import { buildThreadRouteParams } from "~/threadRoutes";
import { useFideRouter } from "../FideCloudProvider";
import { useFideProviderEligibility } from "../useFideProviderEligibility";
import {
  clearEnvironmentPendingSuggestionCounts,
  diffArrivedSuggestions,
  formatSuggestionToastPreview,
  setEnvironmentPendingSuggestionCounts,
} from "./pendingSuggestionCounts";
import { threadSuggestionsSummarySubscription } from "./suggestionCommands";

const EMPTY_SUMMARY_ATOM: Atom.Atom<AsyncResult.AsyncResult<FidePendingSuggestionsSummary, never>> =
  Atom.make(AsyncResult.initial<FidePendingSuggestionsSummary, never>());

function isViewingThread(
  router: ReturnType<typeof useFideRouter>,
  environmentId: EnvironmentId,
  threadId: ThreadId,
): boolean {
  if (!router) return false;
  const params = buildThreadRouteParams(scopeThreadRef(environmentId, threadId));
  const current = router.state.location.pathname;
  return current === `/${params.environmentId}/${params.threadId}`;
}

function FideEnvironmentSuggestionsWatcher({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const router = useFideRouter();
  const eligibility = useFideProviderEligibility(environmentId);
  const shouldSubscribe =
    eligibility.status === "loaded" &&
    eligibility.result.accessScope === "shared" &&
    !eligibility.result.restricted;

  const result = useAtomValue(
    shouldSubscribe
      ? threadSuggestionsSummarySubscription({ environmentId, input: {} })
      : EMPTY_SUMMARY_ATOM,
  );
  const summary = shouldSubscribe ? AsyncResult.getOrElse(result, () => null) : null;
  const seenByThreadRef = useRef<ReadonlyMap<ThreadId, string> | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs incoming stream snapshots to the external sidebar count store and fires imperative toasts
  useEffect(() => {
    if (!shouldSubscribe) {
      seenByThreadRef.current = null;
      clearEnvironmentPendingSuggestionCounts(environmentId);
      return;
    }
    if (summary === null) return;
    if (!summary.canSend) {
      seenByThreadRef.current = null;
      clearEnvironmentPendingSuggestionCounts(environmentId);
      return;
    }

    setEnvironmentPendingSuggestionCounts(environmentId, summary.threads);
    const { nextSeen, arrived } = diffArrivedSuggestions(seenByThreadRef.current, summary.threads);
    seenByThreadRef.current = nextSeen;

    for (const entry of arrived) {
      if (isViewingThread(router, environmentId, entry.threadId)) continue;
      toastManager.add({
        type: "info",
        title: `${entry.latestAuthorName} suggested a message`,
        description: formatSuggestionToastPreview(entry.latestText),
        timeout: 8_000,
        ...(router
          ? {
              actionProps: {
                children: "Open",
                onClick: () => {
                  void router.navigate({
                    to: "/$environmentId/$threadId",
                    params: buildThreadRouteParams(scopeThreadRef(environmentId, entry.threadId)),
                  });
                },
              },
            }
          : {}),
      });
    }
  }, [environmentId, router, shouldSubscribe, summary]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases this environment's sidebar count entry on unmount
  useEffect(
    () => () => {
      clearEnvironmentPendingSuggestionCounts(environmentId);
    },
    [environmentId],
  );

  return null;
}

/**
 * Watches pending teammate message suggestions across owned `Shared` environments so the
 * environment owner sees sidebar badges and toast notifications for threads not currently open.
 */
export function FideSuggestionsWatcher() {
  const presentationById = useAtomValue(environmentPresentations.presentationsAtom);
  const environmentIds = [...presentationById.keys()];
  return (
    <>
      {environmentIds.map((environmentId) => (
        <FideEnvironmentSuggestionsWatcher key={environmentId} environmentId={environmentId} />
      ))}
    </>
  );
}
