import type {
  FideBuiltinToolDisplayGroupId,
  FideBuiltinToolGroupId,
  FideBuiltinToolGroupInfo,
  FideBuiltinToolsConfig,
  FideBuiltinToolsPolicyLayer,
  ProjectId,
  ProjectSettingsOverrides,
  ServerSettings,
  ServerSettingsPatch,
} from "@t3tools/contracts";

/** The built-in Fide MCP server is on until someone switches it off. */
const DEFAULT_SERVER_ENABLED = true;

/** Cross-project access is on until someone restricts it. */
const DEFAULT_RESTRICT_TO_PROJECT = false;

const EMPTY_LAYER: FideBuiltinToolsPolicyLayer = {};

const layerAt = (
  config: FideBuiltinToolsConfig,
  projectId: ProjectId | null,
): FideBuiltinToolsPolicyLayer =>
  projectId === null ? config.environment : (config.projects[projectId] ?? EMPTY_LAYER);

/** A server that runs Fide, as opposed to a stock T3 Code server that has no built-in tool policy. */
export const shouldShowBuiltInTools = (environment: {
  readonly serverConfig?:
    | { readonly environment: { readonly capabilities: { readonly fideServer?: boolean } } }
    | null
    | undefined;
}): boolean => environment.serverConfig?.environment.capabilities.fideServer === true;

/** The environment has no layer above it, so only a project can override. */
export function resolveServerEnabled(
  config: FideBuiltinToolsConfig,
  projectId: ProjectId | null,
): { readonly enabled: boolean; readonly isOverridden: boolean } {
  const inherited = config.environment.enabled ?? DEFAULT_SERVER_ENABLED;
  const own = projectId === null ? undefined : layerAt(config, projectId).enabled;
  return own === undefined
    ? { enabled: inherited, isOverridden: false }
    : { enabled: own, isOverridden: true };
}

/** The environment has no layer above it, so only a project can override. */
export function resolveRestrictToProject(
  config: FideBuiltinToolsConfig,
  projectId: ProjectId | null,
): { readonly value: boolean; readonly isOverridden: boolean } {
  const inherited = config.environment.restrictToProject ?? DEFAULT_RESTRICT_TO_PROJECT;
  const own = projectId === null ? undefined : layerAt(config, projectId).restrictToProject;
  return own === undefined
    ? { value: inherited, isOverridden: false }
    : { value: own, isOverridden: true };
}

/** A project's list replaces the environment's whole list; a group differs when the two disagree on it. */
export function resolveGroupEnabled(
  config: FideBuiltinToolsConfig,
  projectId: ProjectId | null,
  groupId: FideBuiltinToolGroupId,
): { readonly enabled: boolean; readonly isOverridden: boolean } {
  const inherited = config.environment.disabledGroups ?? [];
  const own = projectId === null ? undefined : layerAt(config, projectId).disabledGroups;
  if (own === undefined) return { enabled: !inherited.includes(groupId), isOverridden: false };
  return {
    enabled: !own.includes(groupId),
    isOverridden: own.includes(groupId) !== inherited.includes(groupId),
  };
}

/** A group the server denies whenever the thread is limited to its project, whatever its switch says. */
export const isGroupLockedByRestriction = (
  group: Pick<FideBuiltinToolGroupInfo, "lockedWhenProjectScoped">,
  restrictToProject: boolean,
): boolean => group.lockedWhenProjectScoped === true && restrictToProject;

const sortedStrings = <T extends string>(items: Iterable<T>): ReadonlyArray<T> =>
  [...new Set(items)].toSorted();

const sameStrings = <T extends string>(a: ReadonlyArray<T>, b: ReadonlyArray<T>) => {
  const left = sortedStrings(a);
  const right = sortedStrings(b);
  return left.length === right.length && left.every((id, index) => id === right[index]);
};

/** The list to save for one switch, built on what this scope currently resolves to. */
export function buildGroupTogglePatch(
  config: FideBuiltinToolsConfig,
  projectId: ProjectId | null,
  groupId: FideBuiltinToolGroupId,
  nextEnabled: boolean,
): { readonly disabledGroups: ReadonlyArray<FideBuiltinToolGroupId> } {
  const current =
    layerAt(config, projectId).disabledGroups ?? config.environment.disabledGroups ?? [];
  const without = current.filter((id) => id !== groupId);
  return { disabledGroups: sortedStrings(nextEnabled ? without : [...without, groupId]) };
}

/**
 * Puts one group back to the environment's setting inside a project's list. `null` clears the
 * list once nothing differs, so the project inherits again.
 */
export function buildGroupResetPatch(
  config: FideBuiltinToolsConfig,
  projectId: ProjectId,
  groupId: FideBuiltinToolGroupId,
): { readonly disabledGroups: ReadonlyArray<FideBuiltinToolGroupId> | null } {
  const own = layerAt(config, projectId).disabledGroups;
  if (own === undefined) return { disabledGroups: null };
  const inherited = config.environment.disabledGroups ?? [];
  const without = own.filter((id) => id !== groupId);
  const next = inherited.includes(groupId) ? [...without, groupId] : without;
  return { disabledGroups: sameStrings(next, inherited) ? null : sortedStrings(next) };
}

/** A project's disabled-tools list replaces the environment's; a tool differs when the two disagree. */
export function resolveToolEnabled(
  config: FideBuiltinToolsConfig,
  projectId: ProjectId | null,
  toolName: string,
): { readonly enabled: boolean; readonly isOverridden: boolean } {
  const inherited = config.environment.disabledTools ?? [];
  const own = projectId === null ? undefined : layerAt(config, projectId).disabledTools;
  if (own === undefined) return { enabled: !inherited.includes(toolName), isOverridden: false };
  return {
    enabled: !own.includes(toolName),
    isOverridden: own.includes(toolName) !== inherited.includes(toolName),
  };
}

/** The `disabledTools` list to save for one per-tool switch, built on what this scope resolves to. */
export function buildToolTogglePatch(
  config: FideBuiltinToolsConfig,
  projectId: ProjectId | null,
  toolName: string,
  nextEnabled: boolean,
): { readonly disabledTools: ReadonlyArray<string> } {
  const current =
    layerAt(config, projectId).disabledTools ?? config.environment.disabledTools ?? [];
  const without = current.filter((name) => name !== toolName);
  return { disabledTools: sortedStrings(nextEnabled ? without : [...without, toolName]) };
}

/** Puts one tool back to the environment's setting; clears the list once nothing differs. */
export function buildToolResetPatch(
  config: FideBuiltinToolsConfig,
  projectId: ProjectId,
  toolName: string,
): { readonly disabledTools: ReadonlyArray<string> | null } {
  const own = layerAt(config, projectId).disabledTools;
  if (own === undefined) return { disabledTools: null };
  const inherited = config.environment.disabledTools ?? [];
  const without = own.filter((name) => name !== toolName);
  const next = inherited.includes(toolName) ? [...without, toolName] : without;
  return { disabledTools: sameStrings(next, inherited) ? null : sortedStrings(next) };
}

/** Upstream settings that already have project overrides; the policy file only holds the new groups. */
export type BuiltInCapabilityKey = "enableAgentBrowserAccess" | "enableAgentDeviceAccess";

type CapabilitySettings = Pick<ServerSettings, BuiltInCapabilityKey | "projectSettingsOverrides">;

export function resolveCapability(
  settings: CapabilitySettings,
  projectId: ProjectId | null,
  key: BuiltInCapabilityKey,
): { readonly enabled: boolean; readonly isOverridden: boolean } {
  const own = projectId === null ? undefined : settings.projectSettingsOverrides[projectId]?.[key];
  return own === undefined
    ? { enabled: settings[key], isOverridden: false }
    : { enabled: own, isOverridden: true };
}

/** A project patch replaces the project's whole entry, so it is built from the current one. */
function projectCapabilityPatch(
  settings: CapabilitySettings,
  projectId: ProjectId,
  key: BuiltInCapabilityKey,
  enabled: boolean | null,
): ServerSettingsPatch {
  const { [key]: _previous, ...rest }: ProjectSettingsOverrides =
    settings.projectSettingsOverrides[projectId] ?? {};
  const next = enabled === null ? rest : { ...rest, [key]: enabled };
  return {
    projectSettingsOverrides: { [projectId]: Object.keys(next).length === 0 ? null : next },
  };
}

export const buildCapabilityPatch = (
  settings: CapabilitySettings,
  projectId: ProjectId | null,
  key: BuiltInCapabilityKey,
  enabled: boolean,
): ServerSettingsPatch =>
  projectId === null
    ? { [key]: enabled }
    : projectCapabilityPatch(settings, projectId, key, enabled);

export const buildCapabilityResetPatch = (
  settings: CapabilitySettings,
  projectId: ProjectId,
  key: BuiltInCapabilityKey,
): ServerSettingsPatch => projectCapabilityPatch(settings, projectId, key, null);

export interface ProjectSummary {
  readonly id: ProjectId;
  readonly name: string;
}

function isDisplayGroupOverridden(
  config: FideBuiltinToolsConfig,
  settings: CapabilitySettings | undefined,
  projectId: ProjectId,
  groupId: FideBuiltinToolDisplayGroupId,
): boolean {
  if (groupId === "browser") {
    return settings !== undefined
      ? resolveCapability(settings, projectId, "enableAgentBrowserAccess").isOverridden
      : false;
  }
  if (groupId === "device") {
    return settings !== undefined
      ? resolveCapability(settings, projectId, "enableAgentDeviceAccess").isOverridden
      : false;
  }
  return resolveGroupEnabled(config, projectId, groupId).isOverridden;
}

/** Total switches (server, cross-project access, groups, individual tools) where a project differs from environment defaults. */
export function countProjectOverrides(
  config: FideBuiltinToolsConfig,
  settings: CapabilitySettings | undefined,
  groups: ReadonlyArray<Pick<FideBuiltinToolGroupInfo, "id" | "tools">>,
  projectId: ProjectId,
): number {
  let count =
    (resolveServerEnabled(config, projectId).isOverridden ? 1 : 0) +
    (resolveRestrictToProject(config, projectId).isOverridden ? 1 : 0);
  for (const group of groups) {
    if (isDisplayGroupOverridden(config, settings, projectId, group.id)) count += 1;
    for (const toolName of group.tools) {
      if (resolveToolEnabled(config, projectId, toolName).isOverridden) count += 1;
    }
  }
  return count;
}

/** Projects on an environment that override cross-project access on the built-in Fide MCP server. */
export function projectsOverridingRestrictToProject(
  config: FideBuiltinToolsConfig,
  projects: ReadonlyArray<ProjectSummary>,
): ReadonlyArray<ProjectSummary> {
  return projects
    .filter((project) => resolveRestrictToProject(config, project.id).isOverridden)
    .toSorted((a, b) => a.name.localeCompare(b.name));
}

/** Projects on an environment that override any switch on the built-in Fide MCP server. */
export function projectsOverridingFideServer(
  config: FideBuiltinToolsConfig,
  settings: CapabilitySettings | undefined,
  groups: ReadonlyArray<Pick<FideBuiltinToolGroupInfo, "id" | "tools">>,
  projects: ReadonlyArray<ProjectSummary>,
): ReadonlyArray<ProjectSummary> {
  return projects
    .filter((project) => countProjectOverrides(config, settings, groups, project.id) > 0)
    .toSorted((a, b) => a.name.localeCompare(b.name));
}

/** Projects on an environment that override one built-in tool group (including browser/device). */
export function projectsOverridingGroup(
  config: FideBuiltinToolsConfig,
  settings: CapabilitySettings | undefined,
  groupId: FideBuiltinToolDisplayGroupId,
  projects: ReadonlyArray<ProjectSummary>,
): ReadonlyArray<ProjectSummary> {
  return projects
    .filter((project) => isDisplayGroupOverridden(config, settings, project.id, groupId))
    .toSorted((a, b) => a.name.localeCompare(b.name));
}

/** Projects on an environment that override one individual built-in tool. */
export function projectsOverridingTool(
  config: FideBuiltinToolsConfig,
  toolName: string,
  projects: ReadonlyArray<ProjectSummary>,
): ReadonlyArray<ProjectSummary> {
  return projects
    .filter((project) => resolveToolEnabled(config, project.id, toolName).isOverridden)
    .toSorted((a, b) => a.name.localeCompare(b.name));
}

/** Format a compact label and tooltip naming the projects that override a setting. */
export function formatProjectOverrideSummary(projects: ReadonlyArray<ProjectSummary>): {
  readonly label: string;
  readonly tooltip: string;
} {
  const names = projects.map((project) => project.name);
  const label =
    projects.length === 1 ? `Overridden in ${names[0]}` : `${projects.length} projects override`;
  const tooltip = `Overridden in: ${names.join(", ")}`;
  return { label, tooltip };
}
