import type { EnvironmentId } from "@t3tools/contracts";

export interface PluginViewCacheKey {
  readonly environmentId: EnvironmentId;
  readonly plugin: string;
  readonly viewId: string;
}

export interface CachedPluginViewHtml {
  readonly contentHash: string;
  readonly html: string;
}

interface CacheEntry extends CachedPluginViewHtml {
  readonly bytes: number;
}

const DEFAULT_MAX_ENTRIES = 16;
const DEFAULT_MAX_TOTAL_BYTES = 8 * 1024 * 1024;

const cacheKeyString = (key: PluginViewCacheKey) =>
  `${key.environmentId}\0${key.plugin}\0${key.viewId}`;

/**
 * Bounded in-memory LRU cache of bundled plugin view HTML, keyed by environment, plugin, and view.
 * Entries are validated on every open against the server's `contentHash` and authorization check.
 */
export function createPluginViewHtmlCache(options?: {
  readonly maxEntries?: number;
  readonly maxTotalBytes?: number;
}) {
  const maxEntries = options?.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const maxTotalBytes = options?.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES;
  const entries = new Map<string, CacheEntry>();
  let totalBytes = 0;

  const remove = (rawKey: string) => {
    const existing = entries.get(rawKey);
    if (!existing) return;
    entries.delete(rawKey);
    totalBytes -= existing.bytes;
  };

  return {
    get(key: PluginViewCacheKey): CachedPluginViewHtml | null {
      const rawKey = cacheKeyString(key);
      const entry = entries.get(rawKey);
      if (!entry) return null;
      entries.delete(rawKey);
      entries.set(rawKey, entry);
      return { contentHash: entry.contentHash, html: entry.html };
    },
    set(key: PluginViewCacheKey, contentHash: string, html: string) {
      const rawKey = cacheKeyString(key);
      remove(rawKey);
      const bytes = html.length * 2;
      if (bytes > maxTotalBytes) return;
      entries.set(rawKey, { contentHash, html, bytes });
      totalBytes += bytes;
      for (const oldestKey of entries.keys()) {
        if (entries.size <= maxEntries && totalBytes <= maxTotalBytes) break;
        remove(oldestKey);
      }
    },
    delete(key: PluginViewCacheKey) {
      remove(cacheKeyString(key));
    },
    invalidatePlugin(environmentId: EnvironmentId, plugin: string) {
      const prefix = `${environmentId}\0${plugin}\0`;
      for (const rawKey of entries.keys()) {
        if (rawKey.startsWith(prefix)) remove(rawKey);
      }
    },
    clear() {
      entries.clear();
      totalBytes = 0;
    },
    size() {
      return entries.size;
    },
  };
}

export const pluginViewHtmlCache = createPluginViewHtmlCache();
