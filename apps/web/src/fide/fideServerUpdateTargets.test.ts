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

const OLDER = "0.0.0-2026-11-28-0158-UTC";
const NEWER = "0.0.0-2026-11-29-1200-UTC";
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

const linuxFeed = (state: FideCliFeedState): FideCliFeeds => new Map([["latest-linux.yml", state]]);

describe("update targets for Fide servers", () => {
  it("moves a Fide server to its feed's version and a stock server to upstream's", () => {
    const { targets, skipped } = collectServerUpdateTargets(
      [machine("fide", OLDER, true), machine("stock", "0.1.12", false)],
      UPSTREAM,
      undefined,
      linuxFeed({ status: "available", version: NEWER }),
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
      linuxFeed({ status: "available", version: NEWER }),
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
        linuxFeed({ status: "checking" }),
      ),
    ).toEqual({ targets: [], skipped: [] });
    expect(
      collectServerUpdateTargets(
        [machine("fide", OLDER, true)],
        UPSTREAM,
        undefined,
        linuxFeed({ status: "failed", reason: "Couldn't reach the feed." }),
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

  it("skips Fide CLI servers during track switches instead of sending upstream npm versions", () => {
    const fideCli = machine("fide-cli", NEWER, true, { databaseMigration: 10 });
    const stock = machine("stock", "0.1.16", false, { databaseMigration: 10 });
    const upstreamNightly = {
      channel: "nightly" as const,
      version: "0.1.17-nightly.20261212.6120",
      databaseMigration: 10,
    };
    const nightlySwitch = collectChannelSwitchTargets([fideCli, stock], upstreamNightly);
    expect(
      nightlySwitch.targets.map((target) => [target.serverLabel, target.targetVersion]),
    ).toEqual([["stock", upstreamNightly.version]]);
    expect(nightlySwitch.skipped).toEqual([
      {
        environmentId: EnvironmentId.make("fide-cli"),
        label: "fide-cli",
        reason: "Fide servers follow their own release feed",
      },
    ]);
    expect(awaitsTrackSwitch(fideCli, "nightly")).toBe(false);
    expect(awaitsTrackSwitch(stock, "nightly")).toBe(true);

    const stableSwitch = collectChannelSwitchTargets([fideCli], {
      channel: "latest",
      version: "0.1.16",
      databaseMigration: 10,
    });
    expect(stableSwitch.targets).toEqual([]);
    expect(stableSwitch.skipped).toEqual([
      {
        environmentId: EnvironmentId.make("fide-cli"),
        label: "fide-cli",
        reason: "Fide servers follow their own release feed",
      },
    ]);
  });

  it("treats a remote Fide Desktop already on Nightly as track-only despite higher upstream run numbers", () => {
    const remoteFideDesktop = machine("fide-mac", "0.1.17-nightly.20261212.8", true, {
      serverSelfUpdate: "desktop-managed",
      databaseMigration: 10,
    });
    const result = collectChannelSwitchTargets([remoteFideDesktop], {
      channel: "nightly",
      version: "0.1.17-nightly.20261212.6120",
      databaseMigration: 10,
    });
    expect(result.skipped).toEqual([]);
    expect(result.targets).toMatchObject([
      {
        serverLabel: "fide-mac",
        selfUpdate: "desktop-managed",
        channel: "nightly",
        trackOnly: true,
      },
    ]);
  });
});
