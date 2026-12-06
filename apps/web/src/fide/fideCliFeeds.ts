import { useAtomValue } from "@effect/atom-react";
import type { ExecutionEnvironmentDescriptor, ServerConfig } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentServerConfigsAtom } from "~/state/server";

import {
  type FideCliFeeds,
  type FideCliFeedState,
  fideCliFeedAtom,
  fideCliFeedFileName,
  fideCliFeedState,
  resolveTargetServerVersion,
} from "./fideCliUpdates";

/** The feeds of every connected Fide server's platform; stock T3 servers add none. */
const fideCliFeedsAtom = Atom.make((get): FideCliFeeds => {
  const feeds = new Map<string, FideCliFeedState>();
  for (const config of get(environmentServerConfigsAtom).values()) {
    if (config.environment.capabilities.fideServer !== true) continue;
    const name = fideCliFeedFileName(config.environment.platform);
    if (name !== null && !feeds.has(name)) {
      feeds.set(name, fideCliFeedState(get(fideCliFeedAtom(name))));
    }
  }
  return feeds;
}).pipe(Atom.withLabel("fide-cli-feeds"));

/** Subscribes to the feeds, so every update surface that reads them re-renders when one answers. */
export function useFideCliFeeds(): FideCliFeeds {
  return useAtomValue(fideCliFeedsAtom);
}

/** Checks every Fide feed again now, for a manual update check. */
export function refreshFideCliFeeds(): void {
  for (const name of appAtomRegistry.get(fideCliFeedsAtom).keys()) {
    appAtomRegistry.refresh(fideCliFeedAtom(name));
  }
}

const NO_FEED = Atom.make(Effect.never).pipe(Atom.withLabel("fide-cli-feed:none"));

/**
 * The target for a server known only by its descriptor, such as one too old to connect, which
 * `useFideCliFeeds` does not cover because it has no server config.
 */
export function useFideServerTarget(
  environment: ExecutionEnvironmentDescriptor | undefined,
  upstreamTargetVersion: string,
): FideCliFeedState {
  const feedName =
    environment?.capabilities.fideServer === true
      ? fideCliFeedFileName(environment.platform)
      : null;
  const feed = fideCliFeedState(
    useAtomValue(feedName === null ? NO_FEED : fideCliFeedAtom(feedName)),
  );
  if (environment === undefined) return { status: "available", version: upstreamTargetVersion };
  return resolveTargetServerVersion(
    { environment },
    upstreamTargetVersion,
    feedName === null ? new Map() : new Map([[feedName, feed]]),
  );
}

/**
 * What a saved server's row needs to offer an update: the target for a server too old to connect
 * (known only by its descriptor), and why the update check failed, if it did.
 */
export function useFideSavedServerUpdateState(
  serverConfig: Pick<ServerConfig, "environment"> | null | undefined,
  descriptor: ExecutionEnvironmentDescriptor | undefined,
  upstreamTargetVersion: string,
): { readonly outdatedTarget: FideCliFeedState; readonly updateCheckFailure: string | null } {
  const feeds = useFideCliFeeds();
  const outdatedTarget = useFideServerTarget(descriptor, upstreamTargetVersion);
  const checkedTarget = serverConfig
    ? resolveTargetServerVersion(serverConfig, upstreamTargetVersion, feeds)
    : outdatedTarget;
  return {
    outdatedTarget,
    updateCheckFailure: checkedTarget.status === "failed" ? checkedTarget.reason : null,
  };
}
