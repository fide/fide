import { resolveProviderSkillSourceKind } from "@t3tools/client-runtime/providerSkills";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider, ServerProviderSkill } from "@t3tools/contracts/server";
import {
  isHostPath,
  normalizeProjectPathForComparison,
  resolveWorkspaceFilePath,
  workspaceRelativeFilePath,
} from "@t3tools/shared/path";
import type { AgentToolsSkill } from "@t3tools/contracts/agentTools";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ServerSettings, ServerSettingsPatch } from "@t3tools/contracts/settings";
import { isSkillDisabled } from "@t3tools/shared/agentTools";

export function skillPatch(
  settings: Pick<ServerSettings, "disabledSkills" | "projectSettingsOverrides">,
  projectId: ProjectId | undefined,
  names: readonly string[],
  enabled: boolean,
): ServerSettingsPatch {
  const changed = new Set(names.map((name) => name.toLowerCase()));
  const matches = (entry: string) => changed.has(entry.toLowerCase());
  if (!projectId) {
    const others = settings.disabledSkills.filter((entry) => !matches(entry));
    return { disabledSkills: enabled ? others : [...others, ...names] };
  }

  const { disabledSkills, ...otherSettings } = settings.projectSettingsOverrides[projectId] ?? {};
  const others = Object.fromEntries(
    Object.entries(disabledSkills ?? {}).filter(([key]) => !matches(key)),
  );
  // Restore inheritance when the switch matches the environment again.
  const overrides: Record<string, boolean> = { ...others };
  for (const name of names)
    if (enabled === isSkillDisabled(settings.disabledSkills, name)) overrides[name] = !enabled;
  const entry = Object.keys(overrides).length
    ? { ...otherSettings, disabledSkills: overrides }
    : otherSettings;
  return { projectSettingsOverrides: { [projectId]: Object.keys(entry).length ? entry : null } };
}

export function matchesSkill(
  skill: Pick<AgentToolsSkill, "name" | "description" | "providers">,
  search: string,
  provider: string,
) {
  const term = search.trim().toLowerCase();
  return (
    (!provider || skill.providers.some((id) => id === provider)) &&
    (skill.name.toLowerCase().includes(term) ||
      Boolean(skill.description?.toLowerCase().includes(term)))
  );
}

export function skillFilePath(path: string, root: string | undefined) {
  if (isHostPath(path)) return path;
  if (!root || /^[a-z][a-z0-9+.-]*:/i.test(path) || path.split(/[/\\]/).includes("..")) return null;
  return resolveWorkspaceFilePath(path, root);
}

type SkillCatalog = {
  instanceId: ProviderInstanceId;
  driver: ProviderDriverKind;
  skills: readonly ServerProviderSkill[];
  workspaceSnapshots?:
    | readonly { cwd: string; skills: readonly ServerProviderSkill[] }[]
    | undefined;
};

export function skillSource(provider: SkillCatalog, root: string | undefined, name: string) {
  const snapshot = root
    ? provider.workspaceSnapshots?.find((item) => item.cwd === root)
    : undefined;
  return (snapshot?.skills ?? provider.skills).find(
    (item) =>
      item.enabled &&
      item.name.toLowerCase() === name.toLowerCase() &&
      (snapshot ||
        skillOrigin(item, provider.driver) !== "project" ||
        (root && isHostPath(item.path) && projectSkillPath(item, provider.driver, root) !== null)),
  );
}

/**
 * Which providers obey the switch. Only the Codex, Claude and OpenCode adapters pass an "off" rule
 * on, and Claude ignores that rule (`skillOverrides`) for plugin skills.
 */
export function skillSwitchReach(
  skill: Pick<AgentToolsSkill, "providers" | "name">,
  providers: readonly Pick<ServerProvider, "instanceId" | "driver">[],
) {
  const hides: ProviderInstanceId[] = [];
  const ignores: { id: ProviderInstanceId; plugin: boolean }[] = [];
  for (const id of skill.providers) {
    const provider = providers.find((p) => p.instanceId === id);
    const plugin = provider?.driver === "claudeAgent" && isClaudePluginSkill(skill.name);
    const supported =
      provider?.driver === "codex" ||
      provider?.driver === "opencode" ||
      provider?.driver === "claudeAgent";
    if (supported && !plugin) hides.push(id);
    else ignores.push({ id, plugin });
  }
  return { hides, ignores };
}

export function groupSkillFiles(
  skill: Pick<AgentToolsSkill, "providers" | "name">,
  providers: readonly SkillCatalog[],
  root: string | undefined,
) {
  const files = new Map<
    string,
    {
      path: string;
      source: ServerProviderSkill;
      origin: ReturnType<typeof skillOrigin>;
      driver: ProviderDriverKind;
      providers: ProviderInstanceId[];
    }
  >();
  const missing: ProviderInstanceId[] = [];
  const unsupported: ProviderInstanceId[] = [];
  for (const id of skill.providers) {
    const provider = providers.find((p) => p.instanceId === id);
    const source = provider && skillSource(provider, root, skill.name);
    if (!source) {
      missing.push(id);
      continue;
    }
    const path = skillFilePath(source.path, root);
    if (!path) {
      unsupported.push(id);
      continue;
    }
    const key = normalizeProjectPathForComparison(path);
    const group = files.get(key);
    const origin = skillOrigin(source, provider.driver);
    if (group) {
      group.providers.push(id);
      // One provider's plugin stays read-only even when another lists the same file as its own.
      if (origin === "plugin") Object.assign(group, { source, origin, driver: provider.driver });
    } else files.set(key, { path, source, origin, driver: provider.driver, providers: [id] });
  }
  return { files: [...files.values()], missing, unsupported };
}

export function projectSkillPath(
  skill: Pick<ServerProviderSkill, "name" | "path" | "scope">,
  driver: ProviderDriverKind,
  root: string | undefined,
) {
  const origin = skillOrigin(skill, driver);
  if (!root || (origin !== "project" && origin !== "other")) return null;
  const absolute = skillFilePath(skill.path, root);
  if (!absolute) return null;
  return containedSkillPath(absolute, root);
}

function containedSkillPath(absolute: string, root: string) {
  const relative = workspaceRelativeFilePath(absolute, root);
  if (
    !relative ||
    isHostPath(relative) ||
    relative.split(/[/\\]/).some((part) => !part || part === ".." || part === ".")
  )
    return null;
  return relative;
}

export function personalSkillTarget(
  skill: Pick<ServerProviderSkill, "name" | "path" | "scope">,
  driver: ProviderDriverKind,
  environmentId: string,
  projects: readonly {
    environmentId: string;
    workspaceRoot: string;
    trackedFolders?: readonly { path: string }[] | undefined;
  }[],
) {
  if (skillOrigin(skill, driver) !== "personal" || !isHostPath(skill.path)) return null;
  let target: { cwd: string; relativePath: string } | null = null;
  for (const project of projects) {
    if (project.environmentId !== environmentId) continue;
    for (const cwd of [
      project.workspaceRoot,
      ...(project.trackedFolders ?? []).map((folder) => folder.path),
    ]) {
      if (target && cwd.length <= target.cwd.length) continue;
      const relativePath = containedSkillPath(skill.path, cwd);
      if (relativePath) target = { cwd, relativePath };
    }
  }
  return target;
}

/** Claude names every plugin skill `plugin:skill`. Only synced skills share that form. */
function isClaudePluginSkill(name: string) {
  return name.includes(":") && !name.toLowerCase().startsWith("anthropic-skills:");
}

/**
 * T3 passes plugin skills on with the scope the plugin was installed at, so scope alone would call
 * them personal. Codex also allows a colon in ordinary skill names, so there only the path tells.
 */
export function skillOrigin(
  skill: Pick<ServerProviderSkill, "name" | "path" | "scope">,
  driver: ProviderDriverKind,
) {
  const path = skill.path.replaceAll("\\", "/");
  if (path.includes("/skills/synced/") || skill.name.toLowerCase().startsWith("anthropic-skills:"))
    return "synced";
  if (
    path.includes("/plugins/cache/") ||
    (driver === "claudeAgent" && isClaudePluginSkill(skill.name))
  )
    return "plugin";
  const source = resolveProviderSkillSourceKind(skill);
  if (source === "repo") return "project";
  if (
    source === "app" ||
    skill.scope?.toLowerCase() === "plugin" ||
    (source === "other" && path.includes("/plugins/"))
  )
    return "plugin";
  return source;
}

export function groupSkills(
  skills: readonly AgentToolsSkill[],
  providers: readonly SkillCatalog[],
  root: string | undefined,
) {
  const catalogs = new Map(
    providers.map((provider) => {
      const snapshot = root
        ? provider.workspaceSnapshots?.find((item) => item.cwd === root)
        : undefined;
      const sources = new Map<string, ReturnType<typeof skillOrigin>>();
      for (const source of snapshot?.skills ?? provider.skills) {
        if (!source.enabled) continue;
        const kind = skillOrigin(source, provider.driver);
        if (kind === "project" && !snapshot) continue;
        sources.set(source.name.toLowerCase(), kind);
      }
      return [provider.instanceId, sources] as const;
    }),
  );
  const project: AgentToolsSkill[] = [];
  const personal: AgentToolsSkill[] = [];
  const synced: AgentToolsSkill[] = [];
  const other: AgentToolsSkill[] = [];
  const loosePlugins: AgentToolsSkill[] = [];
  const plugins = new Map<string, { prefix: string; skills: AgentToolsSkill[] }>();
  const builtins = new Map<string, AgentToolsSkill[]>();
  // Settings toggle a name across providers, so keep shared skills on one row.
  for (const skill of skills) {
    const kinds = new Set(
      skill.providers.map((id) => catalogs.get(id)?.get(skill.name.toLowerCase())),
    );
    const only = kinds.size === 1 ? [...kinds][0] : undefined;
    if (kinds.has("project")) project.push(skill);
    else if (kinds.has("personal")) personal.push(skill);
    else if (only === "synced") synced.push(skill);
    else if (only === "system") {
      const key = skill.providers.length === 1 ? skill.providers[0]! : "";
      builtins.set(key, [...(builtins.get(key) ?? []), skill]);
    } else if (only === "plugin") {
      const colon = skill.name.indexOf(":");
      const prefix = skill.name.slice(0, colon);
      if (colon < 1) loosePlugins.push(skill);
      else {
        const group = plugins.get(prefix.toLowerCase());
        if (group) group.skills.push(skill);
        else plugins.set(prefix.toLowerCase(), { prefix, skills: [skill] });
      }
    } else other.push(skill);
  }
  const named = [...plugins.values()]
    .filter(({ skills: group }) => {
      // A heading for every one-skill plugin would bury the larger ones.
      if (group.length === 1) loosePlugins.push(...group);
      return group.length > 1;
    })
    .toSorted((a, b) => a.prefix.localeCompare(b.prefix));
  const owners = (group: readonly AgentToolsSkill[]) => [
    ...new Set(group.flatMap((skill) => skill.providers)),
  ];
  const sections: SkillSection[] = [
    { id: "project", title: "Project skills", hint: "Lives in this repo", skills: project },
    { id: "personal", title: "Personal skills", hint: "Across all projects", skills: personal },
    ...named.map(({ prefix, skills: group }) => ({
      id: "plugin:" + prefix.toLowerCase(),
      title: prefix,
      hint: "Plugin",
      skills: group,
      providers: owners(group),
      prefix,
    })),
    {
      id: "plugins",
      title: named.length ? "Other plugins" : "Plugins",
      hint: "",
      skills: loosePlugins.toSorted((a, b) => a.name.localeCompare(b.name)),
      providers: owners(loosePlugins),
    },
    {
      id: "synced",
      title: "From your Claude account",
      hint: "",
      skills: synced,
      providers: owners(synced),
      prefix: "anthropic-skills",
    },
    ...[...builtins].map(([key, group]) => ({
      id: "builtin:" + key,
      title: "Built-in skills",
      hint: "",
      skills: group,
      providers: owners(group),
      collapsed: true,
    })),
    { id: "other", title: "Other skills", hint: "", skills: other },
  ];
  return sections.filter((section) => section.skills.length);
}

type SkillSection = {
  id: string;
  title: string;
  hint: string;
  skills: AgentToolsSkill[];
  /** Who supplies the group. Absent for skills the user or repo supplies. */
  providers?: ProviderInstanceId[];
  /** Repeated on every name in the group, so rows leave it out. */
  prefix?: string;
  collapsed?: boolean;
};

export function skillRowName(name: string, prefix: string | undefined) {
  return prefix && name.toLowerCase().startsWith(prefix.toLowerCase() + ":")
    ? name.slice(prefix.length + 1)
    : name;
}
