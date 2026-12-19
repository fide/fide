import { useAtomValue } from "@effect/atom-react";
import {
  AuthSettingsWriteScope,
  isManagedSettingPath,
  type EnvironmentId,
  type ProjectId,
} from "@t3tools/contracts";
import { useMessages } from "gt-react";
import { useState } from "react";
import { useSettingsScope } from "~/components/settings/SettingsScopeContext";
import { SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
import { Button } from "~/components/ui/button";
import { Switch } from "~/components/ui/switch";
import { useManagedPolicy } from "~/state/managedPolicy";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { isSkillDisabled } from "@t3tools/shared/agentTools";
import { Input } from "~/components/ui/input";
import { ProviderInstanceIcon } from "~/components/chat/ProviderInstanceIcon";
import { SkillDetails } from "./SkillDetails";
import { matchesSkill, skillPatch } from "./skillSettings";

export function SkillsPanel() {
  const { environment, scope } = useSettingsScope();
  const projects =
    scope.kind === "checkout" || scope.kind === "project" ? scope.members : undefined;
  if (!environment || scope.environmentIds.length !== 1 || (projects && projects.length !== 1)) {
    return (
      <SettingsSection title="Skills">
        <SettingsRow
          title={
            scope.kind === "unavailable"
              ? scope.message
              : "Select one connected environment or checkout to manage skills."
          }
        />
      </SettingsSection>
    );
  }
  const projectId = projects?.[0]?.id;
  return (
    <SkillList
      key={JSON.stringify([environment.environmentId, projectId])}
      environmentId={environment.environmentId}
      projectId={projectId}
      root={projects?.[0]?.workspaceRoot}
    />
  );
}

function SkillList({
  environmentId,
  projectId,
  root,
}: {
  root: string | undefined;
  environmentId: EnvironmentId;
  projectId: ProjectId | undefined;
}) {
  const query = useEnvironmentQuery(
    serverEnvironment.toolsList({ environmentId, input: projectId ? { projectId } : {} }),
    useMessages(),
  );
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  const update = useAtomCommand(serverEnvironment.updateSettings);
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const policy = useManagedPolicy(environmentId);
  const locked = isManagedSettingPath(policy, "disabledSkills");
  const [saving, setSaving] = useState(false);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const skills = query.data?.skills ?? [];
  const details = skills.find((skill) => skill.name === selected);
  const byId = new Map(providers?.map((p) => [p.instanceId, p]));
  const ids = [...new Set(skills.flatMap((skill) => skill.providers))];
  const activeFilter = ids.find((id) => id === filter) ?? "";
  const visible = skills.filter((skill) => matchesSkill(skill, search, activeFilter));
  const overrides = projectId
    ? settings?.projectSettingsOverrides[projectId]?.disabledSkills
    : undefined;
  const disabled = !settings || !canWrite || locked || saving || query.isPending;
  function save(name: string, enabled: boolean) {
    if (!settings || disabled) return;
    setSaving(true);
    void update({
      environmentId,
      input: { patch: skillPatch(settings, projectId, name, enabled) },
    }).finally(() => setSaving(false));
  }
  return (
    <>
      <div className="flex flex-wrap gap-2">
        <Input
          className="min-w-32 flex-1"
          type="search"
          aria-label="Search skills"
          placeholder="Search skills"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <select
          aria-label="All providers"
          className="max-w-full rounded-md border bg-background px-2 text-sm"
          value={activeFilter}
          onChange={(event) => setFilter(event.target.value)}
        >
          <option value="">All providers</option>
          {ids.map((id) => (
            <option key={id} value={id}>
              {byId.get(id)?.displayName ?? id}
            </option>
          ))}
        </select>
      </div>
      <SettingsSection
        title="Skills"
        headerAction={
          <Button
            variant="outline"
            size="sm"
            disabled={query.isPending}
            onClick={() => query.refresh()}
          >
            {"Refresh"}
          </Button>
        }
        description={
          !canWrite
            ? "This connection lacks permission to change settings on the selected environment."
            : locked && policy
              ? `Managed by ${policy.organization}.`
              : undefined
        }
      >
        {query.error ? (
          <SettingsRow title={<span role="alert">{query.error}</span>} />
        ) : query.data === null ? (
          <SettingsRow title="Loading…" />
        ) : visible.length === 0 ? (
          <SettingsRow title="No skills found." />
        ) : (
          visible.map((skill) => {
            const overridden = Object.keys(overrides ?? {}).some(
              (name) => name.toLowerCase() === skill.name.toLowerCase(),
            );
            return (
              <SettingsRow
                key={skill.name}
                title={
                  <button
                    type="button"
                    className="cursor-pointer text-start hover:underline"
                    onClick={() => setSelected(skill.name)}
                  >
                    {skill.name} ›
                  </button>
                }
                description={
                  <>
                    <span className="flex flex-wrap items-center gap-2">
                      {skill.providers.map((id) => {
                        const provider = byId.get(id);
                        const label = provider?.displayName ?? id;
                        return (
                          <span className="inline-flex items-center gap-1" key={id}>
                            {provider && (
                              <ProviderInstanceIcon
                                driverKind={provider.driver}
                                displayName={label}
                                size="compact"
                              />
                            )}
                            {label}
                          </span>
                        );
                      })}
                      {projectId &&
                        (overridden ? "Overridden for this project" : "Inherited from environment")}
                    </span>
                    <span className="line-clamp-2">{skill.description}</span>
                  </>
                }
                control={
                  <div className="flex items-center gap-2">
                    {overridden && settings && (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={disabled}
                        onClick={() =>
                          save(skill.name, !isSkillDisabled(settings.disabledSkills, skill.name))
                        }
                      >
                        {"Reset"}
                      </Button>
                    )}
                    <Switch
                      aria-label={skill.name}
                      checked={skill.settingsEnabled}
                      disabled={disabled}
                      onCheckedChange={(enabled) => save(skill.name, enabled)}
                    />
                  </div>
                }
              />
            );
          })
        )}
      </SettingsSection>
      {details && (
        <SkillDetails
          skill={details}
          environmentId={environmentId}
          root={root}
          initialProvider={activeFilter}
          onClose={() => setSelected(null)}
        />
      )}
    </>
  );
}
