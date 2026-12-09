import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type {
  EnvironmentId,
  FidePendingSuggestionThreadSummary,
  ThreadId,
} from "@t3tools/contracts";
import { useSyncExternalStore } from "react";

const countsByEnvironment = new Map<EnvironmentId, Map<string, number>>();
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function readPendingSuggestionCount(environmentId: EnvironmentId, threadId: ThreadId): number {
  const byThread = countsByEnvironment.get(environmentId);
  if (!byThread) return 0;
  return byThread.get(scopedThreadKey(scopeThreadRef(environmentId, threadId))) ?? 0;
}

export function setEnvironmentPendingSuggestionCounts(
  environmentId: EnvironmentId,
  threads: ReadonlyArray<Pick<FidePendingSuggestionThreadSummary, "threadId" | "count">>,
): void {
  const next = new Map<string, number>();
  for (const entry of threads) {
    if (entry.count > 0) {
      next.set(scopedThreadKey(scopeThreadRef(environmentId, entry.threadId)), entry.count);
    }
  }
  const prev = countsByEnvironment.get(environmentId);
  if (prev && prev.size === next.size) {
    let unchanged = true;
    for (const [key, value] of next) {
      if (prev.get(key) !== value) {
        unchanged = false;
        break;
      }
    }
    if (unchanged) return;
  }
  if (next.size === 0) {
    if (!countsByEnvironment.delete(environmentId)) return;
  } else {
    countsByEnvironment.set(environmentId, next);
  }
  notify();
}

export function clearEnvironmentPendingSuggestionCounts(environmentId: EnvironmentId): void {
  if (!countsByEnvironment.delete(environmentId)) return;
  notify();
}

export function useFidePendingSuggestionCount(
  environmentId: EnvironmentId,
  threadId: ThreadId,
): number {
  return useSyncExternalStore(
    subscribe,
    () => readPendingSuggestionCount(environmentId, threadId),
    () => 0,
  );
}

/**
 * Computes which summary entries represent newly arrived suggestions compared to the previous
 * snapshot, and returns the updated seen-ID map. On the initial snapshot (`seen === null`), no
 * entries are reported as new so reconnects and page reloads do not replay stale toasts.
 */
export function diffArrivedSuggestions(
  seen: ReadonlyMap<ThreadId, string> | null,
  threads: ReadonlyArray<FidePendingSuggestionThreadSummary>,
): {
  readonly nextSeen: ReadonlyMap<ThreadId, string>;
  readonly arrived: ReadonlyArray<FidePendingSuggestionThreadSummary>;
} {
  const nextSeen = new Map<ThreadId, string>();
  const arrived: FidePendingSuggestionThreadSummary[] = [];
  for (const entry of threads) {
    nextSeen.set(entry.threadId, entry.latestSuggestionId);
    if (seen !== null && seen.get(entry.threadId) !== entry.latestSuggestionId) {
      arrived.push(entry);
    }
  }
  return { nextSeen, arrived };
}

export function formatSuggestionToastPreview(text: string, maxLength = 100): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  if (collapsed.length <= maxLength) return collapsed;
  return `${collapsed.slice(0, maxLength - 1).trimEnd()}…`;
}
