import {
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type McpServerConfig,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import { describe, expect, it } from "vite-plus/test";

import {
  agentMcpExclusions,
  agentSkillSectionHint,
  collectSkillProviders,
  collectSkillRows,
  filterSkillRows,
  filterSkillRowsByProvider,
  groupAgentSkillRows,
  groupUserSkillRows,
  matchesMcpEntry,
  listMcpServerRows,
  mcpServerEnabledPatch,
  projectOverridePatch,
  skillsDisabledPatch,
  skillSupportsDisabling,
  validateToolsSearch,
} from "./toolsSettings.logic";

describe("validateToolsSearch", () => {
  it("keeps only a known tab and plugin name", () => {
    expect(validateToolsSearch({ tab: "mcp", server: "github" })).toEqual({ tab: "mcp" });
    expect(validateToolsSearch({ tab: "skills" })).toEqual({ tab: "skills" });
    expect(validateToolsSearch({ tab: "plugins", plugin: " linear " })).toEqual({
      tab: "plugins",
      plugin: "linear",
    });
    expect(validateToolsSearch({ tab: "other", plugin: "  " })).toEqual({});
  });

  it("keeps detail params only with known values and their owning selection", () => {
    expect(
      validateToolsSearch({
        installPlugin: "1",
        mcp: " github ",
        mcpScope: "project",
        mcpMode: "inspect",
        skill: "review",
        skillPath: "/repo/.claude/skills/review/SKILL.md",
      }),
    ).toEqual({
      installPlugin: "1",
      mcp: "github",
      mcpScope: "project",
      mcpMode: "inspect",
      skill: "review",
      skillPath: "/repo/.claude/skills/review/SKILL.md",
    });
    expect(
      validateToolsSearch({
        installPlugin: "true",
        mcpScope: "project",
        mcpMode: "edit",
        skillPath: "/x",
      }),
    ).toEqual({});
    expect(validateToolsSearch({ mcp: "new", mcpScope: "global", mcpMode: "delete" })).toEqual({
      mcp: "new",
    });
  });
});

const provider = (
  instanceId: string,
  skills: ServerProvider["skills"],
  extra: Partial<ServerProvider> = {},
): ServerProvider =>
  ({
    instanceId: ProviderInstanceId.make(instanceId),
    driver: ProviderDriverKind.make(instanceId),
    enabled: true,
    skills,
    ...extra,
  }) as ServerProvider;

describe("collectSkillRows", () => {
  const codexSkills: ServerProvider["skills"] = [
    {
      name: "frontend-design",
      path: "/home/me/.agents/skills/frontend-design/SKILL.md",
      scope: "user",
      enabled: true,
    },
    {
      name: "test-t3-app",
      path: "/work/t3/.agents/skills/test-t3-app/SKILL.md",
      scope: "repo",
      enabled: true,
    },
    // A repository folder that happens to be called `plugins`.
    {
      name: "release",
      path: "/work/t3/packages/plugins/.agents/skills/release/SKILL.md",
      scope: "repo",
      enabled: true,
    },
    // A plugin skill the provider reports with no scope.
    {
      name: "docs",
      path: "/home/me/.claude/plugins/cache/acme/docs/skills/docs/SKILL.md",
      description: "Write the docs",
      enabled: true,
    },
  ];
  const providers = [
    provider("claudeAgent", [
      {
        name: "frontend-design",
        path: "/home/me/.claude/skills/frontend-design/SKILL.md",
        scope: "user",
        enabled: true,
      },
    ]),
    // Codex was launched in /work/other, whose repository skills it lists
    // until a scan of the picked checkout arrives.
    provider(
      "codex",
      [
        ...codexSkills.filter((skill) => skill.scope !== "repo"),
        {
          name: "launch-folder-skill",
          path: "/work/other/.agents/skills/launch-folder-skill/SKILL.md",
          scope: "repo",
          enabled: true,
        },
      ],
      {
        workspaceSnapshots: [
          {
            cwd: "/work/t3",
            checkedAt: "2026-10-10T00:00:00.000Z",
            slashCommands: [],
            skills: codexSkills,
          },
        ],
      },
    ),
    provider("cursor", [], { enabled: false }),
  ];

  it("merges one skill across providers and folders, grouped by its most specific location", () => {
    expect(
      collectSkillRows(providers, "/work/t3").map((row) => [
        row.name,
        row.group,
        row.paths.length,
        row.providers.length,
      ]),
    ).toEqual([
      ["release", "project", 1, 1],
      ["test-t3-app", "project", 1, 1],
      ["frontend-design", "personal", 2, 2],
      ["docs", "plugin", 1, 1],
    ]);
  });

  it("shows project skills only from a scan of the picked checkout", () => {
    expect(collectSkillRows(providers, null).map((row) => row.name)).toEqual([
      "frontend-design",
      "docs",
    ]);
    expect(collectSkillRows(providers, "/work/elsewhere").map((row) => row.name)).toEqual([
      "frontend-design",
      "docs",
    ]);
  });

  it("shows a skill as switched off by the provider only when every provider has it off", () => {
    const skill = (enabled: boolean) => ({
      name: "grill-me",
      path: "/home/me/.agents/skills/grill-me/SKILL.md",
      scope: "user",
      enabled,
    });
    expect(
      collectSkillRows([provider("a", [skill(false)]), provider("b", [skill(true)])], null)[0]
        ?.disabledByProvider,
    ).toBe(false);
    expect(collectSkillRows([provider("a", [skill(false)])], null)[0]?.disabledByProvider).toBe(
      true,
    );
  });

  it("groups user skills by source and agent-owned skills by agent", () => {
    const rows = collectSkillRows(providers, "/work/t3");
    expect(groupUserSkillRows(rows).map(({ group, rows }) => [group, rows.length])).toEqual([
      ["project", 2],
      ["personal", 1],
    ]);
    expect(
      groupAgentSkillRows(rows).map((section) => [
        section.provider.instanceId,
        section.rows.map((row) => row.name),
        section.hasPlugin,
        section.hasBuiltIn,
        section.supportsDisabling,
        agentSkillSectionHint(section),
      ]),
    ).toEqual([
      [ProviderInstanceId.make("codex"), ["docs"], true, false, true, "From agent plugins"],
    ]);
    expect(filterSkillRows(rows, " DOCS ").map((row) => row.name)).toEqual(["docs"]);
    expect(filterSkillRows(rows, "write the").map((row) => row.name)).toEqual(["docs"]);
    expect(filterSkillRows(rows, "  ")).toBe(rows);
  });

  it("separates built-in and plugin agent sections and labels unmanaged agents", () => {
    const codex = {
      ...provider("codex", [
        {
          name: "skill-creator",
          path: "/opt/codex/skills/skill-creator/SKILL.md",
          scope: "system",
          enabled: true,
        },
        {
          name: "codex-plugin-skill",
          path: "/home/me/.codex/plugins/acme/SKILL.md",
          enabled: true,
        },
      ]),
      displayName: "Codex",
    };
    const antigravity = {
      ...provider("antigravity", [
        {
          name: "agy-guide",
          path: "/opt/agy/builtin/skills/agy-guide/SKILL.md",
          scope: "system",
          enabled: true,
        },
      ]),
      driver: ProviderDriverKind.make("antigravity"),
      displayName: "Antigravity",
    };
    const rows = collectSkillRows([codex, antigravity], null);

    expect(
      groupAgentSkillRows(rows).map((section) => ({
        agent: section.provider.displayName,
        names: section.rows.map((row) => row.name),
        supportsDisabling: section.supportsDisabling,
        hint: agentSkillSectionHint(section),
      })),
    ).toEqual([
      {
        agent: "Antigravity",
        names: ["agy-guide"],
        supportsDisabling: false,
        hint: "Built in · Managed in Antigravity",
      },
      {
        agent: "Codex",
        names: ["codex-plugin-skill", "skill-creator"],
        supportsDisabling: true,
        hint: "Built in & plugins",
      },
    ]);
    expect(
      groupAgentSkillRows(rows, ProviderInstanceId.make("codex")).map(
        (section) => section.provider.displayName,
      ),
    ).toEqual(["Codex"]);
  });

  it("classifies Claude's account-synced anthropic-skills under Claude skills, not Personal skills", () => {
    const claude = {
      ...provider("claude", [
        {
          name: "anthropic-skills:pdf",
          path: "/home/me/.claude/skills/synced/bucket-1/pdf/SKILL.md",
          scope: "user",
          enabled: true,
        },
        {
          name: "council",
          path: "/home/me/.agents/skills/council/SKILL.md",
          scope: "user",
          enabled: true,
        },
      ]),
      driver: ProviderDriverKind.make("claudeAgent"),
      displayName: "Claude",
    };
    const rows = collectSkillRows([claude], null);

    expect(
      groupUserSkillRows(rows).map(({ group, rows: groupRows }) => [
        group,
        groupRows.map((row) => row.name),
      ]),
    ).toEqual([["personal", ["council"]]]);
    expect(
      groupAgentSkillRows(rows).map((section) => ({
        agent: section.provider.displayName,
        names: section.rows.map((row) => row.name),
        hint: agentSkillSectionHint(section),
      })),
    ).toEqual([
      {
        agent: "Claude",
        names: ["anthropic-skills:pdf"],
        hint: "Built in",
      },
    ]);
  });

  it("filters skills by provider and checks which rows support disabling", () => {
    const codexOnly = provider("codex", [
      {
        name: "sol-loop",
        path: "/home/me/.codex/skills/sol-loop/SKILL.md",
        scope: "user",
        enabled: true,
      },
    ]);
    const antigravityOnly = {
      ...provider("antigravity", [
        {
          name: "agy-guide",
          path: "/home/me/.agy/skills/agy-guide/SKILL.md",
          scope: "user",
          enabled: true,
        },
      ]),
      driver: ProviderDriverKind.make("antigravity"),
      displayName: "Antigravity",
    };
    const rows = collectSkillRows([codexOnly, antigravityOnly], null);

    expect(collectSkillProviders(rows).map((entry) => entry.instanceId)).toEqual([
      ProviderInstanceId.make("antigravity"),
      ProviderInstanceId.make("codex"),
    ]);
    expect(
      filterSkillRowsByProvider(rows, ProviderInstanceId.make("codex")).map((row) => row.name),
    ).toEqual(["sol-loop"]);
    expect(rows.map((row) => [row.name, skillSupportsDisabling(row)])).toEqual([
      ["agy-guide", false],
      ["sol-loop", true],
    ]);
  });
});

describe("listMcpServerRows", () => {
  const linear: McpServerConfig = {
    enabled: true,
    transport: { type: "http", url: "https://mcp.linear.app/mcp", headers: [] },
  };

  it("marks project servers, replacements and switched inherited servers", () => {
    const rows = listMcpServerRows({
      environment: { linear, sentry: linear },
      project: {
        linear: { enabled: true, transport: linear.transport },
        sentry: { enabled: false },
        gone: { enabled: false },
      },
    });
    expect(
      rows.map((row) => [row.name, row.origin, row.replacesEnvironment, row.config.enabled]),
    ).toEqual([
      ["linear", "project", true, true],
      ["sentry", "project-switch", false, false],
    ]);
  });
});

describe("tools settings patches", () => {
  const projectId = ProjectId.make("project-a");
  const linear: McpServerConfig = {
    enabled: true,
    transport: { type: "http", url: "https://mcp.linear.app/mcp", headers: [] },
  };
  const playwright: McpServerConfig = {
    enabled: true,
    transport: { type: "stdio", command: "npx", args: ["@playwright/mcp"], env: [] },
  };
  const apply = (settings: ServerSettings, patch: Parameters<typeof applyServerSettingsPatch>[1]) =>
    applyServerSettingsPatch(settings, patch);

  it("replaces one key of a project's entry and removes the entry once it is empty", () => {
    const settings = {
      ...DEFAULT_SERVER_SETTINGS,
      projectSettingsOverrides: {
        [projectId]: {
          disabledSkills: { review: true },
          mcpServers: { linear: { enabled: false } },
        },
      },
    } satisfies ServerSettings;
    expect(projectOverridePatch(settings, projectId, "mcpServers", {})).toEqual({
      projectSettingsOverrides: { [projectId]: { disabledSkills: { review: true } } },
    });
    const cleared = apply(settings, projectOverridePatch(settings, projectId, "mcpServers", {}));
    expect(projectOverridePatch(cleared, projectId, "disabledSkills", {})).toEqual({
      projectSettingsOverrides: { [projectId]: null },
    });
  });

  it("switches skills for the environment, sorted and case-insensitive", () => {
    const settings = { ...DEFAULT_SERVER_SETTINGS, disabledSkills: ["Review"] };
    expect(skillsDisabledPatch(settings, null, ["zeta", "alpha"], true)).toEqual({
      disabledSkills: ["Review", "alpha", "zeta"],
    });
    expect(skillsDisabledPatch(settings, null, ["review"], false)).toEqual({ disabledSkills: [] });
  });

  it("turns an inherited skill back on for a project whatever its case, and resets it", () => {
    const settings = {
      ...DEFAULT_SERVER_SETTINGS,
      disabledSkills: ["Grill-Me"],
      projectSettingsOverrides: { [projectId]: { disabledSkills: { "GRILL-ME": true } } },
    } satisfies ServerSettings;
    const on = apply(settings, skillsDisabledPatch(settings, projectId, ["grill-me"], false));
    expect(on.projectSettingsOverrides[projectId]?.disabledSkills).toEqual({ "Grill-Me": false });
    expect(resolveProjectSettings(on, projectId).settings.disabledSkills).toEqual([]);
    // Matching the environment again drops the switch, and with it the entry.
    const reset = apply(on, skillsDisabledPatch(on, projectId, ["grill-me"], true));
    expect(reset.projectSettingsOverrides[projectId]).toBeUndefined();
  });

  it("switches a skill named __proto__ like any other", () => {
    const settings = { ...DEFAULT_SERVER_SETTINGS, disabledSkills: [] } satisfies ServerSettings;
    const next = apply(settings, skillsDisabledPatch(settings, projectId, ["__proto__"], true));
    expect(resolveProjectSettings(next, projectId).settings.disabledSkills).toEqual(["__proto__"]);
  });

  it("switches an environment server in place", () => {
    const settings = { ...DEFAULT_SERVER_SETTINGS, mcpServers: { linear } };
    expect(mcpServerEnabledPatch(settings, null, "linear", false)).toEqual({
      mcpServers: { linear: { ...linear, enabled: false } },
    });
  });

  it("switches an inherited server for a project and drops the switch when it matches", () => {
    const settings = {
      ...DEFAULT_SERVER_SETTINGS,
      mcpServers: { linear },
    } satisfies ServerSettings;
    const off = apply(settings, mcpServerEnabledPatch(settings, projectId, "linear", false)!);
    expect(off.projectSettingsOverrides[projectId]?.mcpServers).toEqual({
      linear: { enabled: false },
    });
    expect(resolveProjectSettings(off, projectId).settings.mcpServers).toEqual({
      linear: { ...linear, enabled: false },
    });
    const reset = apply(off, mcpServerEnabledPatch(off, projectId, "linear", true)!);
    expect(reset.projectSettingsOverrides[projectId]).toBeUndefined();
  });

  it("keeps a project's own server definition when switching it", () => {
    const settings = {
      ...DEFAULT_SERVER_SETTINGS,
      projectSettingsOverrides: { [projectId]: { mcpServers: { playwright } } },
    } satisfies ServerSettings;
    expect(mcpServerEnabledPatch(settings, projectId, "playwright", false)).toEqual({
      projectSettingsOverrides: {
        [projectId]: { mcpServers: { playwright: { ...playwright, enabled: false } } },
      },
    });
  });

  it("refuses a server only Object's prototype has", () => {
    expect(
      mcpServerEnabledPatch(DEFAULT_SERVER_SETTINGS, projectId, "constructor", false),
    ).toBeNull();
    expect(mcpServerEnabledPatch(DEFAULT_SERVER_SETTINGS, null, "constructor", false)).toBeNull();
    expect(
      mcpServerEnabledPatch(DEFAULT_SERVER_SETTINGS, projectId, "__proto__", false),
    ).toBeNull();
  });
});

it("rejects stale edits after deletion, replacement, or a switch to an inherited server", () => {
  const original: McpServerConfig = {
    enabled: true,
    transport: { type: "http", url: "https://example.org/mcp", headers: [] },
  };
  expect(matchesMcpEntry({ ...original }, original)).toBe(true);
  expect(matchesMcpEntry(undefined, original)).toBe(false);
  expect(matchesMcpEntry({ enabled: true }, original)).toBe(false);
  expect(
    matchesMcpEntry(
      { enabled: true, transport: { type: "http", url: "https://example.com/mcp", headers: [] } },
      original,
    ),
  ).toBe(false);
});

it("keeps an unlisted server recoverable and excludes Fide-owned names", () => {
  expect(
    agentMcpExclusions({
      ...DEFAULT_SERVER_SETTINGS,
      disabledAgentMcpServers: ["unlisted", "owned"],
      mcpServers: {
        owned: { enabled: true, transport: { type: "stdio", command: "echo", args: [], env: [] } },
      },
    }),
  ).toEqual(["unlisted"]);
});
