// oxlint-disable effecttsgo/node-builtin-import -- File watching for open bundled plugin views needs native filename filtering.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import { readViewHtml } from "./PluginInspect.ts";

export const hashViewHtml = (html: string): string =>
  NodeCrypto.createHash("sha256").update(html, "utf8").digest("hex");

interface SharedWatcher {
  readonly listeners: Set<(contentHash: string) => void>;
  watcher: NodeFS.FSWatcher | null;
  timer: ReturnType<typeof setTimeout> | null;
  lastHash: string | null;
  disposed: boolean;
}

const DEFAULT_DEBOUNCE_MS = 120;

/**
 * Reference-counted watcher for open bundled plugin view entry files.
 * Watches only the entry file's parent directory (never the plugin root or `node_modules`),
 * debounces multi-step writes, and skips empty/invalid intermediate files.
 */
export function makePluginViewWatcher(options?: {
  readonly limitBytes?: number;
  readonly debounceMs?: number;
}) {
  const limitBytes = options?.limitBytes ?? 2 * 1024 * 1024;
  const debounceMs = options?.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  const active = new Map<string, SharedWatcher>();

  const stopEntry = (key: string, state: SharedWatcher) => {
    state.disposed = true;
    if (state.timer !== null) {
      clearTimeout(state.timer);
      state.timer = null;
    }
    try {
      state.watcher?.close();
    } catch {
      // Ignore close races during teardown.
    }
    state.watcher = null;
    if (active.get(key) === state) active.delete(key);
  };

  const watch = (root: string, entry: string, initialHash: string | null): Stream.Stream<string> =>
    Stream.callback<string>(
      (queue) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            const fullPath = NodePath.resolve(root, entry);
            const directory = NodePath.dirname(fullPath);
            const fileName = NodePath.basename(fullPath);
            const key = `${NodePath.resolve(root)}\0${entry}`;

            let state = active.get(key);
            if (!state) {
              const created: SharedWatcher = {
                listeners: new Set(),
                watcher: null,
                timer: null,
                lastHash: initialHash,
                disposed: false,
              };
              const checkNow = () => {
                if (created.disposed) return;
                void Effect.runPromise(
                  readViewHtml(root, entry, limitBytes).pipe(Effect.option),
                ).then((maybeHtml) => {
                  if (created.disposed || maybeHtml._tag !== "Some") return;
                  const html = maybeHtml.value;
                  if (!html.trim() || Buffer.byteLength(html) > limitBytes) return;
                  const nextHash = hashViewHtml(html);
                  if (nextHash === created.lastHash) return;
                  created.lastHash = nextHash;
                  for (const listener of created.listeners) listener(nextHash);
                });
              };
              const scheduleCheck = () => {
                if (created.disposed) return;
                if (created.timer !== null) clearTimeout(created.timer);
                // oxlint-disable-next-line effecttsgo/global-timers -- Native fs.watch callback debounces outside an Effect fiber.
                created.timer = setTimeout(() => {
                  created.timer = null;
                  checkNow();
                }, debounceMs);
              };
              try {
                const watcher = NodeFS.watch(directory, (_event, changed) => {
                  if (changed !== null && changed !== fileName) return;
                  scheduleCheck();
                });
                watcher.on("error", () => {
                  // Directory may be temporarily replaced during a build; keep listeners alive.
                });
                created.watcher = watcher;
              } catch {
                // Missing directory: no watcher started; caller can still manually reload.
              }
              active.set(key, created);
              state = created;
            } else if (state.lastHash === null && initialHash !== null) {
              state.lastHash = initialHash;
            }

            const listener = (hash: string) => {
              Queue.offerUnsafe(queue, hash);
            };
            state.listeners.add(listener);
            return { key, state, listener };
          }),
          ({ key, state, listener }) =>
            Effect.sync(() => {
              state.listeners.delete(listener);
              if (state.listeners.size === 0) stopEntry(key, state);
            }),
        ),
      { bufferSize: 4, strategy: "sliding" },
    );

  return {
    watch,
    activeWatcherCount: () => active.size,
  };
}

export class PluginViewWatcher extends Context.Service<
  PluginViewWatcher,
  ReturnType<typeof makePluginViewWatcher>
>()("t3/fide/plugins/PluginViewWatcher") {
  static readonly layer = Layer.sync(PluginViewWatcher, () => makePluginViewWatcher());
}
