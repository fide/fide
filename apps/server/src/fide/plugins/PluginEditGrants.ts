import type { ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

export interface GrantedPluginRoot {
  readonly plugin: string;
  readonly root: string;
}

/**
 * Thread-scoped write access grants for editing an installed plugin from a chat thread.
 * Grants are in-memory only and never widen access for other threads in the same project.
 */
export class PluginEditGrants extends Context.Service<
  PluginEditGrants,
  {
    readonly grant: (
      threadId: ThreadId,
      plugin: string,
      root: string,
    ) => Effect.Effect<void>;
    readonly rootsForThread: (
      threadId: ThreadId,
    ) => Effect.Effect<ReadonlyArray<GrantedPluginRoot>>;
    readonly revokePlugin: (plugin: string) => Effect.Effect<void>;
    readonly revokeThread: (threadId: ThreadId) => Effect.Effect<void>;
  }
>()("t3/fide/plugins/PluginEditGrants") {
  static readonly make = Effect.sync(() => {
    const byThread = new Map<ThreadId, Map<string, string>>();
    return PluginEditGrants.of({
      grant: Effect.fn("PluginEditGrants.grant")((threadId, plugin, root) =>
        Effect.sync(() => {
          let plugins = byThread.get(threadId);
          if (!plugins) {
            plugins = new Map();
            byThread.set(threadId, plugins);
          }
          plugins.set(plugin, root);
        }),
      ),
      rootsForThread: Effect.fn("PluginEditGrants.rootsForThread")((threadId) =>
        Effect.sync(() => {
          const plugins = byThread.get(threadId);
          if (!plugins || plugins.size === 0) return [];
          return Array.from(plugins, ([plugin, root]) => ({ plugin, root }));
        }),
      ),
      revokePlugin: Effect.fn("PluginEditGrants.revokePlugin")((plugin) =>
        Effect.sync(() => {
          for (const [threadId, plugins] of byThread) {
            plugins.delete(plugin);
            if (plugins.size === 0) byThread.delete(threadId);
          }
        }),
      ),
      revokeThread: Effect.fn("PluginEditGrants.revokeThread")((threadId) =>
        Effect.sync(() => {
          byThread.delete(threadId);
        }),
      ),
    });
  });

  static readonly layer = Layer.effect(PluginEditGrants, PluginEditGrants.make);
}
