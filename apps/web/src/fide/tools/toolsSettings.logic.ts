import { isAgentMcpServerOff } from "@t3tools/shared/agentTools";
import {
  type McpServerConfig,
  type McpServerProjectOverride,
  type ProjectId,
  type ProjectSettingsOverrides,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerProviderSkill,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import { resolveProviderSkillSourceKind } from "@t3tools/client-runtime/providerSkills";
import { isSkillDisabled } from "@t3tools/shared/agentTools";

export type ToolsTab = "plugins" | "mcp" | "skills";

export type ToolsMcpScope = "env" | "project" | "native" | "builtin";
export type ToolsMcpMode = "edit" | "inspect" | "transfer";

/** An MCP server detail: `server` is a server name, or `"new"` to add one. */
export interface ToolsMcpSelection {
  readonly server: string;
  readonly scope?: ToolsMcpScope | undefined;
  readonly mode?: ToolsMcpMode | undefined;
}

/** A skill detail: `name` is a skill name, or `"new"` to create one. */
export interface ToolsSkillSelection {
  readonly name: string;
  readonly path?: string | undefined;
}

export interface ToolsSearch {
  tab?: ToolsTab | undefined;
  plugin?: string | undefined;
  installPlugin?: "1" | undefined;
  mcp?: string | undefined;
  mcpScope?: ToolsMcpScope | undefined;
  mcpMode?: ToolsMcpMode | undefined;
  skill?: string | undefined;
  skillPath?: string | undefined;
}

/** Search params that open a Tools detail view, cleared; switching tabs clears them all. */
export const CLEARED_TOOLS_DETAIL_SEARCH = {
  plugin: undefined,
  installPlugin: undefined,
  mcp: undefined,
  mcpScope: undefined,
  mcpMode: undefined,
  skill: undefined,
  skillPath: undefined,
} as const satisfies Required<Record<Exclude<keyof ToolsSearch, "tab">, undefined>>;

function trimmed(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

export function validateToolsSearch(raw: Record<string, unknown>): ToolsSearch {
  const tab =
    raw.tab === "plugins" || raw.tab === "mcp" || raw.tab === "skills" ? raw.tab : undefined;
  const plugin = trimmed(raw.plugin);
  const installPlugin = raw.installPlugin === "1" ? "1" : undefined;
  const mcp = trimmed(raw.mcp);
  const mcpScope =
    raw.mcpScope === "env" ||
    raw.mcpScope === "project" ||
    raw.mcpScope === "native" ||
    raw.mcpScope === "builtin"
      ? raw.mcpScope
      : undefined;
  const mcpMode =
    raw.mcpMode === "edit" || raw.mcpMode === "inspect" || raw.mcpMode === "transfer"
      ? raw.mcpMode
      : undefined;
  const skill = trimmed(raw.skill);
  // A path is kept as given: whitespace can be part of a file name.
  const skillPath =
    typeof raw.skillPath === "string" && raw.skillPath.length > 0 ? raw.skillPath : undefined;
  return {
    ...(tab === undefined ? {} : { tab }),
    ...(plugin === undefined ? {} : { plugin }),
    ...(installPlugin === undefined ? {} : { installPlugin }),
    ...(mcp === undefined ? {} : { mcp }),
    ...(mcp === undefined || mcpScope === undefined ? {} : { mcpScope }),
    ...(mcp === undefined || mcpMode === undefined ? {} : { mcpMode }),
    ...(skill === undefined ? {} : { skill }),
    ...(skill === undefined || skillPath === undefined ? {} : { skillPath }),
  };
}

export const agentMcpExclusions = (settings: ServerSettings) =>
  settings.disabledAgentMcpServers.filter((name) => isAgentMcpServerOff(settings, name));

// ── Settings patches ───────────────────────────────────────────────

type ToolsSettings = Pick<
  ServerSettings,
  "disabledSkills" | "mcpServers" | "projectSettingsOverrides"
>;

/**
 * One project's override entry with `key` replaced, dropping what became empty.
 * A project patch replaces the project's whole entry, so it is built from the
 * current settings rather than merged later.
 */
export function projectOverridePatch<Key extends "mcpServers" | "disabledSkills">(
  settings: Pick<ServerSettings, "projectSettingsOverrides">,
  projectId: ProjectId,
  key: Key,
  value: NonNullable<ProjectSettingsOverrides[Key]>,
): ServerSettingsPatch {
  const { [key]: _previous, ...rest } = settings.projectSettingsOverrides[projectId] ?? {};
  const next = Object.keys(value).length === 0 ? rest : { ...rest, [key]: value };
  return {
    projectSettingsOverrides: {
      [projectId]: Object.keys(next).length === 0 ? null : next,
    },
  };
}

/** The environment's list with one skill switched. Sorted so equal lists compare equal. */
function withSkillDisabled(
  disabledSkills: ReadonlyArray<string>,
  name: string,
  disabled: boolean,
): ReadonlyArray<string> {
  const next = new Set(
    disabledSkills.filter((entry) => entry.toLowerCase() !== name.toLowerCase()),
  );
  if (disabled) next.add(name);
  return [...next].toSorted();
}

/**
 * Switch skills on or off for the environment, or for one project. A project
 * switch that matches the environment is dropped, since it overrides nothing.
 */
export function skillsDisabledPatch(
  settings: ToolsSettings,
  projectId: ProjectId | null,
  names: ReadonlyArray<string>,
  disabled: boolean,
): ServerSettingsPatch {
  if (projectId === null) {
    return {
      disabledSkills: [
        ...names.reduce(
          (list, name) => withSkillDisabled(list, name, disabled),
          settings.disabledSkills,
        ),
      ],
    };
  }
  // Null-prototype, so a skill named like an Object property (`__proto__`) is a key like any other.
  const switches: Record<string, boolean> = Object.assign(
    Object.create(null),
    settings.projectSettingsOverrides[projectId]?.disabledSkills,
  );
  for (const name of names) {
    for (const existing of Object.keys(switches)) {
      if (existing.toLowerCase() === name.toLowerCase()) delete switches[existing];
    }
    // Spelled as the environment spells it, so the switch reads as the same skill.
    const spelling =
      settings.disabledSkills.find((entry) => entry.toLowerCase() === name.toLowerCase()) ?? name;
    if (disabled !== isSkillDisabled(settings.disabledSkills, name)) switches[spelling] = disabled;
  }
  return projectOverridePatch(settings, projectId, "disabledSkills", switches);
}

/**
 * Switch an MCP server on or off for the environment, or for one project.
 * Null when neither the environment nor the project defines it. A project's own
 * server keeps its definition; an inherited one gets a switch, or loses it when
 * it matches the environment again.
 */
export function mcpServerEnabledPatch(
  settings: ToolsSettings,
  projectId: ProjectId | null,
  name: string,
  enabled: boolean,
): ServerSettingsPatch | null {
  // Own keys only: `constructor` must not read as a server the object inherits.
  const inherited = Object.hasOwn(settings.mcpServers, name)
    ? settings.mcpServers[name]
    : undefined;
  if (projectId === null) {
    return inherited ? { mcpServers: { [name]: { ...inherited, enabled } } } : null;
  }
  const entries: Record<string, McpServerProjectOverride> = Object.assign(
    Object.create(null),
    settings.projectSettingsOverrides[projectId]?.mcpServers,
  );
  const own = Object.hasOwn(entries, name) ? entries[name] : undefined;
  if (own?.transport !== undefined) {
    entries[name] = { ...own, enabled };
  } else if (inherited === undefined) {
    return null;
  } else if (inherited.enabled === enabled) {
    delete entries[name];
  } else {
    entries[name] = { enabled };
  }
  return projectOverridePatch(settings, projectId, "mcpServers", { ...entries });
}

// ── Skills ─────────────────────────────────────────────────────────

/** Skills the user owns or shares across agents, shown before agent-owned sections. */
export type UserSkillGroupKind = "project" | "personal";

/** Skills shipped by an agent or its own plugin system. */
export type AgentSkillGroupKind = "plugin" | "system";

/** Where a skill lives. */
export type SkillGroupKind = UserSkillGroupKind | AgentSkillGroupKind;

export const SKILL_GROUP_LABELS: Readonly<Record<UserSkillGroupKind, string>> = {
  project: "Project skills",
  personal: "Personal skills",
};

/** What each user skill section means, beside its name. */
export const SKILL_GROUP_HINTS: Readonly<Record<UserSkillGroupKind, string>> = {
  project: "Lives in this repo",
  personal: "Across all projects",
};

/** Providers that honor Fide's `disabledSkills` setting (see `docs/user/tools.md`). */
const SKILL_SWITCH_SUPPORTED_DRIVERS = new Set<string>(["claudeAgent", "codex", "opencode"]);

export interface SkillProviderRef {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly displayName: string;
  readonly accentColor?: string | undefined;
  readonly iconUrl?: string | undefined;
}

/** True when this agent driver honors Fide's `disabledSkills` setting. */
export function providerSupportsSkillDisabling(driver: ProviderDriverKind): boolean {
  return SKILL_SWITCH_SUPPORTED_DRIVERS.has(driver);
}

/** True when at least one agent loading this skill honors `disabledSkills`. */
export function skillSupportsDisabling(row: Pick<SkillRow, "providers">): boolean {
  return row.providers.some((provider) => providerSupportsSkillDisabling(provider.driver));
}

export function filterSkillRowsByProvider(
  rows: ReadonlyArray<SkillRow>,
  providerId: ProviderInstanceId | null,
): ReadonlyArray<SkillRow> {
  if (providerId === null) return rows;
  return rows.filter((row) => row.providers.some((provider) => provider.instanceId === providerId));
}

/** Distinct providers across a set of discovered skill rows, sorted by display name. */
export function collectSkillProviders(
  rows: ReadonlyArray<SkillRow>,
): ReadonlyArray<SkillProviderRef> {
  const byId = new Map<ProviderInstanceId, SkillProviderRef>();
  for (const row of rows) {
    for (const provider of row.providers) {
      if (!byId.has(provider.instanceId)) byId.set(provider.instanceId, provider);
    }
  }
  return [...byId.values()].toSorted((left, right) =>
    left.displayName.localeCompare(right.displayName),
  );
}

/** Enabled coding providers on an environment that can participate in skill discovery. */
export function collectEnabledSkillProviders(
  providers: ReadonlyArray<ServerProvider>,
): ReadonlyArray<SkillProviderRef> {
  return providers
    .filter((provider) => provider.enabled && provider.installed && provider.driver !== "replay")
    .map((provider) => ({
      instanceId: provider.instanceId,
      driver: provider.driver,
      displayName: provider.displayName ?? provider.instanceId,
      accentColor: provider.accentColor,
      iconUrl: provider.iconUrl,
    }))
    .toSorted((left, right) => left.displayName.localeCompare(right.displayName));
}

/**
 * One row of the Skills tab: every provider instance that loads a skill of
 * this name, merged. Skills are switched by name, so two folders holding a
 * skill of the same name are one row.
 */
export interface SkillRow {
  readonly name: string;
  readonly description: string | undefined;
  readonly group: SkillGroupKind;
  readonly paths: ReadonlyArray<string>;
  readonly providers: ReadonlyArray<SkillProviderRef>;
  /** Off in the provider's own settings (e.g. Claude's `skillOverrides`). */
  readonly disabledByProvider: boolean;
}

export function skillGroup(
  skill: Pick<ServerProviderSkill, "path" | "scope"> & { readonly name?: string | undefined },
): SkillGroupKind {
  const normalizedPath = skill.path.replaceAll("\\", "/");
  // Claude Code tags its account-synced Anthropic skills (`~/.claude/skills/synced/...`,
  // prefixed `anthropic-skills:`) with `scope: "user"`, even though Claude manages them.
  if (
    normalizedPath.includes("/skills/synced/") ||
    skill.name?.trim().toLowerCase().startsWith("anthropic-skills:") === true
  ) {
    return "system";
  }
  switch (resolveProviderSkillSourceKind(skill)) {
    case "project":
    case "repo":
      return "project";
    case "personal":
      return "personal";
    case "app":
      return "plugin";
    case "system":
    case "other":
      // Some providers report plugin skills with no scope; their folder is the
      // only sign. A repository folder named `plugins` already has a scope.
      return skill.scope?.trim().toLowerCase() === "plugin" || normalizedPath.includes("/plugins/")
        ? "plugin"
        : "system";
  }
}

const GROUP_ORDER: ReadonlyArray<SkillGroupKind> = ["project", "personal", "plugin", "system"];

const isFilePath = (path: string) => path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path);

/**
 * The skills every enabled provider on one environment finds, for the checkout at `cwd`.
 * A provider's own list is read where it was launched, so project skills show only from a
 * scan of `cwd`. A skill any provider reaches from a project folder is a project skill.
 */
export function collectSkillRows(
  providers: ReadonlyArray<ServerProvider>,
  cwd: string | null,
): ReadonlyArray<SkillRow> {
  const rows = new Map<
    string,
    {
      name: string;
      description: string | undefined;
      group: SkillGroupKind;
      paths: Set<string>;
      providers: Map<ProviderInstanceId, SkillProviderRef>;
      disabledByProvider: boolean;
    }
  >();
  for (const provider of providers) {
    if (!provider.enabled) continue;
    const snapshot =
      cwd === null
        ? undefined
        : provider.workspaceSnapshots?.find((candidate) => candidate.cwd === cwd);
    for (const skill of snapshot?.skills ?? provider.skills) {
      const key = skill.name.trim().toLowerCase();
      if (key.length === 0) continue;
      const group = skillGroup(skill);
      if (group === "project" && snapshot === undefined) continue;
      const ref: SkillProviderRef = {
        instanceId: provider.instanceId,
        driver: provider.driver,
        displayName: provider.displayName ?? provider.instanceId,
        accentColor: provider.accentColor,
        iconUrl: provider.iconUrl,
      };
      // Pi reports a synthetic `pi:skill:<name>` id instead of a file.
      const path = isFilePath(skill.path) ? skill.path : null;
      const existing = rows.get(key);
      if (existing === undefined) {
        rows.set(key, {
          name: skill.name.trim(),
          description: skill.description ?? skill.shortDescription,
          group,
          paths: new Set(path === null ? [] : [path]),
          providers: new Map([[provider.instanceId, ref]]),
          disabledByProvider: !skill.enabled,
        });
        continue;
      }
      if (GROUP_ORDER.indexOf(group) < GROUP_ORDER.indexOf(existing.group)) existing.group = group;
      existing.description ??= skill.description ?? skill.shortDescription;
      if (path !== null) existing.paths.add(path);
      existing.providers.set(provider.instanceId, ref);
      // Off only when every provider that has it turned it off itself.
      existing.disabledByProvider &&= !skill.enabled;
    }
  }
  return [...rows.values()]
    .map((row) => ({
      name: row.name,
      description: row.description,
      group: row.group,
      paths: [...row.paths].toSorted(),
      providers: [...row.providers.values()].toSorted((left, right) =>
        left.displayName.localeCompare(right.displayName),
      ),
      disabledByProvider: row.disabledByProvider,
    }))
    .toSorted(
      (left, right) =>
        GROUP_ORDER.indexOf(left.group) - GROUP_ORDER.indexOf(right.group) ||
        left.name.localeCompare(right.name),
    );
}

const USER_GROUP_ORDER: ReadonlyArray<UserSkillGroupKind> = ["project", "personal"];

export interface AgentSkillSection {
  readonly provider: SkillProviderRef;
  readonly rows: ReadonlyArray<SkillRow>;
  readonly hasBuiltIn: boolean;
  readonly hasPlugin: boolean;
  readonly supportsDisabling: boolean;
}

export function groupUserSkillRows(
  rows: ReadonlyArray<SkillRow>,
): ReadonlyArray<{ readonly group: UserSkillGroupKind; readonly rows: ReadonlyArray<SkillRow> }> {
  return USER_GROUP_ORDER.flatMap((group) => {
    const groupRows = rows.filter((row) => row.group === group);
    return groupRows.length === 0 ? [] : [{ group, rows: groupRows }];
  });
}

/**
 * Group agent-owned skills (`plugin` and `system`) by the agent that ships them.
 * Keeps shared project/personal skills out so they are not duplicated across agents.
 */
export function groupAgentSkillRows(
  rows: ReadonlyArray<SkillRow>,
  providerFilter: ProviderInstanceId | null = null,
): ReadonlyArray<AgentSkillSection> {
  const sections = new Map<
    ProviderInstanceId,
    {
      provider: SkillProviderRef;
      rows: Array<SkillRow>;
      hasBuiltIn: boolean;
      hasPlugin: boolean;
    }
  >();
  for (const row of rows) {
    if (row.group !== "plugin" && row.group !== "system") continue;
    for (const provider of row.providers) {
      if (providerFilter !== null && provider.instanceId !== providerFilter) continue;
      let entry = sections.get(provider.instanceId);
      if (entry === undefined) {
        entry = { provider, rows: [], hasBuiltIn: false, hasPlugin: false };
        sections.set(provider.instanceId, entry);
      }
      entry.rows.push(row);
      if (row.group === "plugin") entry.hasPlugin = true;
      if (row.group === "system") entry.hasBuiltIn = true;
    }
  }
  return [...sections.values()]
    .map((entry) => ({
      provider: entry.provider,
      rows: entry.rows.toSorted((left, right) => left.name.localeCompare(right.name)),
      hasBuiltIn: entry.hasBuiltIn,
      hasPlugin: entry.hasPlugin,
      supportsDisabling: providerSupportsSkillDisabling(entry.provider.driver),
    }))
    .toSorted((left, right) => left.provider.displayName.localeCompare(right.provider.displayName));
}

export function agentSkillSectionHint(
  section: Pick<AgentSkillSection, "provider" | "hasBuiltIn" | "hasPlugin" | "supportsDisabling">,
): string {
  const origin =
    section.hasBuiltIn && section.hasPlugin
      ? "Built in & plugins"
      : section.hasPlugin
        ? "From agent plugins"
        : "Built in";
  return section.supportsDisabling
    ? origin
    : `${origin} · Managed in ${section.provider.displayName}`;
}

export function filterSkillRows(rows: ReadonlyArray<SkillRow>, query: string) {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return rows;
  return rows.filter(
    (row) =>
      row.name.toLowerCase().includes(needle) ||
      (row.description?.toLowerCase().includes(needle) ?? false),
  );
}

// ── MCP servers ────────────────────────────────────────────────────

/** Where a server in the effective list comes from at the current scope. */
export type McpServerOrigin =
  /** Defined on the environment; at project scope, inherited unchanged. */
  | "environment"
  /** Added by the project, or replacing the environment's server of that name. */
  | "project"
  /** The environment's server, switched on or off for the project. */
  | "project-switch";

export function matchesMcpEntry(
  current: McpServerProjectOverride | undefined,
  original: McpServerConfig,
) {
  return (
    current?.enabled === original.enabled &&
    JSON.stringify(current.transport) === JSON.stringify(original.transport)
  );
}

export interface McpServerRow {
  readonly name: string;
  readonly config: McpServerConfig;
  readonly origin: McpServerOrigin;
  /** The project replaces an environment server of the same name. */
  readonly replacesEnvironment: boolean;
}

export function listMcpServerRows(input: {
  readonly environment: Readonly<Record<string, McpServerConfig>>;
  readonly project: Readonly<Record<string, McpServerProjectOverride>> | null;
}): ReadonlyArray<McpServerRow> {
  const rows = new Map<string, McpServerRow>();
  for (const [name, config] of Object.entries(input.environment)) {
    rows.set(name, { name, config, origin: "environment", replacesEnvironment: false });
  }
  for (const [name, entry] of Object.entries(input.project ?? {})) {
    const inherited = Object.hasOwn(input.environment, name) ? input.environment[name] : undefined;
    if (entry.transport !== undefined) {
      rows.set(name, {
        name,
        config: { enabled: entry.enabled, transport: entry.transport },
        origin: "project",
        replacesEnvironment: inherited !== undefined,
      });
    } else if (inherited !== undefined) {
      rows.set(name, {
        name,
        config: { ...inherited, enabled: entry.enabled },
        origin: "project-switch",
        replacesEnvironment: false,
      });
    }
  }
  return [...rows.values()].toSorted((left, right) => left.name.localeCompare(right.name));
}
