import type { FidePluginEntry, FidePluginHookSummary } from "@t3tools/contracts";

const eventLabels: Readonly<Record<FidePluginHookSummary["event"], string>> = {
  "turn.completed": "A turn ends",
  "thread.created": "A thread is created",
  "thread.settled": "A thread settles",
  "pull-request.changed": "A pull request changes state",
  "prompt.submit": "A prompt is sent",
};

export interface HookDescription {
  /** When the hook fires, with a `turn.completed` hook's statuses and subagent setting. */
  readonly when: string;
  readonly tool: string;
  readonly server: string;
  /** The event fields the hook sends; `event` is the whole payload. */
  readonly fields: ReadonlyArray<string>;
}

export function describeHook(hook: FidePluginHookSummary): HookDescription {
  const statuses = hook.statuses ?? [];
  const qualifiers = [
    hook.event === "turn.completed" && statuses.length > 0
      ? `status ${statuses.join(" or ")}`
      : null,
    hook.includeSubagents === true ? "subagent threads too" : null,
    hook.event === "prompt.submit" && hook.onFailure === "block"
      ? "blocks prompt on failure"
      : null,
  ].filter((part): part is string => part !== null);
  return {
    when:
      qualifiers.length === 0
        ? eventLabels[hook.event]
        : `${eventLabels[hook.event]} (${qualifiers.join(", ")})`,
    tool: hook.tool,
    server: hook.server,
    fields: hook.payloadFields.map((field) => (field === "event" ? "the whole event" : field)),
  };
}

export type HooksReview =
  | { readonly kind: "none" }
  | { readonly kind: "approved" }
  /** Hooks the user has not approved yet, or that changed since they did; none of them run. */
  | { readonly kind: "pending"; readonly changed: boolean; readonly fingerprint: string };

export function hooksReview(entry: FidePluginEntry): HooksReview {
  if (entry.hooksFingerprint === undefined) return { kind: "none" };
  if (entry.hooksPendingReview !== true) return { kind: "approved" };
  return {
    kind: "pending",
    changed: entry.approvedHooksFingerprint !== undefined,
    fingerprint: entry.hooksFingerprint,
  };
}
