import type { EnvironmentId, ServerProvider } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import {
  isProviderWorkspaceSnapshotScanning,
  type ProviderWorkspaceSnapshotRefreshTarget,
} from "@t3tools/client-runtime/providerSkills";
import { Atom } from "effect/reactivity";

import { serverEnvironment } from "~/state/server";
import { providerWorkspaceSnapshotRefresh } from "~/components/chat/useProviderWorkspaceSnapshotRefresh";

/** A connected environment the Skills tab reads. */
export interface SkillEnvironment {
  readonly environmentId: EnvironmentId;
  /** The project's checkout there, at project scope. */
  readonly cwd: string | null;
}

const EMPTY: ReadonlyArray<never> = [];

/** Drivers that implement `snapshotForCwd` on the server; others never populate workspace snapshots. */
const WORKSPACE_SNAPSHOT_DRIVERS = new Set<string>([
  "antigravity",
  "claudeAgent",
  "codex",
  "cursor",
  "fx",
  "opencode",
  "pi",
]);

/**
 * Each environment's provider list, read together. The lists already stream
 * to the client with each environment's config, so this adds no requests.
 * Keyed by the ids alone: they decide which atoms are read.
 */
const providersByEnvironment = Atom.family((key: string) =>
  Atom.make((get) =>
    (key === "" ? [] : (key.split(",") as EnvironmentId[])).map((environmentId) => ({
      environmentId,
      providers: get(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY,
    })),
  ).pipe(Atom.withLabel(`web:skill-environment-providers:${key}`)),
);

export function useEnvironmentProviders(environments: ReadonlyArray<SkillEnvironment>) {
  return useAtomValue(
    providersByEnvironment(environments.map((environment) => environment.environmentId).join(",")),
  );
}

const checkoutScans = Atom.family((key: string) =>
  Atom.make((get) =>
    (JSON.parse(key) as ProviderWorkspaceSnapshotRefreshTarget[])
      .map((scan) =>
        isProviderWorkspaceSnapshotScanning(get(providerWorkspaceSnapshotRefresh(scan))),
      )
      .some(Boolean),
  ).pipe(Atom.withLabel(`web:skill-checkout-scans:${key}`)),
);

/**
 * Keeps every enabled agent's scan of the checkouts in scope loaded, as the
 * composer does: servers send a checkout's skills only when asked, and drop
 * them when the agent's own list changes. True while a first scan runs.
 */
export function useCheckoutScans(
  environments: ReadonlyArray<SkillEnvironment>,
  environmentProviders: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly providers: ReadonlyArray<ServerProvider>;
  }>,
) {
  const scans: ProviderWorkspaceSnapshotRefreshTarget[] = environments.flatMap(
    ({ environmentId, cwd }) =>
      cwd === null
        ? []
        : (
            environmentProviders.find((entry) => entry.environmentId === environmentId)
              ?.providers ?? EMPTY
          )
            .filter(
              (provider) =>
                provider.enabled &&
                provider.status === "ready" &&
                WORKSPACE_SNAPSHOT_DRIVERS.has(provider.driver),
            )
            .map((provider) => ({ environmentId, instanceId: provider.instanceId, cwd })),
  );
  return useAtomValue(checkoutScans(JSON.stringify(scans)));
}
