import type {
  ExecutionEnvironmentPlatform,
  ServerConfig,
  DesktopUpdateChannel,
} from "@t3tools/contracts";
import {
  CLI_RELEASE_API_URL,
  cliReleaseChannelOf,
  newestCliReleaseVersion,
} from "@t3tools/shared/cliRelease";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { Atom } from "effect/reactivity";

/**
 * A release feed's answer, or the version a server should run. Until a feed answers it is
 * `checking`, never current, so a Fide server is never compared against upstream's version.
 */
export type FideCliFeedState =
  | { readonly status: "checking" }
  | { readonly status: "available"; readonly version: string; readonly databaseMigration?: number }
  | { readonly status: "failed"; readonly reason: string };

/** Each polled feed's state, by release channel. `useFideCliFeeds` reads it. */
export type FideCliFeeds = ReadonlyMap<DesktopUpdateChannel, FideCliFeedState>;

const FEED_POLL_INTERVAL = "15 minutes";

const PLATFORM_LABEL: Record<ExecutionEnvironmentPlatform["os"], string> = {
  darwin: "macOS",
  linux: "Linux",
  windows: "Windows",
  unknown: "this platform",
};

export function fideCliChannel(
  environment: ServerConfig["environment"],
): DesktopUpdateChannel | null {
  const { os, arch } = environment.platform;
  if (arch === "other" || !(os === "linux" || (os === "darwin" && arch === "arm64"))) return null;
  const channel = cliReleaseChannelOf(environment.serverVersion);
  return channel === "nightly" ? channel : channel === "stable" ? "latest" : null;
}

const Release = Schema.Struct({
  tag_name: Schema.String,
  draft: Schema.optionalKey(Schema.Boolean),
  body: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
const decodeReleases = Schema.decodeUnknownSync(Schema.Array(Release));

export async function fetchFideCliFeed(
  channel: DesktopUpdateChannel,
  fetchFeed: typeof fetch = fetch,
): Promise<FideCliFeedState> {
  const stable = channel === "latest";
  const track = stable ? "stable" : "nightly";
  const missing = {
    status: "failed",
    reason: `No Fide ${track} release is published yet.`,
  } as const;
  const pageSize = 5;
  for (let page = 1; ; page++) {
    const url = stable
      ? `${CLI_RELEASE_API_URL}/latest`
      : `${CLI_RELEASE_API_URL}?per_page=${pageSize}&page=${page}`;
    let response: Response;
    try {
      response = await fetchFeed(url, { cache: "no-store" });
    } catch {
      return { status: "failed", reason: `Couldn't reach ${url} to check for updates.` };
    }
    if (stable && response.status === 404) return missing;
    if (!response.ok)
      return {
        status: "failed",
        reason: `Couldn't check for updates: ${url} answered ${response.status}.`,
      };
    try {
      const body: unknown = await response.json();
      const releases = decodeReleases(stable ? [body] : body);
      const version = newestCliReleaseVersion(releases, track);
      if (version !== undefined) {
        const notes = releases.find((r) => r.tag_name === "v" + version && !r.draft)?.body;
        const migration = /^<!-- fide-database-migration: (\d+) -->/.exec(notes ?? "")?.[1];
        return {
          status: "available",
          version,
          ...(migration === undefined ? {} : { databaseMigration: Number(migration) }),
        };
      }
      if (stable || releases.length < pageSize) return missing;
    } catch {
      return { status: "failed", reason: `Invalid Fide release data from ${url}.` };
    }
  }
}

/** Polls one feed while something reads it. Refresh it for a manual update check. */
export const fideCliFeedAtom = Atom.family((feedName: DesktopUpdateChannel) =>
  Atom.make(
    Stream.fromEffectSchedule(
      Effect.promise(() => fetchFideCliFeed(feedName)),
      Schedule.spaced(FEED_POLL_INTERVAL),
    ),
  ).pipe(Atom.withLabel(`fide-cli-feed:${feedName}`)),
);

/** A feed never fails its atom; anything but a value means it has not answered yet. */
export function fideCliFeedState(
  result: AsyncResult.AsyncResult<FideCliFeedState, unknown>,
): FideCliFeedState {
  return AsyncResult.isSuccess(result) ? result.value : { status: "checking" };
}

/** The version this server should run: upstream's target for stock T3 servers, its feed's for Fide's. */
export function resolveTargetServerVersion(
  serverConfig: Pick<ServerConfig, "environment">,
  upstreamTargetVersion: string,
  fideFeeds: FideCliFeeds,
): FideCliFeedState {
  const environment = serverConfig.environment;
  if (environment.capabilities.fideServer !== true) {
    return { status: "available", version: upstreamTargetVersion };
  }
  const feedName = fideCliChannel(environment);
  if (feedName === null) {
    if (cliReleaseChannelOf(environment.serverVersion) === "preview")
      return { status: "failed", reason: "Preview builds have no update feed." };
    const { os, arch } = environment.platform;
    const platform = arch === "other" ? PLATFORM_LABEL[os] : `${PLATFORM_LABEL[os]} ${arch}`;
    return { status: "failed", reason: `Fide publishes no server build for ${platform}.` };
  }
  return fideFeeds.get(feedName) ?? { status: "checking" };
}

/**
 * The target `collectServerUpdateTargets` gives one server. Without feeds, `targetVersion` is
 * already the exact version to reach, as when a failed run is retried.
 */
export function fideServerUpdateTarget(
  serverConfig: Pick<ServerConfig, "environment"> | null,
  targetVersion: string,
  fideFeeds: FideCliFeeds | undefined,
): FideCliFeedState {
  return serverConfig === null || fideFeeds === undefined
    ? { status: "available", version: targetVersion }
    : resolveTargetServerVersion(serverConfig, targetVersion, fideFeeds);
}
