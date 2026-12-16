import { EnvironmentId, type ServerSelfUpdateCapability } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  awaitsTrackSwitch,
  collectChannelSwitchTargets,
  collectServerUpdateTargets,
  resolveRestoredRetry,
  type UpdateEverythingMachine,
  type UpdateRunMachine,
} from "../components/sidebar/updateEverything.logic";
import type { FideCliFeeds, FideCliFeedState } from "./fideCliUpdates";

const OLDER = "0.1.17-nightly.20261212.8";
const NEWER = "0.1.17-nightly.20261212.12";
const UPSTREAM = "0.1.13";

function machine(
  id: string,
  serverVersion: string,
  fideServer: boolean,
  options?: {
    readonly serverSelfUpdate?: ServerSelfUpdateCapability;
    readonly databaseMigration?: number;
  },
): UpdateEverythingMachine {
  return {
    environmentId: EnvironmentId.make(id),
    label: id,
    serverConfig: {
      environment: {
        environmentId: EnvironmentId.make(id),
        label: id,
        platform: { os: "linux", arch: "x64" },
        serverVersion,
        ...(options?.databaseMigration === undefined
          ? {}
          : { databaseMigration: options.databaseMigration }),
        capabilities: {
          repositoryIdentity: true,
          serverSelfUpdate: options?.serverSelfUpdate ?? "boot-service",
          ...(options?.serverSelfUpdate === "desktop-managed"
            ? { desktopAppUpdate: true, desktopAppChannelSwitch: true }
            : {}),
          ...(fideServer ? { fideServer: true } : {}),
        },
      },
      settings: { continueThreadsAfterServerUpdate: false },
    },
    connected: true,
    hostedByThisApp: false,
    canMaintain: true,
    updateState: { status: "idle" },
  };
}

const nightlyFeed = (state: FideCliFeedState): FideCliFeeds => new Map([["nightly", state]]);

describe("update targets for Fide servers", () => {
  it("moves a Fide server to its feed's version and a stock server to upstream's", () => {
    const { targets, skipped } = collectServerUpdateTargets(
      [machine("fide", OLDER, true), machine("stock", "0.1.12", false)],
      UPSTREAM,
      undefined,
      nightlyFeed({ status: "available", version: NEWER }),
    );
    expect(targets.map(({ serverLabel, targetVersion }) => [serverLabel, targetVersion])).toEqual([
      ["fide", NEWER],
      ["stock", UPSTREAM],
    ]);
    expect(skipped).toEqual([]);
  });

  it("leaves a Fide server alone when it already runs its feed's version", () => {
    const { targets, skipped } = collectServerUpdateTargets(
      [machine("fide", NEWER, true)],
      UPSTREAM,
      undefined,
      nightlyFeed({ status: "available", version: NEWER }),
    );
    expect(targets).toEqual([]);
    expect(skipped).toEqual([]);
  });

  it("offers nothing while the feed is checking and names a failed check", () => {
    expect(
      collectServerUpdateTargets(
        [machine("fide", OLDER, true)],
        UPSTREAM,
        undefined,
        nightlyFeed({ status: "checking" }),
      ),
    ).toEqual({ targets: [], skipped: [] });
    expect(
      collectServerUpdateTargets(
        [machine("fide", OLDER, true)],
        UPSTREAM,
        undefined,
        nightlyFeed({ status: "failed", reason: "Couldn't reach the feed." }),
      ).skipped,
    ).toEqual([
      {
        environmentId: EnvironmentId.make("fide"),
        label: "fide",
        reason: "Couldn't reach the feed.",
      },
    ]);
  });

  it("treats a Fide server already on a retried run's version as current", () => {
    const current = machine("fide", NEWER, true);
    const failedRun: UpdateRunMachine = {
      environmentId: current.environmentId,
      label: current.label,
      updatesProviders: false,
      server: null,
      handedOffVersion: NEWER,
      startedAt: 0,
      result: "failed",
      failure: "lost connection",
      providerFailure: null,
    };
    expect(resolveRestoredRetry(failedRun, [current])).toBe("current");
    expect(resolveRestoredRetry(failedRun, [machine("fide", OLDER, true)])).toMatchObject({
      targetVersion: NEWER,
    });
  });

  it("checks each server against its own release and migration head", () => {
    const cli = machine("fide", "0.1.16", true, { databaseMigration: 10 });
    const stock = machine("stock", "0.1.16", false, { databaseMigration: 10 });
    const upstream = {
      channel: "nightly" as const,
      version: "0.1.17-nightly.20261212.6120",
      databaseMigration: 12,
    };
    const fide = { ...upstream, version: NEWER, databaseMigration: 11 };
    expect(
      collectChannelSwitchTargets([cli, stock], upstream, undefined, fide).targets,
    ).toMatchObject([
      { targetVersion: NEWER, targetDatabaseMigration: 11 },
      { targetVersion: upstream.version, targetDatabaseMigration: 12 },
    ]);
    expect(awaitsTrackSwitch(cli, "nightly", ((value: unknown) => String(value)) as never)).toBe(
      true,
    );
    for (const release of [
      undefined,
      { ...fide, databaseMigration: 9 },
      { ...fide, databaseMigration: undefined },
    ]) {
      expect(collectChannelSwitchTargets([cli], upstream, undefined, release).targets).toEqual([]);
    }
  });

  it("only saves the track for a remote Fide desktop already current", () => {
    const remote = machine("mac", NEWER, true, {
      serverSelfUpdate: "desktop-managed",
      databaseMigration: 10,
    });
    expect(
      collectChannelSwitchTargets([remote], null, undefined, {
        channel: "nightly",
        version: NEWER,
        databaseMigration: 10,
      }).targets,
    ).toMatchObject([{ trackOnly: true, targetVersion: NEWER }]);
  });
});
