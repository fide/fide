import { ORCHESTRATION_V2_WS_METHODS, WS_METHODS } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { createSandboxActivityTracker, USER_ACTION_RPC_METHODS } from "./SandboxActivity.ts";

describe("SandboxActivity", () => {
  it("holds idleMs at 0 while any turn is active and starts the idle clock when the last turn ends", () => {
    let now = 1_000;
    const tracker = createSandboxActivityTracker(() => now);

    now += 5_000;
    expect(tracker.snapshot()).toEqual({ busy: false, idleMs: 5_000 });

    tracker.setThreadActive("thread-1", true);
    now += 20_000;
    expect(tracker.snapshot()).toEqual({ busy: true, idleMs: 0 });

    // A second overlapping turn keeps the sandbox busy after the first ends.
    tracker.setThreadActive("thread-2", true);
    tracker.setThreadActive("thread-1", false);
    now += 10_000;
    expect(tracker.snapshot()).toEqual({ busy: true, idleMs: 0 });

    // Idle clock starts when the last active turn ends.
    tracker.setThreadActive("thread-2", false);
    expect(tracker.snapshot()).toEqual({ busy: false, idleMs: 0 });

    now += 7_500;
    expect(tracker.snapshot()).toEqual({ busy: false, idleMs: 7_500 });
  });

  it("resets idleMs on allowlisted user-action RPCs", () => {
    let now = 10_000;
    const tracker = createSandboxActivityTracker(() => now);

    now += 30_000;
    expect(tracker.snapshot()).toEqual({ busy: false, idleMs: 30_000 });

    tracker.recordRpc(WS_METHODS.terminalWrite);
    expect(tracker.snapshot()).toEqual({ busy: false, idleMs: 0 });

    now += 12_000;
    tracker.recordRpc(ORCHESTRATION_V2_WS_METHODS.dispatchCommand);
    expect(tracker.snapshot()).toEqual({ busy: false, idleMs: 0 });

    now += 4_000;
    tracker.recordRpc(WS_METHODS.projectsWriteFile);
    expect(tracker.snapshot()).toEqual({ busy: false, idleMs: 0 });
  });

  it("ignores subscriptions, probes, and read/poll RPCs so idle tabs do not keep the sandbox awake", () => {
    let now = 50_000;
    const tracker = createSandboxActivityTracker(() => now);

    now += 60_000;
    for (const passiveMethod of [
      WS_METHODS.serverProbe,
      WS_METHODS.serverGetConfig,
      WS_METHODS.serverGetSettings,
      WS_METHODS.serverReportClientActivity,
      WS_METHODS.projectsReadFile,
      WS_METHODS.projectsListEntries,
      WS_METHODS.terminalAttach,
      WS_METHODS.terminalObserve,
      WS_METHODS.peerLinksList,
      WS_METHODS.pullRequestsList,
      WS_METHODS.subscribeVcsStatus,
      ORCHESTRATION_V2_WS_METHODS.subscribeThread,
      ORCHESTRATION_V2_WS_METHODS.subscribeShell,
    ]) {
      expect(USER_ACTION_RPC_METHODS.has(passiveMethod)).toBe(false);
      tracker.recordRpc(passiveMethod);
    }

    expect(tracker.snapshot()).toEqual({ busy: false, idleMs: 60_000 });
  });
});
