import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import type { FidePluginsInstallInput, FidePluginsPrepareResult } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  createInstallSession,
  reviewGroups,
  type InstallOutcome,
  type InstallPorts,
  type PrepareOutcome,
} from "./pluginInstallSession";

const laptop = EnvironmentId.make("laptop");
const server = EnvironmentId.make("server");
const sandbox = EnvironmentId.make("sandbox");
const url = "https://github.com/fide/plugins/tree/main/plugins/joke";
const project = ProjectId.make("app");

const preparedPlugin = (
  staged: string | null,
  commit = "a".repeat(40),
  digest?: string,
): FidePluginsPrepareResult => ({
  name: "joke",
  install: staged === null ? { root: "/plugins/joke" } : { staged },
  source: { kind: "github", repository: "fide/plugins", ref: "main", commit, path: "p" },
  ...(digest === undefined ? {} : { digest }),
  definition: {
    status: "ok",
    format: "agent-plugins",
    skills: [],
    mcpServers: [],
    inputs: {},
    skipped: [],
    warnings: [],
  },
});

/** Records every checkout the fake environments hand out and what happened to each. */
function harness(options: {
  prepare?: (environmentId: EnvironmentId) => Promise<PrepareOutcome> | PrepareOutcome | undefined;
  install?: (environmentId: EnvironmentId) => Promise<InstallOutcome> | InstallOutcome | undefined;
  /** Holds a discard open, to show what runs while one is still pending. */
  discard?: (environmentId: EnvironmentId) => Promise<void> | undefined;
}) {
  const created: string[] = [];
  const installed: string[] = [];
  const discarded: string[] = [];
  const installInputs: Array<[EnvironmentId, FidePluginsInstallInput]> = [];
  const ports: InstallPorts = {
    prepare: async (environmentId) => {
      const custom = await options.prepare?.(environmentId);
      if (custom !== undefined) {
        if (custom.kind === "prepared" && "staged" in custom.prepared.install) {
          created.push(custom.prepared.install.staged);
        }
        return custom;
      }
      const staged = `${environmentId}-checkout`;
      created.push(staged);
      return { kind: "prepared", prepared: preparedPlugin(staged) };
    },
    install: async (environmentId, input) => {
      installInputs.push([environmentId, input]);
      const custom = await options.install?.(environmentId);
      const outcome = custom ?? { kind: "installed" as const };
      if (outcome.kind === "installed" && "staged" in input) installed.push(input.staged);
      return outcome;
    },
    discard: async (environmentId, staged) => {
      discarded.push(staged);
      await options.discard?.(environmentId);
    },
  };
  const session = createInstallSession(ports);
  /** Every checkout the environments created was installed or discarded, and never both. */
  const expectNothingLeft = () => {
    expect([...installed, ...discarded].toSorted()).toEqual(created.toSorted());
  };
  return { session, created, installed, discarded, installInputs, expectNothingLeft };
}

const picks = (...ids: EnvironmentId[]) =>
  new Map(ids.map((id) => [id, { enabledProjectIds: [project] }]));

describe("installing on several environments", () => {
  it("fetches on every environment at once and reports each result", async () => {
    const { session, created, discarded } = harness({
      prepare: (environmentId) =>
        environmentId === server
          ? { kind: "failed", message: "No access to fide/plugins. Sign in to GitHub." }
          : environmentId === sandbox
            ? { kind: "unsupported" }
            : undefined,
    });
    const results = await session.prepare([laptop, server, sandbox], url);
    expect(results?.map((result) => [result.environmentId, result.outcome.kind])).toEqual([
      [laptop, "prepared"],
      [server, "failed"],
      [sandbox, "unsupported"],
    ]);
    expect(results?.[1]?.outcome).toEqual({
      kind: "failed",
      message: "No access to fide/plugins. Sign in to GitHub.",
    });
    expect(created).toEqual(["laptop-checkout"]);
    expect(discarded).toEqual([]);
    await session.close();
    expect(discarded).toEqual(["laptop-checkout"]);
  });

  it("installs where fetched with each environment's projects and leaves nothing staged", async () => {
    const { session, installInputs, expectNothingLeft } = harness({});
    await session.prepare([laptop, server], url);
    const report = await session.install(
      new Map([
        [laptop, { enabledProjectIds: [ProjectId.make("a")] }],
        [server, { enabledProjectIds: [] }],
      ]),
    );
    expect(report).toEqual({ installed: [laptop, server], failed: [], discarded: [] });
    expect(installInputs).toEqual([
      [laptop, { staged: "laptop-checkout", enabledProjectIds: ["a"] }],
      [server, { staged: "server-checkout", enabledProjectIds: [] }],
    ]);
    expectNothingLeft();
  });

  it("installs where it is ready and discards the checkouts it does not install", async () => {
    const { session, installInputs, discarded, expectNothingLeft } = harness({
      prepare: (environmentId) =>
        environmentId === sandbox ? { kind: "failed", message: "no access" } : undefined,
    });
    await session.prepare([laptop, server, sandbox], url);
    // The environment that failed to fetch has nothing to install; the one left out is discarded.
    const report = await session.install(picks(laptop));
    expect(report.installed).toEqual([laptop]);
    expect(report.failed).toEqual([]);
    expect(report.discarded).toEqual([server]);
    expect(discarded).toEqual(["server-checkout"]);
    expect(installInputs).toHaveLength(1);
    expectNothingLeft();
  });

  it("reports a pick that has nothing fetched instead of skipping it", async () => {
    const { session, installInputs } = harness({
      prepare: (environmentId) =>
        environmentId === sandbox ? { kind: "failed", message: "no access" } : undefined,
    });
    await session.prepare([laptop, sandbox], url);
    const report = await session.install(picks(sandbox));
    expect(report.installed).toEqual([]);
    expect(report.failed.map((entry) => entry.environmentId)).toEqual([sandbox]);
    expect(installInputs).toEqual([]);
    await session.close();
  });

  it("reports which environments failed to install and keeps their checkout to retry", async () => {
    let attempts = 0;
    const { session, installed, discarded, expectNothingLeft } = harness({
      install: (environmentId) => {
        if (environmentId !== server) return undefined;
        attempts += 1;
        return attempts === 1
          ? { kind: "failed", message: "The plugin is already installed." }
          : undefined;
      },
    });
    await session.prepare([laptop, server], url);
    const first = await session.install(picks(laptop, server));
    expect(first.installed).toEqual([laptop]);
    expect(first.failed).toEqual([
      { environmentId: server, message: "The plugin is already installed." },
    ]);
    expect(discarded).toEqual([]);

    const retry = await session.install(picks(server));
    expect(retry.installed).toEqual([server]);
    expect(installed).toEqual(["laptop-checkout", "server-checkout"]);
    expectNothingLeft();
  });

  it("discards the checkout of an install that failed once the dialog closes", async () => {
    const { session, discarded, expectNothingLeft } = harness({
      install: () => ({ kind: "failed", message: "gone" }),
    });
    await session.prepare([laptop, server], url);
    await session.install(picks(laptop, server));
    await session.close();
    expect(discarded.toSorted()).toEqual(["laptop-checkout", "server-checkout"]);
    expectNothingLeft();
  });

  it("turns a thrown request into a result for that environment alone", async () => {
    const { session } = harness({
      prepare: (environmentId) => {
        if (environmentId === server) throw new Error("socket closed");
        return undefined;
      },
    });
    const results = await session.prepare([laptop, server], url);
    expect(results?.map((result) => result.outcome.kind)).toEqual(["prepared", "failed"]);
    expect(results?.[1]?.outcome).toEqual({ kind: "failed", message: "socket closed" });
  });
});

describe("every way out discards what was fetched", () => {
  it("going back discards every checkout, and fetching again starts clean", async () => {
    const { session, discarded, expectNothingLeft } = harness({});
    await session.prepare([laptop, server], url);
    await session.reset();
    expect(discarded.toSorted()).toEqual(["laptop-checkout", "server-checkout"]);

    await session.prepare([laptop], url);
    await session.close();
    expectNothingLeft();
  });

  it("fetching a second source discards the first fetch's checkouts", async () => {
    const { session, expectNothingLeft } = harness({});
    await session.prepare([laptop, server], url);
    await session.prepare([laptop], `${url}2`);
    await session.close();
    expectNothingLeft();
  });

  it("closing discards every checkout and can run twice", async () => {
    const { session, expectNothingLeft } = harness({});
    await session.prepare([laptop, server], url);
    await session.close();
    await session.close();
    expectNothingLeft();
  });

  it("discards a checkout whose fetch finishes after the dialog closed", async () => {
    let finish: (outcome: PrepareOutcome) => void = () => {};
    let started: () => void = () => {};
    const serverStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const slow = new Promise<PrepareOutcome>((resolve) => {
      finish = resolve;
    });
    const { session, discarded, expectNothingLeft } = harness({
      prepare: (environmentId) => {
        if (environmentId !== server) return undefined;
        started();
        return slow;
      },
    });
    const pending = session.prepare([laptop, server], url);
    await serverStarted;
    await session.close();
    finish({ kind: "prepared", prepared: preparedPlugin("server-checkout") });
    expect(await pending).toBeNull();
    expect(discarded.toSorted()).toEqual(["laptop-checkout", "server-checkout"]);
    expectNothingLeft();
  });

  it("keeps the newer fetch's checkout when an abandoned fetch resolves late", async () => {
    let finishOld: (outcome: PrepareOutcome) => void = () => {};
    let started: () => void = () => {};
    const oldStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const old = new Promise<PrepareOutcome>((resolve) => {
      finishOld = resolve;
    });
    let calls = 0;
    const { session, created, installed, discarded, expectNothingLeft } = harness({
      prepare: () => {
        calls += 1;
        if (calls > 1) return undefined;
        started();
        return old;
      },
    });
    const abandoned = session.prepare([laptop], url);
    await oldStarted;
    await session.reset();
    await session.prepare([laptop], url);
    finishOld({ kind: "prepared", prepared: preparedPlugin("laptop-old") });
    expect(await abandoned).toBeNull();
    expect(created.toSorted()).toEqual(["laptop-checkout", "laptop-old"]);
    expect(discarded).toEqual(["laptop-old"]);
    const report = await session.install(picks(laptop));
    expect(report.installed).toEqual([laptop]);
    expect(installed).toEqual(["laptop-checkout"]);
    expect(discarded).toEqual(["laptop-old"]);
    expectNothingLeft();
  });

  it("discards a fetch that is closed before it starts", async () => {
    const { session, created, expectNothingLeft } = harness({});
    const pending = session.prepare([laptop], url);
    await session.close();
    expect(await pending).toBeNull();
    expect(created).toEqual([]);
    expectNothingLeft();
  });

  it("leaves a checkout that is being installed when the dialog closes, and discards it if that fails", async () => {
    let finish: (outcome: InstallOutcome) => void = () => {};
    let started: () => void = () => {};
    const serverStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const slow = new Promise<InstallOutcome>((resolve) => {
      finish = resolve;
    });
    const { session, discarded, expectNothingLeft } = harness({
      install: (environmentId) => {
        if (environmentId !== server) return undefined;
        started();
        return slow;
      },
    });
    await session.prepare([laptop, server], url);
    const pending = session.install(picks(laptop, server));
    await serverStarted;
    await session.close();
    expect(discarded).not.toContain("server-checkout");
    finish({ kind: "failed", message: "disk full" });
    const report = await pending;
    expect(report.failed).toEqual([{ environmentId: server, message: "disk full" }]);
    expect(discarded).toContain("server-checkout");
    expectNothingLeft();
  });

  it("discards unticked environments while the installs run, not before them", async () => {
    let finish: (outcome: InstallOutcome) => void = () => {};
    let started: () => void = () => {};
    const serverStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const slow = new Promise<InstallOutcome>((resolve) => {
      finish = resolve;
    });
    let releaseDiscard: () => void = () => {};
    const heldDiscard = new Promise<void>((resolve) => {
      releaseDiscard = resolve;
    });
    const { session, discarded, installed, expectNothingLeft } = harness({
      install: (environmentId) => {
        if (environmentId !== server) return undefined;
        started();
        return slow;
      },
      discard: (environmentId) => (environmentId === laptop ? heldDiscard : undefined),
    });
    await session.prepare([laptop, server, sandbox], url);
    const pending = session.install(picks(server));
    // The install started although the unticked laptop's discard has not finished.
    await serverStarted;
    expect(discarded.toSorted()).toEqual(["laptop-checkout", "sandbox-checkout"]);
    await session.close();
    expect(discarded).not.toContain("server-checkout");
    releaseDiscard();
    finish({ kind: "installed" });
    const report = await pending;
    expect(report).toEqual({ installed: [server], failed: [], discarded: [laptop, sandbox] });
    expect(installed).toEqual(["server-checkout"]);
    expectNothingLeft();
  });

  it("refuses a second install on an environment that is already installing", async () => {
    let finish: (outcome: InstallOutcome) => void = () => {};
    let started: () => void = () => {};
    const serverStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const slow = new Promise<InstallOutcome>((resolve) => {
      finish = resolve;
    });
    const { session, installInputs, expectNothingLeft } = harness({
      install: (environmentId) => {
        if (environmentId !== server) return undefined;
        started();
        return slow;
      },
    });
    await session.prepare([server], url);
    const first = session.install(picks(server));
    await serverStarted;
    const second = await session.install(picks(server));
    expect(second).toEqual({
      installed: [],
      failed: [
        { environmentId: server, message: "An install is already running on this environment." },
      ],
      discarded: [],
    });
    finish({ kind: "installed" });
    expect((await first).installed).toEqual([server]);
    expect(installInputs.map(([environmentId]) => environmentId)).toEqual([server]);
    expectNothingLeft();
  });

  it("holds no checkout for a folder install", async () => {
    const { session, installInputs, discarded } = harness({
      prepare: () => ({ kind: "prepared", prepared: preparedPlugin(null) }),
    });
    await session.prepare([laptop], "/plugins/joke");
    await session.close();
    expect(discarded).toEqual([]);
    await session.prepare([laptop], "/plugins/joke");
    const report = await session.install(picks(laptop));
    expect(report.installed).toEqual([laptop]);
    expect(installInputs[0]![1]).toEqual({ root: "/plugins/joke", enabledProjectIds: [project] });
  });

  it("forwards per-environment inputs to ports.install", async () => {
    const { session, installInputs, expectNothingLeft } = harness({});
    await session.prepare([laptop], url);
    const report = await session.install(
      new Map([[laptop, { enabledProjectIds: [project], inputs: { token: "sk-test" } }]]),
    );
    expect(report.installed).toEqual([laptop]);
    expect(installInputs[0]![1]).toEqual({
      staged: "laptop-checkout",
      enabledProjectIds: [project],
      inputs: { token: "sk-test" },
    });
    expectNothingLeft();
  });
  it("forwards prepared digest as expectedDigest to ports.install", async () => {
    const digest = "sha256:abcdef1234";
    const prepared = preparedPlugin("laptop-checkout", "a".repeat(40), digest);
    const { session, installInputs, expectNothingLeft } = harness({
      prepare: () => ({
        kind: "prepared",
        prepared: {
          ...prepared,
          definition: {
            ...prepared.definition,
            views: [{ id: "dice", title: "Dice", source: { entry: "views/index.html" } }],
          },
        },
      }),
    });
    await session.prepare([laptop], url);
    const report = await session.install(picks(laptop));
    expect(report.installed).toEqual([laptop]);
    expect(installInputs[0]![1]).toEqual({
      staged: "laptop-checkout",
      expectedDigest: digest,
      approveViews: true,
      enabledProjectIds: [project],
    });
    expectNothingLeft();
  });
});

describe("review", () => {
  it("shares one review between environments that fetched the same plugin", () => {
    const groups = reviewGroups([
      { environmentId: laptop, prepared: preparedPlugin("a") },
      { environmentId: server, prepared: preparedPlugin("b") },
      { environmentId: sandbox, prepared: preparedPlugin("c", "b".repeat(40)) },
    ]);
    expect(groups.map((group) => group.environmentIds)).toEqual([[laptop, server], [sandbox]]);
  });

  it("splits review groups when environments report different digests", () => {
    const groups = reviewGroups([
      { environmentId: laptop, prepared: preparedPlugin("a", "a".repeat(40), "sha256:1111") },
      { environmentId: server, prepared: preparedPlugin("b", "a".repeat(40), "sha256:2222") },
    ]);
    expect(groups.map((group) => group.environmentIds)).toEqual([[laptop], [server]]);
  });
});
