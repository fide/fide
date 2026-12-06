import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import type { FidePluginEntry, FidePluginSource } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { describe, expect, it } from "vite-plus/test";

import {
  connectingEnvironmentIds,
  defaultProjectIds,
  describeFailure,
  environmentGroups,
  formatMcpServerSummary,
  installTargets,
  isUnsupportedPluginRpc,
  listStateFromFailure,
  pluginConnectingServers,
  pluginDetailView,
  pluginHasRuntimeIssues,
  pluginNeedsAuthServers,
  pluginOAuthServers,
  pluginOverview,
  pluginRuntimeProblems,
  pluginServerFailures,
  switchChanges,
  unsupportedPluginsText,
  type PluginListState,
  type PluginProjectMember,
  type ScopeEnvironment,
} from "./pluginScope";

const laptop = EnvironmentId.make("laptop");
const server = EnvironmentId.make("server");
const sandbox = EnvironmentId.make("sandbox");

const environment = (
  environmentId: EnvironmentId,
  label: string,
  connected = true,
): ScopeEnvironment => ({
  environmentId,
  label,
  connected,
  connectionStatus: connected ? "Connected" : "Offline",
});

const environments = [
  environment(laptop, "Laptop"),
  environment(server, "Server"),
  environment(sandbox, "Sandbox", false),
];

const github = (overrides: Partial<FidePluginSource> = {}): FidePluginSource => ({
  kind: "github",
  repository: "fide/plugins",
  ref: "main",
  commit: "a".repeat(40),
  path: "plugins/joke",
  ...overrides,
});

const entry = (name: string, overrides: Partial<FidePluginEntry> = {}): FidePluginEntry => ({
  name,
  root: `/plugins/${name}`,
  inputs: {},
  enabledProjectIds: [],
  installedAt: "2026-11-27T00:00:00.000Z",
  definition: {
    status: "ok",
    format: "agent-plugins",
    skills: [],
    mcpServers: [],
    inputs: {},
    skipped: [],
    warnings: [],
  },
  ...overrides,
});

const loaded = (...plugins: FidePluginEntry[]): PluginListState => ({ kind: "loaded", plugins });
const member = (environmentId: EnvironmentId, id: string, title = "App"): PluginProjectMember => ({
  environmentId,
  id: ProjectId.make(id),
  title,
});

describe("environmentGroups", () => {
  it("lists every environment in scope, naming the ones that are not connected", () => {
    const groups = environmentGroups(
      environments,
      new Map([
        [laptop, loaded(entry("joke"), entry("dice"))],
        [server, { kind: "unsupported" }],
      ]),
    );
    expect(groups.map((group) => [group.environment.label, group.state.kind])).toEqual([
      ["Laptop", "loaded"],
      ["Server", "unsupported"],
      ["Sandbox", "not-connected"],
    ]);
    const first = groups[0]!.state;
    expect(first.kind === "loaded" && first.plugins.map((plugin) => plugin.name)).toEqual([
      "dice",
      "joke",
    ]);
    expect(groups[2]!.state).toEqual({ kind: "not-connected", status: "Offline" });
  });

  it("shows a connected environment as loading until its list answers", () => {
    expect(environmentGroups(environments.slice(0, 1), new Map())[0]!.state).toEqual({
      kind: "loading",
    });
  });

  it("offers installs only where plugins can be managed", () => {
    const groups = environmentGroups(
      environments,
      new Map<EnvironmentId, PluginListState>([
        [laptop, loaded()],
        [server, { kind: "unsupported" }],
      ]),
    );
    expect(installTargets(groups).map((target) => target.label)).toEqual(["Laptop"]);
    const failing = environmentGroups(
      environments.slice(0, 2),
      new Map<EnvironmentId, PluginListState>([[server, { kind: "failed", message: "boom" }]]),
    );
    expect(installTargets(failing).map((target) => target.label)).toEqual(["Laptop", "Server"]);
  });
});

describe("unsupported servers", () => {
  it("offers an update only when the server advertises Fide", () => {
    expect(unsupportedPluginsText({ label: "Mac mini", fideServer: false })).toBe(
      "This environment runs T3 Code. Plugins require a Fide server.",
    );
    expect(unsupportedPluginsText({ label: "Mac mini", fideServer: true })).toBe(
      "Update Fide on Mac mini to manage plugins.",
    );
    expect(unsupportedPluginsText({ label: "Mac mini" })).toBe(
      "Plugins are unavailable on Mac mini.",
    );
  });

  it("recognizes the defect an older server answers an unknown request with", () => {
    const unknown = Cause.die("Unknown request tag: fide.plugins.list");
    expect(isUnsupportedPluginRpc(unknown)).toBe(true);
    expect(
      isUnsupportedPluginRpc(Cause.die(new Error("Unknown request tag: fide.plugins.prepare"))),
    ).toBe(true);
    expect(listStateFromFailure(unknown, "The environment request failed.")).toEqual({
      kind: "unsupported",
    });
  });

  it("keeps other failures, including an error that only mentions the text", () => {
    expect(isUnsupportedPluginRpc(Cause.die("database is locked"))).toBe(false);
    expect(isUnsupportedPluginRpc(Cause.fail({ message: "Unknown request tag" }))).toBe(false);
    expect(isUnsupportedPluginRpc(Cause.die("Unknown request tag: orchestration.dispatch"))).toBe(
      false,
    );
    expect(isUnsupportedPluginRpc(Cause.die("Unknown request tag: fide.plugins"))).toBe(false);
    expect(
      isUnsupportedPluginRpc(
        Cause.die(new Error("Unknown request tag: fide.plugins.list was logged by a proxy")),
      ),
    ).toBe(false);
    expect(
      isUnsupportedPluginRpc(
        Cause.die(new Error("Request failed: Unknown request tag: fide.plugins.list")),
      ),
    ).toBe(false);
    expect(listStateFromFailure(Cause.fail("nope"), "No access")).toEqual({
      kind: "failed",
      message: "No access",
    });
  });
});

describe("describeFailure", () => {
  it("shows the message, or names the failure when it has none", () => {
    expect(describeFailure(new Error("disk full"))).toBe("disk full");
    expect(describeFailure({ _tag: "FidePluginError", message: "bad plugin" })).toBe("bad plugin");
    expect(describeFailure({ _tag: "FidePluginError", message: " " })).toBe(
      "FidePluginError (no message)",
    );
    expect(describeFailure(new TypeError(""))).toBe("TypeError (no message)");
    expect(describeFailure("boom")).toBe("boom");
  });
});

describe("project scope and multi-checkout switching", () => {
  const recorded = github();
  const members = [member(laptop, "app-laptop"), member(server, "app-server")];

  it("ignores environments the project is not on", () => {
    const groups = environmentGroups(
      environments.slice(0, 2),
      new Map([
        [laptop, loaded(entry("joke"))],
        [server, loaded(entry("dice"))],
      ]),
    );
    const overview = pluginOverview(groups, [member(laptop, "app-laptop")]);
    expect(overview.items.map((plugin) => plugin.name)).toEqual(["joke"]);
    expect(overview.loadedEnvironments.map((env) => env.label)).toEqual(["Laptop"]);
  });

  it("prefers a GitHub donor over a folder install and refuses copying folder installs", () => {
    const folderOnly = environmentGroups(
      environments.slice(0, 2),
      new Map([
        [laptop, loaded(entry("dice"))],
        [server, loaded()],
      ]),
    );
    const folderDetail = pluginDetailView(folderOnly, "dice", members);
    expect(folderDetail.missing).toEqual([
      {
        environment: environments[1]!,
        install: { kind: "folder", fromLabel: "Laptop" },
      },
    ]);

    const mixedGroups = environmentGroups(
      [environments[0]!, environments[1]!, environment(sandbox, "Sandbox")],
      new Map([
        [laptop, loaded(entry("joke"))],
        [server, loaded(entry("joke", { source: recorded }))],
        [sandbox, loaded()],
      ]),
    );
    const mixedDetail = pluginDetailView(mixedGroups, "joke", [
      ...members,
      member(sandbox, "app-sandbox"),
    ]);
    expect(mixedDetail.missing).toEqual([
      {
        environment: environment(sandbox, "Sandbox"),
        install: {
          kind: "github",
          url: "https://github.com/fide/plugins/tree/main/plugins/joke",
          source: recorded,
          fromLabel: "Server",
        },
      },
    ]);
  });

  it("keeps loading, failed, unsupported, and offline environments in pending", () => {
    const groups = environmentGroups(
      environments,
      new Map<EnvironmentId, PluginListState>([
        [laptop, loaded(entry("joke"))],
        [server, { kind: "unsupported" }],
      ]),
    );
    const detail = pluginDetailView(groups, "joke", [...members, member(sandbox, "app-sandbox")]);
    expect(detail.installed.map((item) => item.environment.label)).toEqual(["Laptop"]);
    expect(detail.pending.map((group) => [group.environment.label, group.state.kind])).toEqual([
      ["Server", "unsupported"],
      ["Sandbox", "not-connected"],
    ]);

    const pendingOnly = environmentGroups(
      environments.slice(0, 2),
      new Map<EnvironmentId, PluginListState>([[server, { kind: "failed", message: "boom" }]]),
    );
    const overview = pluginOverview(pendingOnly, members);
    expect(overview.items).toEqual([]);
    expect(overview.loadedEnvironments).toEqual([]);
    expect(
      overview.pendingEnvironments.map((group) => [group.environment.label, group.state.kind]),
    ).toEqual([
      ["Laptop", "loading"],
      ["Server", "failed"],
    ]);
  });

  it("covers several checkouts on one environment with one switch", () => {
    const checkouts = [member(laptop, "one"), member(laptop, "two")];
    const row = (enabled: string[]) => {
      const detail = pluginDetailView(
        environmentGroups(
          [environments[0]!],
          new Map([
            [
              laptop,
              loaded(entry("joke", { enabledProjectIds: enabled.map((id) => ProjectId.make(id)) })),
            ],
          ]),
        ),
        "joke",
        checkouts,
      );
      const projectRow = detail.installed[0]?.projectRow;
      if (projectRow === undefined) throw new Error("expected a project row");
      return projectRow;
    };
    expect(row([]).state).toBe("off");
    expect(row(["one"]).state).toBe("partial");
    expect(row(["one", "two"]).state).toBe("on");
    expect(switchChanges(row(["one"]), true)).toEqual(["two"]);
    expect(switchChanges(row(["one", "two"]), false)).toEqual(["one", "two"]);
    expect(switchChanges(row([]), false)).toEqual([]);
  });

  it("starts a new install on for the picked project's checkouts on that environment", () => {
    const all = [...members, member(laptop, "second-checkout")];
    expect(defaultProjectIds(all, laptop)).toEqual(["app-laptop", "second-checkout"]);
    expect(defaultProjectIds(all, sandbox)).toEqual([]);
  });
});

describe("plugin runtime helpers", () => {
  const mcpEntry = (runtime?: FidePluginEntry["runtime"]): FidePluginEntry =>
    entry("dice", {
      definition: {
        status: "ok",
        format: "agent-plugins",
        skills: [],
        mcpServers: [
          { name: "dice", transport: "stdio" },
          { name: "coin", transport: "stdio" },
        ],
        inputs: {},
        skipped: [],
        warnings: [],
      },
      ...(runtime === undefined ? {} : { runtime }),
    });

  it("formats live MCP server statuses and identifies failures and connecting environments", () => {
    expect(formatMcpServerSummary(mcpEntry())).toBe("MCP servers: dice, coin");
    expect(
      formatMcpServerSummary(
        mcpEntry({
          mcpServers: [
            { name: "dice", status: "connected", toolCount: 1 },
            { name: "coin", status: "failed", problem: "ENOENT" },
          ],
          problems: ["missing tool"],
        }),
      ),
    ).toBe("MCP servers: dice (1 tool), coin (failed)");

    const failing = mcpEntry({
      mcpServers: [
        { name: "dice", status: "connected", toolCount: 2 },
        { name: "coin", status: "failed", problem: "ENOENT" },
      ],
      problems: ["missing tool"],
    });
    expect(pluginServerFailures(failing)).toEqual([
      { name: "coin", status: "failed", problem: "ENOENT" },
    ]);
    expect(pluginRuntimeProblems(failing)).toEqual(["missing tool"]);
    expect(pluginHasRuntimeIssues(failing)).toBe(true);
    expect(pluginConnectingServers(failing)).toEqual([]);

    const connecting = mcpEntry({
      mcpServers: [
        { name: "dice", status: "connecting" },
        { name: "coin", status: "off" },
      ],
      problems: [],
    });
    expect(formatMcpServerSummary(connecting)).toBe("MCP servers: dice (connecting…), coin");
    const groups = environmentGroups(
      environments,
      new Map([
        [laptop, loaded(connecting)],
        [server, loaded(failing)],
      ]),
    );
    expect(connectingEnvironmentIds(groups)).toEqual([laptop]);
  });

  it("extracts OAuth server rows and formats needs-auth summaries", () => {
    const oauthEntry = mcpEntry({
      mcpServers: [
        {
          name: "dice",
          status: "needs-auth",
          problem: "Sign in required in Settings → Plugins.",
          hasGrant: false,
          oauth: "needs-auth",
        },
        { name: "coin", status: "connected", toolCount: 2, oauth: "connected" },
      ],
      problems: [],
    });
    expect(formatMcpServerSummary(oauthEntry)).toBe(
      "MCP servers: dice (sign in required), coin (2 tools)",
    );
    expect(pluginNeedsAuthServers(oauthEntry)).toHaveLength(1);
    expect(pluginOAuthServers(oauthEntry)).toEqual([
      {
        name: "dice",
        state: "needs-auth",
        hasGrant: false,
        problem: "Sign in required in Settings → Plugins.",
      },
      {
        name: "coin",
        state: "connected",
        hasGrant: true,
      },
    ]);

    const reconnectEntry = mcpEntry({
      mcpServers: [
        {
          name: "dice",
          status: "needs-auth",
          problem: "Additional permissions required.",
          hasGrant: true,
          oauth: "needs-auth",
        },
        { name: "coin", status: "off", oauth: "signed-out" },
      ],
      problems: [],
    });
    expect(formatMcpServerSummary(reconnectEntry)).toBe(
      "MCP servers: dice (reconnect required), coin",
    );
    expect(pluginOAuthServers(reconnectEntry)).toEqual([
      {
        name: "dice",
        state: "needs-auth",
        hasGrant: true,
        problem: "Additional permissions required.",
      },
      {
        name: "coin",
        state: "signed-out",
        hasGrant: false,
      },
    ]);
  });
});

describe("pluginOverview and pluginDetailView", () => {
  const recorded = github();

  it("aggregates installed plugins sorted by name with prioritized health status", () => {
    const groups = environmentGroups(
      environments,
      new Map<EnvironmentId, PluginListState>([
        [
          laptop,
          loaded(
            entry("joke", { enabledProjectIds: [ProjectId.make("p1")] }),
            entry("linear", {
              runtime: {
                mcpServers: [
                  {
                    name: "linear",
                    status: "needs-auth",
                    problem: "Sign in required.",
                    hasGrant: false,
                    oauth: "needs-auth",
                  },
                ],
                problems: [],
              },
            }),
          ),
        ],
        [server, loaded(entry("joke", { source: recorded }))],
      ]),
    );

    const overview = pluginOverview(groups, []);
    expect(overview.items.map((item) => [item.name, item.status])).toEqual([
      ["joke", { kind: "on", label: "On in 1 project" }],
      ["linear", { kind: "needs-auth", label: "Sign in required" }],
    ]);
    expect(overview.items[0]!.installedEnvironments.map((e) => e.environment.label)).toEqual([
      "Laptop",
      "Server",
    ]);
    expect(overview.pendingEnvironments.map((g) => g.environment.label)).toEqual(["Sandbox"]);
  });

  it("keeps detail view intact with donor install info when switching to an environment without the plugin", () => {
    const allGroups = environmentGroups(
      environments.slice(0, 2),
      new Map<EnvironmentId, PluginListState>([
        [laptop, loaded(entry("joke", { source: recorded }))],
        [server, loaded()],
      ]),
    );
    const serverOnly = allGroups.filter((group) => group.environment.environmentId === server);
    const detail = pluginDetailView(serverOnly, "joke", [], allGroups);
    expect(detail.entry?.name).toBe("joke");
    expect(detail.installed).toEqual([]);
    expect(detail.missing).toHaveLength(1);
    expect(detail.missing[0]!.environment.label).toBe("Server");
    expect(detail.missing[0]!.install.kind).toBe("github");
  });
});
