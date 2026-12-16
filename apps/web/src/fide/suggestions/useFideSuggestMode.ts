import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type {
  EnvironmentId,
  ModelSelection,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import { useMessages } from "gt-react";
import { useState } from "react";

import { toastManager } from "~/components/ui/toast";
import { useAtomCommand } from "~/state/use-atom-command";
import { readFideCloudUserDisplayName } from "../fideCloudSessionState";
import { type FideProviderEligibilityState, providerBlockMessage } from "../providerEligibility";
import { useFideProviderEligibility } from "../useFideProviderEligibility";
import { submitThreadSuggestionCommand } from "./suggestionCommands";

/** Whether this caller is a non-owner on an owned `Shared` environment where Suggest is available. */
export function canSuggestOnEnvironment(input: {
  readonly isServerThread: boolean;
  readonly isLocalDraftThread?: boolean | undefined;
  readonly eligibility: FideProviderEligibilityState;
  readonly selectedInstanceId: ProviderInstanceId | null;
}): boolean {
  if ((!input.isServerThread && !input.isLocalDraftThread) || input.selectedInstanceId === null) {
    return false;
  }
  if (input.eligibility.status !== "loaded") return false;
  return input.eligibility.result.restricted && input.eligibility.result.hasOwner;
}

/**
 * Whether a connected teammate's composer must suggest a message for the environment owner
 * instead of dispatching a turn directly (because the selected provider is blocked for non-owners).
 */
export function shouldSuggestMessage(input: {
  readonly isServerThread: boolean;
  readonly isLocalDraftThread?: boolean | undefined;
  readonly eligibility: FideProviderEligibilityState;
  readonly selectedInstanceId: ProviderInstanceId | null;
}): boolean {
  if (!canSuggestOnEnvironment(input)) return false;
  return providerBlockMessage(input.eligibility, input.selectedInstanceId!) !== null;
}

export function deriveDraftSuggestionTitle(text: string): string {
  const firstLine =
    text
      .split(/\r?\n/)
      .map((line) => line.replace(/\s+/g, " ").trim())
      .find((line) => line.length > 0) ?? "";
  if (firstLine.length === 0) return "Suggested thread";
  if (firstLine.length <= 80) return firstLine;
  return `${firstLine.slice(0, 79).trimEnd()}…`;
}

export interface FideSuggestModeHandle {
  readonly isSharedEnvironment: boolean;
  readonly callerUserId: string | null;
  readonly isSuggesting: boolean;
  readonly canToggleSuggest: boolean;
  readonly onToggleSuggest: () => void;
  readonly isSubmitting: boolean;
  readonly submitSuggestion: (input: {
    readonly text: string;
    readonly hasAttachments: boolean;
    readonly modelSelection?: ModelSelection | undefined;
    readonly ensureServerThread?: (() => Promise<ThreadId | null>) | undefined;
  }) => Promise<boolean>;
}

export function useFideSuggestMode(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | null;
  readonly isServerThread: boolean;
  readonly isLocalDraftThread: boolean;
  readonly selectedInstanceId: ProviderInstanceId | null;
}): FideSuggestModeHandle {
  const m = useMessages();
  const eligibility = useFideProviderEligibility(input.environmentId);
  const submit = useAtomCommand(submitThreadSuggestionCommand, { reportFailure: false });
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [preferSuggest, setPreferSuggest] = useState(false);

  const isSharedEnvironment =
    eligibility.status === "loaded" && eligibility.result.accessScope === "shared";
  const callerUserId =
    eligibility.status === "loaded" ? (eligibility.result.callerUserId ?? null) : null;

  const canSuggest =
    input.threadId !== null &&
    canSuggestOnEnvironment({
      isServerThread: input.isServerThread,
      isLocalDraftThread: input.isLocalDraftThread,
      eligibility,
      selectedInstanceId: input.selectedInstanceId,
    });
  const mustSuggest =
    input.threadId !== null &&
    shouldSuggestMessage({
      isServerThread: input.isServerThread,
      isLocalDraftThread: input.isLocalDraftThread,
      eligibility,
      selectedInstanceId: input.selectedInstanceId,
    });
  const canToggleSuggest = canSuggest && !mustSuggest;
  const isSuggesting = mustSuggest || (canToggleSuggest && preferSuggest);

  const onToggleSuggest = () => {
    setPreferSuggest((current) => !current);
  };

  const submitSuggestion = async ({
    text,
    hasAttachments,
    modelSelection,
    ensureServerThread,
  }: {
    readonly text: string;
    readonly hasAttachments: boolean;
    readonly modelSelection?: ModelSelection | undefined;
    readonly ensureServerThread?: (() => Promise<ThreadId | null>) | undefined;
  }): Promise<boolean> => {
    if (!isSuggesting || input.threadId === null) return false;
    if (hasAttachments) {
      toastManager.add({
        type: "warning",
        title: "Suggested messages support text only",
        description:
          "Remove attachments to suggest a message, or switch to a usage-billed provider to send directly.",
      });
      return false;
    }
    const trimmed = text.trim();
    if (trimmed.length === 0) return false;
    const authorName = readFideCloudUserDisplayName() ?? undefined;
    setIsSubmitting(true);
    let targetThreadId: ThreadId | null = input.threadId;
    if (ensureServerThread) {
      targetThreadId = await ensureServerThread();
      if (targetThreadId === null) {
        setIsSubmitting(false);
        return false;
      }
    }
    const result = await submit({
      environmentId: input.environmentId,
      input: {
        threadId: targetThreadId,
        text: trimmed,
        ...(authorName ? { authorName } : {}),
        ...(modelSelection ? { modelSelection } : {}),
      },
    });
    setIsSubmitting(false);
    if (result._tag === "Success") return true;
    if (isAtomCommandInterrupted(result)) return false;
    const cause = squashAtomCommandFailure(result);
    toastManager.add({
      type: "error",
      title: "Could not suggest message",
      description: thrownErrorMessage(cause, m) ?? "Try again.",
    });
    return false;
  };

  return {
    isSharedEnvironment,
    callerUserId,
    isSuggesting,
    canToggleSuggest,
    onToggleSuggest,
    isSubmitting,
    submitSuggestion,
  };
}
