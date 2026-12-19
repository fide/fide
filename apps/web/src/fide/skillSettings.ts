import { isHostPath, resolveWorkspaceFilePath } from "@t3tools/shared/path";
import type {
  AgentToolsSkill,
  ProjectId,
  ServerSettings,
  ServerSettingsPatch,
} from "@t3tools/contracts";
import { isSkillDisabled } from "@t3tools/shared/agentTools";

export function skillPatch(
  settings: Pick<ServerSettings, "disabledSkills" | "projectSettingsOverrides">,
  projectId: ProjectId | undefined,
  name: string,
  enabled: boolean,
): ServerSettingsPatch {
  const matches = (entry: string) => entry.toLowerCase() === name.toLowerCase();
  if (!projectId) {
    const others = settings.disabledSkills.filter((entry) => !matches(entry));
    return { disabledSkills: enabled ? others : [...others, name] };
  }

  const { disabledSkills, ...otherSettings } = settings.projectSettingsOverrides[projectId] ?? {};
  const others = Object.fromEntries(
    Object.entries(disabledSkills ?? {}).filter(([key]) => !matches(key)),
  );
  // Restore inheritance when the switch matches the environment again.
  const inherited = !isSkillDisabled(settings.disabledSkills, name);
  const overrides = enabled === inherited ? others : { ...others, [name]: !enabled };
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
