import type { ThreadId } from "@t3tools/contracts";

/**
 * Names of the plugins Claude Code itself loaded in each thread's latest Claude session, as its
 * start-up message reports them. Claude reports no source or commit, only a name, so Fide can
 * only say that a same-named plugin is loaded twice, never that the two are the same plugin.
 */
const byThread = new Map<ThreadId, ReadonlySet<string>>();

export const recordClaudeLoadedPlugins = (threadId: ThreadId, names: ReadonlyArray<string>) => {
  byThread.delete(threadId);
  if (byThread.size >= 500) {
    const oldest = byThread.keys().next().value;
    if (oldest !== undefined) byThread.delete(oldest);
  }
  byThread.set(threadId, new Set(names));
};

export const claudeLoadedPlugins = (threadId: ThreadId): ReadonlySet<string> =>
  byThread.get(threadId) ?? new Set();
