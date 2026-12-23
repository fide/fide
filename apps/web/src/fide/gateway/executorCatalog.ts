import * as Schema from "effect/Schema";
import { sourceEntry, type SourceEntry } from "./app/appSchemas";
import type { GatewayResult } from "./gatewayClient";
import type { GatewayApp, GatewayCatalogEntry } from "./gatewaySchemas";

const registry = "https://api.executor.sh/api/registry/";
// The gateway installs official apps from this same feed.
const officialApps = "https://catalog.executor.sh/apps/";
const packageName = /^@[a-z0-9][a-z0-9.-]{0,119}\/[a-z0-9][a-z0-9-]{0,62}$/u;
const revision = /^[a-f0-9]{40}$/u;
const listing = Schema.Struct({
  name: Schema.String.check(Schema.isPattern(packageName)),
  commit: Schema.String.check(Schema.isPattern(revision)),
  description: Schema.String,
  title: Schema.optionalKey(Schema.String),
  publishedAt: Schema.optionalKey(Schema.String),
});
export type Listing = typeof listing.Type;
const snapshot = Schema.Struct({ publication: listing, files: Schema.NonEmptyArray(sourceEntry) });
const officialSnapshot = Schema.Struct({
  package: Schema.String,
  files: Schema.NonEmptyArray(sourceEntry),
});
function url(path: string, entry?: Pick<Listing, "name" | "commit">) {
  const target = new URL(path, registry);
  if (entry)
    target.search = new URLSearchParams({ name: entry.name, commit: entry.commit }).toString();
  return target;
}
export function originalListing(origin: NonNullable<GatewayApp["copiedFrom"]>) {
  const { name, commit, reference } = origin;
  if (
    !commit ||
    !packageName.test(name) ||
    !revision.test(commit) ||
    reference !== url("source", { name, commit }).href
  )
    return null;
  return "https://executor.sh/explore/" + name.slice(1);
}
async function read<T>(
  target: URL,
  signal: AbortSignal,
  decode: (value: unknown) => T,
): Promise<GatewayResult<T>> {
  try {
    const response = await fetch(target, {
      credentials: "omit",
      referrerPolicy: "no-referrer",
      redirect: "error",
      signal,
    });
    if (!response.ok)
      return {
        ok: false,
        error: {
          kind: "unavailable",
          status: response.status,
          message: `Executor could not provide this resource (HTTP ${response.status}).`,
        },
      };
    const value: unknown = await response.json();
    try {
      return { ok: true, data: decode(value) };
    } catch (cause) {
      return {
        ok: false,
        error: {
          kind: "drift",
          path: target.pathname,
          message: "Executor returned an unexpected response.",
          cause,
        },
      };
    }
  } catch (cause) {
    return {
      ok: false,
      error: {
        kind: "unavailable",
        message: "Could not read this from Executor.",
        cause,
      },
    };
  }
}
export const communityListings = (signal: AbortSignal) =>
  read(url("apps"), signal, Schema.decodeUnknownSync(Schema.Array(listing)));
export const communityIcon = (entry: Listing, signal: AbortSignal) =>
  read(url("icon", entry), signal, Schema.decodeUnknownSync(Schema.Struct({ src: Schema.String })));
export async function communitySource(
  entry: Listing,
  signal: AbortSignal,
): Promise<GatewayResult<typeof snapshot.Type>> {
  const result = await read(url("source", entry), signal, Schema.decodeUnknownSync(snapshot));
  if (
    result.ok &&
    (result.data.publication.name !== entry.name || result.data.publication.commit !== entry.commit)
  ) {
    return {
      ok: false,
      error: {
        kind: "drift",
        path: "source",
        message: "The published revision changed. Reopen the catalog to review it.",
      },
    };
  }
  return result;
}

/** The gateway generates its own entry, whose id is a URL, so the public feed has no source for it. */
export const hasPublicSource = (entry: GatewayCatalogEntry) => !URL.canParse(entry.id);
export async function officialSource(
  entry: GatewayCatalogEntry,
  signal: AbortSignal,
): Promise<GatewayResult<typeof officialSnapshot.Type>> {
  const target = new URL(encodeURIComponent(entry.id) + ".json", officialApps);
  const result = await read(target, signal, Schema.decodeUnknownSync(officialSnapshot));
  if (result.ok && result.data.package !== entry.package)
    return {
      ok: false,
      error: {
        kind: "drift",
        path: target.pathname,
        message: "The published source does not match this catalog entry.",
      },
    };
  return result;
}

const text = (file: SourceEntry) =>
  "content" in file && !file.encoding ? file.content : undefined;
/** What an app's source says about it before it is installed. */
export function describeSource(files: readonly SourceEntry[]) {
  const readme = files.find((file) => /^readme\.(md|markdown)$/i.test(file.path));
  return {
    readme: (readme && text(readme)?.trim()) || undefined,
    skills: files.flatMap((file) => {
      const name = /^skills\/([^/]+)\/SKILL\.md$/.exec(file.path)?.[1];
      const content = text(file);
      return name && content !== undefined ? [{ name, content }] : [];
    }),
  };
}
