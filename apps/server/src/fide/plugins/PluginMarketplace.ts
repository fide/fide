import type {
  FidePluginMarketplace,
  FidePluginMarketplaceEntry,
  FidePluginSource,
} from "@t3tools/contracts";
import * as Result from "effect/Result";

import { PLUGIN_GITHUB_HOST, parseGitHubPluginUrl } from "./GitHubPluginUrl.ts";

/** Marketplace catalog paths checked when a repo or folder has no root plugin manifest. */
export const MARKETPLACE_MANIFEST_PATHS = [
  "marketplace.json",
  ".claude-plugin/marketplace.json",
  ".cursor-plugin/marketplace.json",
] as const;

export const MAX_MARKETPLACE_BYTES = 1024 * 1024;
const MAX_MARKETPLACE_PLUGINS = 1000;
const MAX_NAME_LENGTH = 120;
const MAX_DESCRIPTION_LENGTH = 1000;
const MAX_META_LENGTH = 64;
const MAX_TAGS = 20;
const COMMIT_SHA_RE = /^[0-9a-f]{40}$/i;

export type MarketplaceContext =
  | {
      readonly kind: "github";
      readonly source: FidePluginSource;
      readonly manifestPath: string;
    }
  | {
      readonly kind: "local";
      readonly root: string;
      readonly manifestPath: string;
      readonly joinPath: (...segments: ReadonlyArray<string>) => string;
    };

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const trimmedString = (value: unknown, maxLength: number): string | undefined => {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;
  return trimmed.length > maxLength ? trimmed.slice(0, maxLength) : trimmed;
};

const readTags = (raw: Record<string, unknown>): readonly string[] | undefined => {
  const candidate = Array.isArray(raw.tags)
    ? raw.tags
    : Array.isArray(raw.keywords)
      ? raw.keywords
      : undefined;
  if (candidate === undefined) return undefined;
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const item of candidate) {
    const tag = trimmedString(item, MAX_META_LENGTH);
    if (tag === undefined) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(tag);
    if (tags.length >= MAX_TAGS) break;
  }
  return tags.length > 0 ? tags : undefined;
};

/**
 * Normalizes a relative POSIX path inside a repository or folder.
 * Returns null for absolute paths, backslashes/NULs, or any `..` escaping above root.
 */
const normalizeRelativePath = (raw: string): readonly string[] | null => {
  const trimmed = raw.trim();
  if (
    trimmed.length === 0 ||
    trimmed.startsWith("/") ||
    trimmed.includes("\0") ||
    /^[A-Za-z]:/.test(trimmed)
  ) {
    return null;
  }
  const normalized = trimmed.replaceAll("\\", "/");
  const segments: string[] = [];
  for (const segment of normalized.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (segments.length === 0) return null;
      segments.pop();
      continue;
    }
    if (segment.toLowerCase() === ".git") return null;
    segments.push(segment);
  }
  return segments;
};

const encodeGitHubPath = (segments: readonly string[]): string =>
  segments.map((segment) => encodeURIComponent(segment)).join("/");

const encodeGitHubRef = (ref: string): string | null => {
  const segments = normalizeRelativePath(ref);
  if (segments === null || segments.length === 0) return null;
  return encodeGitHubPath(segments);
};

const buildGitHubTreeUrl = (
  repository: string,
  ref: string | undefined,
  pathSegments: readonly string[],
): string | null => {
  if (pathSegments.length === 0 && ref === undefined) {
    return `https://${PLUGIN_GITHUB_HOST}/${repository}`;
  }
  if (ref === undefined) return null;
  const encodedRef = encodeGitHubRef(ref);
  if (encodedRef === null) return null;
  const suffix = pathSegments.length > 0 ? `/${encodeGitHubPath(pathSegments)}` : "";
  return `https://${PLUGIN_GITHUB_HOST}/${repository}/tree/${encodedRef}${suffix}`;
};

const resolveRelativeEntrySource = (
  rawPath: string,
  pluginRoot: readonly string[] | null,
  context: MarketplaceContext,
): string | null => {
  const rel = normalizeRelativePath(rawPath);
  if (rel === null || rel.length === 0) return null;
  const withPluginRoot =
    pluginRoot !== null &&
    pluginRoot.length > 0 &&
    !(
      rel.length >= pluginRoot.length &&
      pluginRoot.every((segment, index) => rel[index] === segment)
    )
      ? [...pluginRoot, ...rel]
      : rel;

  if (context.kind === "github") {
    const baseSegments =
      context.source.path === "" ? [] : (normalizeRelativePath(context.source.path) ?? []);
    const fullSegments = [...baseSegments, ...withPluginRoot];
    // Prevent a marketplace entry from pointing back to the marketplace root itself.
    if (fullSegments.length === baseSegments.length) return null;
    return buildGitHubTreeUrl(context.source.repository, context.source.ref, fullSegments);
  }

  if (withPluginRoot.length === 0) return null;
  return context.joinPath(context.root, ...withPluginRoot);
};

const resolveGitHubObjectSource = (raw: Record<string, unknown>): string | null => {
  const kind = typeof raw.source === "string" ? raw.source.trim().toLowerCase() : undefined;
  let repository: string | undefined;
  let existingTree: readonly string[] = [];

  if (kind === "github") {
    const repo = trimmedString(raw.repo, 256);
    if (repo === undefined) return null;
    const parsed = parseGitHubPluginUrl(`https://${PLUGIN_GITHUB_HOST}/${repo}`);
    if (Result.isFailure(parsed) || parsed.success.tree.length > 0) return null;
    repository = parsed.success.repository;
  } else if (kind === "url" || kind === "git-subdir") {
    const url = trimmedString(raw.url, 2048);
    if (url === undefined) return null;
    const parsed = parseGitHubPluginUrl(url);
    if (Result.isFailure(parsed)) return null;
    repository = parsed.success.repository;
    existingTree = parsed.success.tree;
  } else {
    return null;
  }

  const sha = trimmedString(raw.sha, 64);
  if (sha !== undefined && !COMMIT_SHA_RE.test(sha)) return null;
  const ref = sha ?? trimmedString(raw.ref, 256);
  const rawSubpath = typeof raw.path === "string" ? raw.path : undefined;

  if (existingTree.length > 0) {
    if (ref !== undefined || rawSubpath !== undefined) return null;
    const url = trimmedString(raw.url, 2048);
    return url ?? null;
  }

  const pathSegments = rawSubpath === undefined ? [] : normalizeRelativePath(rawSubpath);
  if (pathSegments === null) return null;
  return buildGitHubTreeUrl(repository, ref, pathSegments);
};

const resolveEntrySource = (
  rawSource: unknown,
  pluginRoot: readonly string[] | null,
  context: MarketplaceContext,
): string | null => {
  if (typeof rawSource === "string") {
    const trimmed = rawSource.trim();
    if (trimmed.length === 0) return null;
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
      const parsed = parseGitHubPluginUrl(trimmed);
      return Result.isSuccess(parsed) ? trimmed : null;
    }
    return resolveRelativeEntrySource(trimmed, pluginRoot, context);
  }
  if (!isObject(rawSource)) return null;
  if (rawSource.type === "local" && typeof rawSource.path === "string") {
    return resolveRelativeEntrySource(rawSource.path, pluginRoot, context);
  }
  return resolveGitHubObjectSource(rawSource);
};

/**
 * Parses a `marketplace.json` document into installable entries pointing at GitHub URLs or local
 * folders inside the same checkout. Unsupported source types (such as `npm`, `archive`, `command`,
 * or non-GitHub hosts) are skipped and counted in `skippedCount`.
 */
export const parseMarketplaceJson = (
  rawText: string,
  context: MarketplaceContext,
): Result.Result<FidePluginMarketplace, string> => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (error) {
    const message = error instanceof Error ? error.message : "invalid JSON";
    return Result.fail(`${context.manifestPath}: is not valid JSON (${message}).`);
  }
  if (!isObject(parsed) || !Array.isArray(parsed.plugins)) {
    return Result.fail(`${context.manifestPath}: must be a JSON object with a "plugins" array.`);
  }
  if (parsed.plugins.length > MAX_MARKETPLACE_PLUGINS) {
    return Result.fail(
      `${context.manifestPath}: lists ${parsed.plugins.length} plugins, which exceeds Fide's limit of ${MAX_MARKETPLACE_PLUGINS}.`,
    );
  }

  const metadata = isObject(parsed.metadata) ? parsed.metadata : undefined;
  const pluginRoot =
    typeof metadata?.pluginRoot === "string" ? normalizeRelativePath(metadata.pluginRoot) : null;

  const fallbackName =
    context.kind === "github"
      ? context.source.repository
      : (context.root
          .replace(/[/\\]+$/, "")
          .split(/[/\\]/)
          .at(-1) ?? "marketplace");
  const name = trimmedString(parsed.name, MAX_NAME_LENGTH) ?? fallbackName;
  const description =
    trimmedString(parsed.description, MAX_DESCRIPTION_LENGTH) ??
    trimmedString(metadata?.description, MAX_DESCRIPTION_LENGTH);

  const plugins: FidePluginMarketplaceEntry[] = [];
  const seen = new Set<string>();
  let skippedCount = 0;

  for (const candidate of parsed.plugins) {
    if (!isObject(candidate)) {
      skippedCount++;
      continue;
    }
    const entryName = trimmedString(candidate.name, MAX_NAME_LENGTH);
    if (entryName === undefined) {
      skippedCount++;
      continue;
    }
    const resolvedSource = resolveEntrySource(candidate.source, pluginRoot, context);
    if (resolvedSource === null) {
      skippedCount++;
      continue;
    }
    const dedupeKey = `${entryName.toLowerCase()}\0${resolvedSource}`;
    if (seen.has(dedupeKey)) {
      skippedCount++;
      continue;
    }
    seen.add(dedupeKey);

    const entryDescription = trimmedString(candidate.description, MAX_DESCRIPTION_LENGTH);
    const version = trimmedString(candidate.version, MAX_META_LENGTH);
    const category = trimmedString(candidate.category, MAX_META_LENGTH);
    const tags = readTags(candidate);

    plugins.push({
      name: entryName,
      source: resolvedSource,
      ...(entryDescription === undefined ? {} : { description: entryDescription }),
      ...(version === undefined ? {} : { version }),
      ...(category === undefined ? {} : { category }),
      ...(tags === undefined ? {} : { tags }),
    });
  }

  if (plugins.length === 0) {
    return Result.fail(
      skippedCount > 0
        ? `${context.manifestPath} lists ${skippedCount} plugin${skippedCount === 1 ? "" : "s"}, but none use a supported relative folder or GitHub source.`
        : `${context.manifestPath} lists no plugins.`,
    );
  }

  return Result.succeed({
    kind: "marketplace",
    name,
    ...(description === undefined ? {} : { description }),
    manifestPath: context.manifestPath,
    ...(context.kind === "github" ? { source: context.source } : {}),
    plugins,
    skippedCount,
  });
};
