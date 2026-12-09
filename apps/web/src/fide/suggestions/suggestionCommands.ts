import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import { WS_METHODS } from "@t3tools/contracts";

import { connectionAtomRuntime } from "~/connection/runtime";

export const threadSuggestionsSubscription = createEnvironmentRpcSubscriptionAtomFamily(
  connectionAtomRuntime,
  {
    label: "environment-stream:fide-suggestions:subscribe",
    tag: WS_METHODS.fideSuggestionsSubscribe,
    idleTtlMs: 30_000,
  },
);

export const threadSuggestionsSummarySubscription = createEnvironmentRpcSubscriptionAtomFamily(
  connectionAtomRuntime,
  {
    label: "environment-stream:fide-suggestions:subscribe-summary",
    tag: WS_METHODS.fideSuggestionsSubscribeSummary,
    idleTtlMs: 30_000,
  },
);

export const submitThreadSuggestionCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-command:fide-suggestions:submit",
  tag: WS_METHODS.fideSuggestionsSubmit,
});

export const resolveThreadSuggestionCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-command:fide-suggestions:resolve",
  tag: WS_METHODS.fideSuggestionsResolve,
});
