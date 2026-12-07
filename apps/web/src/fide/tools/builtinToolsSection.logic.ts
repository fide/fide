import type {
  FideBuiltinToolGroupId,
  FideBuiltinToolGroupInfo,
  FideBuiltinToolsConfig,
  FideBuiltinToolsPolicyLayer,
  ProjectId,
  ProjectSettingsOverrides,
  ServerSettings,
  ServerSettingsPatch,
} from "@t3tools/contracts";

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

const sortedGroups = (groups: Iterable<FideBuiltinToolGroupId>) => [...new Set(groups)].toSorted();

const sameGroups = (
  a: ReadonlyArray<FideBuiltinToolGroupId>,
  b: ReadonlyArray<FideBuiltinToolGroupId>,
) => {
  const left = sortedGroups(a);
  const right = sortedGroups(b);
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
  return { disabledGroups: sortedGroups(nextEnabled ? without : [...without, groupId]) };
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
  return { disabledGroups: sameGroups(next, inherited) ? null : sortedGroups(next) };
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
