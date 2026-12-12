import type {
  ExecutionEnvironmentPlatform,
  ServerConfig,
  ServerSelfUpdateCapability,
} from "@t3tools/contracts";
import { CLI_RELEASE_DEFAULT_BASE_URL, updateFeedFileName } from "@t3tools/shared/cliRelease";
import { parseSemver } from "@t3tools/shared/semver";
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
  | { readonly status: "available"; readonly version: string }
  | { readonly status: "failed"; readonly reason: string };

/** Each polled feed's state, by feed file name. `useFideCliFeeds` reads it. */
export type FideCliFeeds = ReadonlyMap<string, FideCliFeedState>;

const FEED_POLL_INTERVAL = "15 minutes";

const PLATFORM_LABEL: Record<ExecutionEnvironmentPlatform["os"], string> = {
  darwin: "macOS",
  linux: "Linux",
  windows: "Windows",
  unknown: "this platform",
};

/**
 * The feed a server on this platform updates from, or null when Fide builds nothing for it.
 * Intel Macs share `latest-mac.yml` with Apple silicon, which has the only macOS build; their
 * server's updater refuses the release when it finds no archive for its platform.
 */
export function fideCliFeedFileName(platform: ExecutionEnvironmentPlatform): string | null {
  if (platform.arch === "other") return null;
  const nodePlatform =
    platform.os === "windows" ? "win32" : platform.os === "unknown" ? null : platform.os;
  return nodePlatform === null ? null : updateFeedFileName("latest", nodePlatform, platform.arch);
}

/** Reads the one `version:` line `release:cli` writes. */
export function parseFideCliFeed(text: string): string | null {
  const version = /^version: (\S+)$/m.exec(text)?.[1];
  return version !== undefined && parseSemver(version) !== null ? version : null;
}

function fideCliFeedUrl(feedName: string): string {
  return `${CLI_RELEASE_DEFAULT_BASE_URL}/${feedName}`;
}

export async function fetchFideCliFeed(
  feedName: string,
  fetchFeed: typeof fetch = fetch,
): Promise<FideCliFeedState> {
  const url = fideCliFeedUrl(feedName);
  let response: Response;
  try {
    response = await fetchFeed(url, { cache: "no-store" });
  } catch {
    // Browsers report a CORS refusal and an unreachable host the same way.
    return { status: "failed", reason: `Couldn't reach ${url} to check for updates.` };
  }
  if (response.status === 404) {
    return { status: "failed", reason: `No Fide release is published at ${url} yet.` };
  }
  if (!response.ok) {
    return {
      status: "failed",
      reason: `Couldn't check for updates: ${url} answered ${response.status}.`,
    };
  }
  const version = parseFideCliFeed(await response.text());
  return version === null
    ? { status: "failed", reason: `Couldn't check for updates: ${url} names no version.` }
    : { status: "available", version };
}

/** Polls one feed while something reads it. Refresh it for a manual update check. */
export const fideCliFeedAtom = Atom.family((feedName: string) =>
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
  const feedName = fideCliFeedFileName(environment.platform);
  if (feedName === null) {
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

/** Remote Fide Desktop apps switch tracks through their own updater, never upstream's npm version. */
export function isFideDesktopServer(
  serverConfig: Pick<ServerConfig, "environment"> | null,
  selfUpdate: ServerSelfUpdateCapability | null,
): boolean {
  return (
    serverConfig?.environment.capabilities.fideServer === true && selfUpdate === "desktop-managed"
  );
}

/** Fide CLI servers update from Fide's own feed rather than upstream's `t3` npm tracks. */
export function fideChannelSwitchSkipReason(
  serverConfig: Pick<ServerConfig, "environment"> | null,
  selfUpdate: ServerSelfUpdateCapability | null,
): string | null {
  if (serverConfig?.environment.capabilities.fideServer !== true) return null;
  if (selfUpdate === "desktop-managed") return null;
  return "Fide servers follow their own release feed";
}
