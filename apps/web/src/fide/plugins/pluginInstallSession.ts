import type {
  EnvironmentId,
  FidePluginInputValues,
  FidePluginMarketplace,
  FidePluginsInstallInput,
  FidePluginsPrepareResult,
  ProjectId,
} from "@t3tools/contracts";

import { describeFailure } from "./pluginScope";

// One install across one or several environments. `prepare` fetches a plugin into a staged
// checkout on each environment, and every checkout ends up installed or discarded: Install
// consumes the ones picked, and everything else (not picked, failed to install, cancelled, back,
// unmounted) is discarded here, so the dialog holds no cleanup logic of its own.

export type PrepareOutcome =
  | { readonly kind: "prepared"; readonly prepared: FidePluginsPrepareResult }
  | { readonly kind: "marketplace"; readonly marketplace: FidePluginMarketplace }
  | { readonly kind: "failed"; readonly message: string }
  /** The environment's server predates `fide.plugins.prepare`. */
  | { readonly kind: "unsupported" };

export type InstallOutcome =
  | { readonly kind: "installed" }
  | { readonly kind: "failed"; readonly message: string };

/**
 * `prepare` and `install` report a failure as an outcome (a thrown error becomes one). `discard`
 * never rejects: a checkout it cannot remove expires on the server.
 */
export interface InstallPorts<TSource = string> {
  readonly prepare: (
    environmentId: EnvironmentId,
    source: TSource,
    signal: AbortSignal,
  ) => Promise<PrepareOutcome>;
  readonly install: (
    environmentId: EnvironmentId,
    input: FidePluginsInstallInput,
  ) => Promise<InstallOutcome>;
  readonly discard: (environmentId: EnvironmentId, staged: string) => Promise<void> | void;
}

export interface PrepareResult {
  readonly environmentId: EnvironmentId;
  readonly outcome: PrepareOutcome;
}

export interface InstallReport {
  readonly installed: readonly EnvironmentId[];
  readonly failed: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly message: string;
  }>;
  /** Fetched but not picked, so their checkouts were discarded. */
  readonly discarded: readonly EnvironmentId[];
}

export function createInstallSession<TSource = string>(ports: InstallPorts<TSource>) {
  // Checkouts this session owns, by environment, until they are installed or discarded.
  const staged = new Map<EnvironmentId, string>();
  const results = new Map<EnvironmentId, PrepareOutcome>();
  const installing = new Set<EnvironmentId>();
  let controller: AbortController | null = null;
  // Set when the session is closed while an install is running, which must not lose its checkout.
  let discardWhenIdle = false;

  const discardOne = async (environmentId: EnvironmentId) => {
    const id = staged.get(environmentId);
    if (id === undefined || installing.has(environmentId)) return;
    staged.delete(environmentId);
    results.delete(environmentId);
    await ports.discard(environmentId, id);
  };

  const discardAll = async () => {
    results.clear();
    await Promise.all([...staged.keys()].map(discardOne));
  };

  const prepareOne = async (
    environmentId: EnvironmentId,
    source: TSource,
    run: AbortController,
  ): Promise<PrepareOutcome> => {
    let outcome: PrepareOutcome;
    try {
      outcome = await ports.prepare(environmentId, source, run.signal);
    } catch (error) {
      outcome = { kind: "failed", message: describeFailure(error) };
    }
    if (outcome.kind === "prepared" && "staged" in outcome.prepared.install) {
      // The server can finish a fetch just as the dialog stops waiting, so a result that arrives
      // after cancelling still owns a checkout. That checkout is this run's own: a newer run may
      // already hold another one for the same environment, which must stay untouched.
      const ownId = outcome.prepared.install.staged;
      if (run.signal.aborted) {
        await ports.discard(environmentId, ownId);
        return outcome;
      }
      staged.set(environmentId, ownId);
    }
    if (!run.signal.aborted) results.set(environmentId, outcome);
    return outcome;
  };

  return {
    /** Fetches `source` on every environment at once. Null when closed before it finished. */
    prepare: async (
      environmentIds: readonly EnvironmentId[],
      source: TSource,
    ): Promise<ReadonlyArray<PrepareResult> | null> => {
      controller?.abort();
      const run = new AbortController();
      // Set before anything is awaited, so closing during the discard below still stops this fetch.
      controller = run;
      await discardAll();
      if (run.signal.aborted) return null;
      const outcomes = await Promise.all(
        environmentIds.map(async (environmentId) => {
          const outcome = await prepareOne(environmentId, source, run);
          return { environmentId, outcome };
        }),
      );
      if (controller === run) controller = null;
      return run.signal.aborted ? null : outcomes;
    },

    /**
     * Installs where picked and fetched, and discards every other checkout. A failed install keeps
     * its checkout so the same call can retry it.
     */
    install: async (
      picks: ReadonlyMap<
        EnvironmentId,
        {
          readonly enabledProjectIds: readonly ProjectId[];
          readonly inputs?: FidePluginInputValues;
        }
      >,
    ): Promise<InstallReport> => {
      const pickedIds = [...picks.keys()];
      // An install that is already running owns its checkout; a second one would race it.
      const running = pickedIds.filter((environmentId) => installing.has(environmentId));
      const targets = pickedIds.flatMap((environmentId) => {
        const outcome = results.get(environmentId);
        return outcome?.kind === "prepared" && !running.includes(environmentId)
          ? [{ environmentId, prepared: outcome.prepared }]
          : [];
      });
      // A pick with nothing fetched (never fetched, or already discarded) is reported, not skipped.
      const unfetched = pickedIds.filter(
        (environmentId) =>
          !running.includes(environmentId) &&
          !targets.some((target) => target.environmentId === environmentId),
      );
      // Marked before anything is awaited, so a close during the install already sees them.
      for (const { environmentId } of targets) installing.add(environmentId);
      const dropped = [...results.keys()].filter((environmentId) => !picks.has(environmentId));
      const discarded = dropped.filter(
        (environmentId) => staged.has(environmentId) && !installing.has(environmentId),
      );
      // Leaving a checkout behind must not delay the installs.
      const discarding = Promise.all(dropped.map(discardOne));

      const outcomes = await Promise.all(
        targets.map(async ({ environmentId, prepared }) => {
          let outcome: InstallOutcome;
          try {
            const pick = picks.get(environmentId);
            outcome = await ports.install(environmentId, {
              ...prepared.install,
              ...(prepared.definition.views?.length ? { approveViews: true } : {}),
              ...(prepared.digest === undefined ? {} : { expectedDigest: prepared.digest }),
              ...(pick?.inputs === undefined ? {} : { inputs: pick.inputs }),
              enabledProjectIds: [...(pick?.enabledProjectIds ?? [])],
            });
          } catch (error) {
            outcome = { kind: "failed", message: describeFailure(error) };
          }
          installing.delete(environmentId);
          if (outcome.kind === "installed") {
            // The server took the checkout into the plugin record.
            staged.delete(environmentId);
            results.delete(environmentId);
          }
          return { environmentId, outcome };
        }),
      );
      await discarding;
      if (discardWhenIdle && installing.size === 0) {
        discardWhenIdle = false;
        await discardAll();
      }
      return {
        installed: outcomes.flatMap((entry) =>
          entry.outcome.kind === "installed" ? [entry.environmentId] : [],
        ),
        failed: [
          ...running.map((environmentId) => ({
            environmentId,
            message: "An install is already running on this environment.",
          })),
          ...unfetched.map((environmentId) => ({
            environmentId,
            message: "Nothing is fetched for this environment. Go back and fetch the plugin again.",
          })),
          ...outcomes.flatMap((entry) =>
            entry.outcome.kind === "failed"
              ? [{ environmentId: entry.environmentId, message: entry.outcome.message }]
              : [],
          ),
        ],
        discarded,
      };
    },

    /** Back to choosing a source: stops a fetch and discards every checkout. */
    reset: async () => {
      controller?.abort();
      controller = null;
      await discardAll();
    },

    /** Every way out of the dialog (cancel, close, unmount). Safe to call again. */
    close: async () => {
      controller?.abort();
      controller = null;
      if (installing.size > 0) discardWhenIdle = true;
      await discardAll();
    },
  };
}

export type InstallSession = ReturnType<typeof createInstallSession>;

/**
 * Environments whose fetched plugin reads the same share one review. The staged id differs per
 * environment and is not part of what the user reviews.
 */
export function reviewGroups(
  prepared: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly prepared: FidePluginsPrepareResult;
  }>,
) {
  const groups = new Map<
    string,
    { environmentIds: EnvironmentId[]; prepared: FidePluginsPrepareResult }
  >();
  for (const entry of prepared) {
    const { name, definition, source, digest } = entry.prepared;
    const key = JSON.stringify([name, definition, source, digest]);
    const group = groups.get(key);
    if (group === undefined) {
      groups.set(key, { environmentIds: [entry.environmentId], prepared: entry.prepared });
    } else group.environmentIds.push(entry.environmentId);
  }
  return [...groups.values()];
}
