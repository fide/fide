import {
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  type FideBuiltinToolsConfig,
  type ServerSettings,
} from "@t3tools/contracts";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import { describe, expect, it } from "vite-plus/test";

import {
  buildCapabilityPatch,
  buildCapabilityResetPatch,
  buildGroupResetPatch,
  buildGroupTogglePatch,
  buildToolResetPatch,
  buildToolTogglePatch,
  countProjectOverrides,
  formatProjectOverrideSummary,
  isGroupLockedByRestriction,
  projectsOverridingFideServer,
  projectsOverridingGroup,
  projectsOverridingRestrictToProject,
  projectsOverridingTool,
  resolveCapability,
  resolveGroupEnabled,
  resolveRestrictToProject,
  resolveServerEnabled,
  resolveToolEnabled,
  shouldShowBuiltInTools,
} from "./builtinToolsSection.logic";

const projectA = ProjectId.make("project-a");
const projectB = ProjectId.make("project-b");

const config = (
  environment: FideBuiltinToolsConfig["environment"] = {},
  projects: FideBuiltinToolsConfig["projects"] = {},
): FideBuiltinToolsConfig => ({ environment, projects });

describe("shouldShowBuiltInTools", () => {
  const withCapabilities = (capabilities: { readonly fideServer?: boolean }) => ({
    serverConfig: { environment: { capabilities } },
  });

  it("shows only for a server that reports itself as Fide's", () => {
    expect(shouldShowBuiltInTools(withCapabilities({ fideServer: true }))).toBe(true);
    expect(shouldShowBuiltInTools(withCapabilities({ fideServer: false }))).toBe(false);
    expect(shouldShowBuiltInTools(withCapabilities({}))).toBe(false);
  });

  it("hides until the server config arrives", () => {
    expect(shouldShowBuiltInTools({ serverConfig: null })).toBe(false);
    expect(shouldShowBuiltInTools({})).toBe(false);
  });
});

describe("resolveRestrictToProject", () => {
  it("leaves cross-project access on by default", () => {
    expect(resolveRestrictToProject(config(), null)).toEqual({ value: false, isOverridden: false });
    expect(resolveRestrictToProject(config(), projectA)).toEqual({
      value: false,
      isOverridden: false,
    });
  });

  it("reads the environment default at environment scope", () => {
    expect(resolveRestrictToProject(config({ restrictToProject: true }), null)).toEqual({
      value: true,
      isOverridden: false,
    });
  });

  it("lets a project inherit the environment default", () => {
    expect(resolveRestrictToProject(config({ restrictToProject: true }), projectA)).toEqual({
      value: true,
      isOverridden: false,
    });
  });

  it("reports a project's own value as an override, either way", () => {
    expect(
      resolveRestrictToProject(
        config({ restrictToProject: true }, { [projectA]: { restrictToProject: false } }),
        projectA,
      ),
    ).toEqual({ value: false, isOverridden: true });
    expect(
      resolveRestrictToProject(config({}, { [projectA]: { restrictToProject: true } }), projectA),
    ).toEqual({ value: true, isOverridden: true });
  });

  it("keeps one project's override away from other projects and the environment", () => {
    const policy = config({}, { [projectA]: { restrictToProject: true } });
    expect(resolveRestrictToProject(policy, projectB).value).toBe(false);
    expect(resolveRestrictToProject(policy, null).value).toBe(false);
  });
});

describe("resolveGroupEnabled", () => {
  it("enables every group by default", () => {
    expect(resolveGroupEnabled(config(), null, "threads")).toEqual({
      enabled: true,
      isOverridden: false,
    });
    expect(resolveGroupEnabled(config(), projectA, "threads")).toEqual({
      enabled: true,
      isOverridden: false,
    });
  });

  it("reads the environment's list at environment scope and for inheriting projects", () => {
    const policy = config({ disabledGroups: ["schedules"] });
    expect(resolveGroupEnabled(policy, null, "schedules").enabled).toBe(false);
    expect(resolveGroupEnabled(policy, projectA, "schedules")).toEqual({
      enabled: false,
      isOverridden: false,
    });
    expect(resolveGroupEnabled(policy, projectA, "html").enabled).toBe(true);
  });

  it("uses a project's list in place of the environment's", () => {
    const policy = config(
      { disabledGroups: ["schedules"] },
      { [projectA]: { disabledGroups: [] } },
    );
    expect(resolveGroupEnabled(policy, projectA, "schedules")).toEqual({
      enabled: true,
      isOverridden: true,
    });
  });

  it("marks a group overridden only where the project differs from the environment", () => {
    const policy = config(
      { disabledGroups: ["schedules"] },
      { [projectA]: { disabledGroups: ["schedules", "html"] } },
    );
    expect(resolveGroupEnabled(policy, projectA, "schedules").isOverridden).toBe(false);
    expect(resolveGroupEnabled(policy, projectA, "html")).toEqual({
      enabled: false,
      isOverridden: true,
    });
    expect(resolveGroupEnabled(policy, projectA, "threads").isOverridden).toBe(false);
  });

  it("ignores project lists at environment scope", () => {
    const policy = config({}, { [projectA]: { disabledGroups: ["html"] } });
    expect(resolveGroupEnabled(policy, null, "html").enabled).toBe(true);
  });
});

describe("buildGroupTogglePatch", () => {
  it("adds a switched-off group to the environment's list", () => {
    expect(buildGroupTogglePatch(config(), null, "html", false)).toEqual({
      disabledGroups: ["html"],
    });
  });

  it("removes a switched-on group and keeps the rest sorted", () => {
    const policy = config({ disabledGroups: ["schedules", "html", "threads"] });
    expect(buildGroupTogglePatch(policy, null, "html", true)).toEqual({
      disabledGroups: ["schedules", "threads"],
    });
    expect(buildGroupTogglePatch(policy, null, "plugins", false)).toEqual({
      disabledGroups: ["html", "plugins", "schedules", "threads"],
    });
  });

  it("does not repeat a group already switched off", () => {
    const policy = config({ disabledGroups: ["html"] });
    expect(buildGroupTogglePatch(policy, null, "html", false)).toEqual({
      disabledGroups: ["html"],
    });
  });

  it("builds a project's list from the environment's when the project has none", () => {
    const policy = config({ disabledGroups: ["schedules"] });
    expect(buildGroupTogglePatch(policy, projectA, "html", false)).toEqual({
      disabledGroups: ["html", "schedules"],
    });
  });

  it("builds a project's list from its own list when it has one", () => {
    const policy = config(
      { disabledGroups: ["schedules"] },
      { [projectA]: { disabledGroups: ["html"] } },
    );
    expect(buildGroupTogglePatch(policy, projectA, "schedules", false)).toEqual({
      disabledGroups: ["html", "schedules"],
    });
    expect(buildGroupTogglePatch(policy, projectA, "html", true)).toEqual({ disabledGroups: [] });
  });
});

describe("buildGroupResetPatch", () => {
  it("clears a project's list that has nothing to reset", () => {
    expect(buildGroupResetPatch(config({ disabledGroups: ["html"] }), projectA, "html")).toEqual({
      disabledGroups: null,
    });
  });

  it("puts the group back to the environment's setting and keeps other differences", () => {
    const policy = config(
      { disabledGroups: ["schedules"] },
      { [projectA]: { disabledGroups: ["schedules", "html", "threads"] } },
    );
    expect(buildGroupResetPatch(policy, projectA, "html")).toEqual({
      disabledGroups: ["schedules", "threads"],
    });
  });

  it("restores a group the environment disables but the project enabled", () => {
    const policy = config(
      { disabledGroups: ["schedules"] },
      { [projectA]: { disabledGroups: ["html"] } },
    );
    expect(buildGroupResetPatch(policy, projectA, "schedules")).toEqual({
      disabledGroups: ["html", "schedules"],
    });
  });

  it("clears the list once it matches the environment's again", () => {
    const policy = config(
      { disabledGroups: ["schedules"] },
      { [projectA]: { disabledGroups: ["schedules", "html"] } },
    );
    expect(buildGroupResetPatch(policy, projectA, "html")).toEqual({ disabledGroups: null });
  });
});

describe("isGroupLockedByRestriction", () => {
  it("locks only a group marked for it, and only while restricted", () => {
    expect(isGroupLockedByRestriction({ lockedWhenProjectScoped: true }, true)).toBe(true);
    expect(isGroupLockedByRestriction({ lockedWhenProjectScoped: true }, false)).toBe(false);
    expect(isGroupLockedByRestriction({ lockedWhenProjectScoped: false }, true)).toBe(false);
    expect(isGroupLockedByRestriction({}, true)).toBe(false);
  });
});

describe("browser and device capabilities", () => {
  const settings = (overrides: Partial<ServerSettings> = {}): ServerSettings => ({
    ...DEFAULT_SERVER_SETTINGS,
    ...overrides,
  });

  it("reads the environment value, then a project's override", () => {
    const base = settings({ enableAgentBrowserAccess: true });
    expect(resolveCapability(base, null, "enableAgentBrowserAccess")).toEqual({
      enabled: true,
      isOverridden: false,
    });
    expect(resolveCapability(base, projectA, "enableAgentBrowserAccess")).toEqual({
      enabled: true,
      isOverridden: false,
    });
    const overridden = settings({
      enableAgentBrowserAccess: true,
      projectSettingsOverrides: { [projectA]: { enableAgentBrowserAccess: false } },
    });
    expect(resolveCapability(overridden, projectA, "enableAgentBrowserAccess")).toEqual({
      enabled: false,
      isOverridden: true,
    });
    expect(resolveCapability(overridden, null, "enableAgentBrowserAccess").enabled).toBe(true);
  });

  it("writes the environment key at environment scope", () => {
    expect(buildCapabilityPatch(settings(), null, "enableAgentDeviceAccess", true)).toEqual({
      enableAgentDeviceAccess: true,
    });
  });

  it("keeps a project's other overrides when it sets one", () => {
    const base = settings({
      projectSettingsOverrides: { [projectA]: { enableAgentDeviceAccess: true } },
    });
    const next = applyServerSettingsPatch(
      base,
      buildCapabilityPatch(base, projectA, "enableAgentBrowserAccess", false),
    );
    expect(next.projectSettingsOverrides[projectA]).toEqual({
      enableAgentDeviceAccess: true,
      enableAgentBrowserAccess: false,
    });
  });

  it("resets only the one key and drops an entry that became empty", () => {
    const both = settings({
      projectSettingsOverrides: {
        [projectA]: { enableAgentBrowserAccess: false, enableAgentDeviceAccess: true },
      },
    });
    const afterOne = applyServerSettingsPatch(
      both,
      buildCapabilityResetPatch(both, projectA, "enableAgentBrowserAccess"),
    );
    expect(afterOne.projectSettingsOverrides[projectA]).toEqual({ enableAgentDeviceAccess: true });

    const only = settings({
      projectSettingsOverrides: { [projectA]: { enableAgentBrowserAccess: false } },
    });
    expect(buildCapabilityResetPatch(only, projectA, "enableAgentBrowserAccess")).toEqual({
      projectSettingsOverrides: { [projectA]: null },
    });
  });
});

describe("resolveServerEnabled", () => {
  it("enables the built-in Fide server by default and inherits environment setting", () => {
    expect(resolveServerEnabled(config(), null)).toEqual({ enabled: true, isOverridden: false });
    expect(resolveServerEnabled(config({ enabled: false }), projectA)).toEqual({
      enabled: false,
      isOverridden: false,
    });
  });

  it("reports a project override of the master switch", () => {
    expect(
      resolveServerEnabled(config({ enabled: true }, { [projectA]: { enabled: false } }), projectA),
    ).toEqual({ enabled: false, isOverridden: true });
    expect(
      resolveServerEnabled(config({ enabled: false }, { [projectA]: { enabled: true } }), projectA),
    ).toEqual({ enabled: true, isOverridden: true });
  });
});

describe("per-tool toggles", () => {
  it("resolves inherited and project-overridden disabled tools", () => {
    const policy = config(
      { disabledTools: ["fide_thread_send"] },
      { [projectA]: { disabledTools: ["fide_thread_send", "fide_thread_read"] } },
    );
    expect(resolveToolEnabled(policy, null, "fide_thread_send")).toEqual({
      enabled: false,
      isOverridden: false,
    });
    expect(resolveToolEnabled(policy, projectA, "fide_thread_send")).toEqual({
      enabled: false,
      isOverridden: false,
    });
    expect(resolveToolEnabled(policy, projectA, "fide_thread_read")).toEqual({
      enabled: false,
      isOverridden: true,
    });
    expect(resolveToolEnabled(policy, projectB, "fide_thread_read")).toEqual({
      enabled: true,
      isOverridden: false,
    });
  });

  it("builds toggle and reset patches for disabledTools", () => {
    const policy = config({ disabledTools: ["fide_thread_send"] });
    expect(buildToolTogglePatch(policy, projectA, "fide_thread_read", false)).toEqual({
      disabledTools: ["fide_thread_read", "fide_thread_send"],
    });
    const overridden = config(
      { disabledTools: ["fide_thread_send"] },
      { [projectA]: { disabledTools: ["fide_thread_read", "fide_thread_send"] } },
    );
    expect(buildToolResetPatch(overridden, projectA, "fide_thread_read")).toEqual({
      disabledTools: null,
    });
  });
});

describe("override counts and cross-project summaries", () => {
  const groups = [
    { id: "threads" as const, tools: ["fide_thread_read", "fide_thread_send"] },
    { id: "browser" as const, tools: ["preview_open"] },
  ];
  const projects = [
    { id: projectB, name: "beta" },
    { id: projectA, name: "alpha" },
  ];

  it("counts server, cross-project access, group, capability, and per-tool overrides for a project", () => {
    const policy = config(
      { enabled: true, disabledGroups: [], disabledTools: [] },
      {
        [projectA]: {
          enabled: false,
          restrictToProject: true,
          disabledGroups: ["threads"],
          disabledTools: ["fide_thread_send"],
        },
      },
    );
    const settings: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      projectSettingsOverrides: { [projectA]: { enableAgentBrowserAccess: false } },
    };
    expect(countProjectOverrides(policy, settings, groups, projectA)).toBe(5);
    expect(countProjectOverrides(policy, settings, groups, projectB)).toBe(0);
  });

  it("finds overriding projects at server, cross-project, group, and tool granularity", () => {
    const policy = config(
      {},
      {
        [projectA]: {
          restrictToProject: true,
          disabledGroups: ["threads"],
          disabledTools: ["fide_thread_send"],
        },
        [projectB]: { disabledTools: ["fide_thread_send"] },
      },
    );
    const settings: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      projectSettingsOverrides: { [projectB]: { enableAgentBrowserAccess: false } },
    };

    expect(projectsOverridingFideServer(policy, settings, groups, projects)).toEqual([
      { id: projectA, name: "alpha" },
      { id: projectB, name: "beta" },
    ]);
    expect(projectsOverridingRestrictToProject(policy, projects)).toEqual([
      { id: projectA, name: "alpha" },
    ]);
    expect(projectsOverridingGroup(policy, settings, "threads", projects)).toEqual([
      { id: projectA, name: "alpha" },
    ]);
    expect(projectsOverridingGroup(policy, settings, "browser", projects)).toEqual([
      { id: projectB, name: "beta" },
    ]);
    expect(projectsOverridingTool(policy, "fide_thread_send", projects)).toEqual([
      { id: projectA, name: "alpha" },
      { id: projectB, name: "beta" },
    ]);
    expect(formatProjectOverrideSummary([{ id: projectA, name: "alpha" }])).toEqual({
      label: "Overridden in alpha",
      tooltip: "Overridden in: alpha",
    });
    expect(
      formatProjectOverrideSummary([
        { id: projectA, name: "alpha" },
        { id: projectB, name: "beta" },
      ]),
    ).toEqual({
      label: "2 projects override",
      tooltip: "Overridden in: alpha, beta",
    });
  });
});
