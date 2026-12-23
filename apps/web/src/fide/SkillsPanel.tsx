import { useToolsFilter } from "./ToolsFilters";
import { ToolsLoading } from "./ToolsLoading";
import { useAtomValue } from "@effect/atom-react";
import type { AgentToolsSkill } from "@t3tools/contracts/agentTools";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { resolveEnvironmentMachineKind } from "@t3tools/contracts/server";
import { useMessages } from "gt-react";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { skillHash } from "./gateway/gatewayTabs";
import { useState, useRef } from "react";
import { useSettingsScope } from "~/components/settings/SettingsScopeContext";
import {
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "~/components/settings/settingsLayout";
import { Button } from "~/components/ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { Switch } from "~/components/ui/switch";
import { toastManager } from "~/components/ui/toast";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { useManagedPolicy } from "~/state/managedPolicy";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { isSkillDisabled } from "@t3tools/shared/agentTools";
import { InputGroup, InputGroupAddon, InputGroupInput } from "~/components/ui/input-group";
import { ProviderInstanceIcon } from "~/components/chat/ProviderInstanceIcon";
import { SkillDetails, SkillDialog, SkillPage } from "./SkillDetails";
import { ChevronRightIcon, RotateCcwIcon, SearchIcon } from "lucide-react";
import { EnvironmentMachineIcon } from "~/components/EnvironmentMachineIcon";
import { RefreshIcon } from "~/components/ui/refresh-icon";
import { SettingsGroup } from "~/components/settings/SettingsGroup";
import {
  groupSkills,
  matchesSkill,
  skillPatch,
  skillRowName,
  skillSwitchReach,
} from "./skillSettings";

const providerNames = new Intl.ListFormat("en", { type: "conjunction" });

/** The switch turns a skill name off everywhere it can, so it says who else it affects or misses. */
function SkillSwitch({
  reach,
  providerName,
  label,
  checked,
  disabled,
  onChange,
}: {
  reach: ReturnType<typeof skillSwitchReach>;
  providerName: (id: ProviderInstanceId) => string;
  label: string;
  checked: boolean;
  disabled: boolean;
  onChange: (enabled: boolean) => void;
}) {
  const hides = providerNames.format(reach.hides.map(providerName));
  const ignores = providerNames.format(reach.ignores.map(({ id }) => providerName(id)));
  // A skill already switched off keeps its switch, so the saved setting can be undone.
  if (!reach.hides.length && checked) {
    return (
      <SharedTooltipTrigger
        render={
          <span
            tabIndex={0}
            className="cursor-default rounded-xs text-xs text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          />
        }
        label={
          reach.ignores.every(({ plugin }) => plugin)
            ? `Plugin skills can’t be turned off here. Manage the plugin in ${ignores}.`
            : `${ignores} can’t turn off individual skills.`
        }
      >
        Always on
      </SharedTooltipTrigger>
    );
  }
  const control = (
    <Switch aria-label={label} checked={checked} disabled={disabled} onCheckedChange={onChange} />
  );
  const still = ignores && `${ignores} can still use it when it’s off.`;
  const note = still
    ? hides
      ? `Applies to ${hides}. ${still}`
      : still
    : reach.hides.length > 1
      ? `Applies to ${hides}`
      : null;
  if (!note) return control;
  return (
    <SharedTooltipTrigger render={<span className="inline-flex" />} label={note}>
      {control}
    </SharedTooltipTrigger>
  );
}

export function SkillsPanel({ selected }: { selected: string | null }) {
  const navigate = useNavigate();
  const router = useRouter();
  const origin = useRef<string | null>(null);
  function open(name: string) {
    if (!selected || origin.current === selected) origin.current = name;
    void navigate({
      hash: skillHash(name),
      replace: selected !== null,
      search: true,
      resetScroll: false,
      hashScrollIntoView: false,
    });
  }
  function back() {
    if (origin.current === selected) router.history.back();
    else
      void navigate({
        hash: "skills",
        search: true,
        replace: true,
        resetScroll: false,
        hashScrollIntoView: false,
      });
  }
  return <ScopedSkills selected={selected} open={open} back={back} />;
}

type SkillNavigation = {
  selected: string | null;
  open: (name: string) => void;
  back: () => void;
};
function ScopedSkills(props: SkillNavigation) {
  const { environment, scope } = useSettingsScope();
  const projects =
    scope.kind === "checkout" || scope.kind === "project" ? scope.members : undefined;
  if (!environment || scope.environmentIds.length !== 1 || (projects && projects.length !== 1)) {
    const message =
      scope.kind === "unavailable"
        ? scope.message
        : "Select one connected environment or checkout to manage skills.";
    return (
      <>
        {props.selected && (
          <SkillDialog name={props.selected} onClose={props.back}>
            {() => <SkillPage>{message}</SkillPage>}
          </SkillDialog>
        )}
        <SettingsPageContainer showScope={false}>
          <SettingsSection title="Skills found in your agents">
            <SettingsRow title={message} />
          </SettingsSection>
        </SettingsPageContainer>
      </>
    );
  }
  const projectId = projects?.[0]?.id;
  return (
    <SkillList
      {...props}
      key={JSON.stringify([environment.environmentId, projectId])}
      environmentLabel={environment.label}
      environmentId={environment.environmentId}
      scopeLabel={
        scope.kind === "checkout" || scope.kind === "project"
          ? scope.group.displayName
          : "All projects"
      }
      projectId={projectId}
      root={projects?.[0]?.workspaceRoot}
    />
  );
}

function SkillList({
  back,
  selected,
  open,
  environmentId,
  scopeLabel,
  environmentLabel,
  projectId,
  root,
}: SkillNavigation & {
  scopeLabel: string;
  environmentLabel: string;
  root: string | undefined;
  environmentId: EnvironmentId;
  projectId: ProjectId | undefined;
}) {
  const query = useEnvironmentQuery(
    serverEnvironment.toolsList({ environmentId, input: projectId ? { projectId } : {} }),
    useMessages(),
  );
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const providers = config?.providers;
  const update = useAtomCommand(serverEnvironment.updateSettings);
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const policy = useManagedPolicy(environmentId);
  const locked = isManagedSettingPath(policy, "disabledSkills");
  const [saving, setSaving] = useState(false);
  const [search, setSearch] = useToolsFilter("skillSearch", "");
  const [filter, setFilter] = useToolsFilter("skillProvider", "");
  const skills = query.data?.skills ?? [];
  const details = skills.find((skill) => skill.name === selected);
  const byId = new Map(providers?.map((p) => [p.instanceId, p]));
  // Providers in use here stay selectable without skills, so an empty one reads as 0, not missing.
  const ids = [
    ...new Set([
      ...(providers ?? []).filter((p) => p.enabled && p.installed).map((p) => p.instanceId),
      ...skills.flatMap((skill) => skill.providers),
    ]),
  ];
  const activeFilter = ids.find((id) => id === filter) ?? "";
  const providerName = (id: ProviderInstanceId) => byId.get(id)?.displayName ?? id;
  const providerOption = (id: ProviderInstanceId) => {
    const provider = byId.get(id);
    return (
      <span className="inline-flex min-w-0 items-center gap-2">
        {provider && (
          <ProviderInstanceIcon
            driverKind={provider.driver}
            displayName={providerName(id)}
            size="compact"
          />
        )}
        <span className="truncate">{providerName(id)}</span>
      </span>
    );
  };
  const term = search.trim();
  const visible = skills.filter((skill) => matchesSkill(skill, search, activeFilter));
  const filtered = Boolean(term || activeFilter);
  // Group before filtering, so a search never moves a skill to another group.
  const sections = groupSkills(skills, providers ?? [], root)
    .map((section) => ({
      ...section,
      skills: section.skills.filter((skill) => visible.includes(skill)),
    }))
    .filter((section) => section.skills.length > 0);
  const [toggled, setToggled] = useState<ReadonlySet<string>>(() => new Set());
  const overrides = projectId
    ? settings?.projectSettingsOverrides[projectId]?.disabledSkills
    : undefined;
  const disabled = !settings || !canWrite || locked || saving || query.isPending;
  function save(name: string, enabled: boolean) {
    if (!settings || disabled) return;
    setSaving(true);
    void update({
      environmentId,
      input: { patch: skillPatch(settings, projectId, [name], enabled) },
    }).finally(() => setSaving(false));
  }
  async function saveGroup(group: readonly AgentToolsSkill[], enabled: boolean, undo = false) {
    // Undo can run after this list has closed or other settings have changed, so read them again.
    const latest = appAtomRegistry.get(serverEnvironment.settingsValueAtom(environmentId));
    if (!latest) return;
    const names = group.map((skill) => skill.name);
    setSaving(true);
    const result = await update({
      environmentId,
      input: { patch: skillPatch(latest, projectId, names, enabled) },
    });
    setSaving(false);
    const count = `${names.length} ${names.length === 1 ? "skill" : "skills"}`;
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: `Couldn’t turn ${enabled ? "on" : "off"} ${count}`,
      });
      return;
    }
    if (undo) return;
    const affected = new Set(
      group.flatMap((skill) => skillSwitchReach(skill, providers ?? []).hides.map(providerName)),
    );
    const id = toastManager.add({
      type: "success",
      title: `Turned ${enabled ? "on" : "off"} ${count}`,
      description: `${projectId ? scopeLabel : environmentLabel} · ${providerNames.format(affected)}`,
      actionProps: {
        children: "Undo",
        onClick: () => {
          toastManager.close(id);
          void saveGroup(group, !enabled, true);
        },
      },
    });
  }
  return (
    <>
      <SettingsPageContainer showScope={false}>
        <div className="flex items-center gap-2 px-3 sm:px-4">
          <InputGroup className="min-w-0 flex-1">
            <InputGroupAddon>
              <SearchIcon aria-hidden />
            </InputGroupAddon>
            <InputGroupInput
              type="search"
              aria-label="Search skills"
              placeholder="Search skills…"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </InputGroup>
          {skills.length > 0 && (
            <Select<string>
              value={activeFilter}
              onValueChange={(value) => {
                if (value !== null) setFilter(value);
              }}
            >
              <SelectTrigger
                aria-label="Filter by provider"
                className="w-auto min-w-40 max-w-[45%]"
              >
                <SelectValue>
                  {activeFilter ? providerOption(activeFilter) : "All providers"}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {["" as const, ...ids].map((id) => (
                  <SelectItem key={id} value={id}>
                    <span className="flex items-center gap-2">
                      {id ? providerOption(id) : "All providers"}
                      <span className="text-xs text-muted-foreground tabular-nums">
                        {skills.filter((skill) => matchesSkill(skill, search, id)).length}
                      </span>
                    </span>
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          )}
          <Button
            variant="outline"
            size="icon-sm"
            aria-label="Refresh skills"
            disabled={query.isPending}
            onClick={query.refresh}
          >
            <RefreshIcon refreshing={query.isPending} />
          </Button>
        </div>
        <div className="space-y-2 px-3 sm:px-4">
          <h2 className="flex items-center gap-2 text-base font-semibold">
            <EnvironmentMachineIcon
              kind={resolveEnvironmentMachineKind(config)}
              className="size-4 text-muted-foreground"
              aria-hidden
            />
            {environmentLabel}
          </h2>
          <p className="text-xs text-muted-foreground">
            Changes apply when an agent session next starts. Turning a skill off doesn’t delete its
            files.
          </p>
          {(!canWrite || locked) && (
            <p className="text-xs text-muted-foreground">
              {!canWrite
                ? "This connection lacks permission to change settings on the selected environment."
                : policy
                  ? `Managed by ${policy.organization}.`
                  : "Managed by your organization."}
            </p>
          )}
        </div>
        {query.error ? (
          <p role="alert">{query.error}</p>
        ) : !query.data ? (
          <ToolsLoading label="Loading skills" />
        ) : !visible.length ? (
          <div className="flex flex-wrap items-center gap-3 px-4 text-sm text-muted-foreground">
            <p className="wrap-anywhere">
              {filtered
                ? `No ${activeFilter ? providerName(activeFilter) + " " : ""}skills${term ? ` match “${term}”` : ""}.`
                : "No skills found."}
            </p>
            {filtered && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setSearch("");
                  setFilter("");
                }}
              >
                Clear filters
              </Button>
            )}
          </div>
        ) : (
          sections.map((section) => {
            const single = section.providers?.length === 1;
            const hint = [section.hint, ...(section.providers ?? []).map(providerName)]
              .filter(Boolean)
              .join(" · ");
            // Filtered groups stay open so every match is visible.
            const expanded = filtered || (section.collapsed ?? false) === toggled.has(section.id);
            const switchable = section.skills.filter(
              (skill) => skillSwitchReach(skill, providers ?? []).hides.length > 0,
            );
            return (
              <section key={section.id} className="space-y-3 @container/skills">
                <h3 className="flex flex-wrap items-center gap-2 px-3 text-sm text-muted-foreground sm:px-4">
                  <button
                    type="button"
                    aria-expanded={expanded}
                    disabled={filtered}
                    className="flex min-w-0 cursor-pointer flex-wrap items-center gap-2 rounded-sm text-start outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default disabled:text-muted-foreground"
                    onClick={() => {
                      const next = new Set(toggled);
                      if (!next.delete(section.id)) next.add(section.id);
                      setToggled(next);
                    }}
                  >
                    {!filtered && (
                      <ChevronRightIcon
                        aria-hidden
                        className={expanded ? "size-3.5 rotate-90" : "size-3.5"}
                      />
                    )}
                    {section.providers?.map((id) => {
                      const provider = byId.get(id);
                      return (
                        provider && (
                          <ProviderInstanceIcon
                            key={id}
                            driverKind={provider.driver}
                            displayName={providerName(id)}
                            size="compact"
                          />
                        )
                      );
                    })}
                    <span className="wrap-anywhere">
                      {section.title} · {section.skills.length}
                    </span>
                    <span className="text-xs">{hint}</span>
                  </button>
                  {switchable.length > 1 && (
                    <span className="ms-auto flex gap-1">
                      {[false, true].map((enabled) => {
                        const group = switchable.filter(
                          (skill) => skill.settingsEnabled !== enabled,
                        );
                        const action = enabled ? "on" : "off";
                        const text = filtered
                          ? `Turn ${action} ${group.length} shown`
                          : `Turn all ${action}`;
                        return (
                          group.length > 0 && (
                            <Button
                              key={action}
                              size="xs"
                              variant="ghost"
                              aria-label={`${text}: ${section.title}${hint && `, ${hint}`}`}
                              disabled={disabled}
                              onClick={() => void saveGroup(group, enabled)}
                            >
                              {text}
                            </Button>
                          )
                        );
                      })}
                    </span>
                  )}
                </h3>
                {expanded && (
                  <SettingsGroup
                    className={
                      single
                        ? "@min-[32rem]/skills:grid @min-[32rem]/skills:grid-cols-[25%_minmax(0,1fr)_auto]"
                        : "@min-[32rem]/skills:grid @min-[32rem]/skills:grid-cols-[25%_minmax(0,1fr)_fit-content(32%)_auto]"
                    }
                  >
                    <div className="hidden col-span-full grid-cols-subgrid gap-3 px-4 py-2 text-xs text-muted-foreground/75 @min-[32rem]/skills:grid">
                      <span>Skill</span>
                      <span>Description</span>
                      {!single && <span>Providers</span>}
                    </div>
                    {section.skills.map((skill) => {
                      const reach = skillSwitchReach(skill, providers ?? []);
                      const overridden = Object.keys(overrides ?? {}).some(
                        (name) => name.toLowerCase() === skill.name.toLowerCase(),
                      );
                      return (
                        <div
                          key={skill.name}
                          className="relative flex min-h-11 items-center gap-3 px-3 py-2 hover:bg-accent/50 sm:px-4 @min-[32rem]/skills:grid @min-[32rem]/skills:col-span-full @min-[32rem]/skills:grid-cols-subgrid"
                        >
                          <button
                            type="button"
                            aria-label={`View ${skill.name}`}
                            className="absolute inset-0 cursor-pointer rounded-md focus-visible:ring-inset focus-visible:ring-2 focus-visible:ring-ring"
                            onClick={() => open(skill.name)}
                          />
                          <div className="pointer-events-none min-w-0 flex-1 @min-[32rem]/skills:contents">
                            <div className="min-w-0">
                              <p
                                className={
                                  skill.settingsEnabled || !reach.hides.length
                                    ? "truncate text-sm font-medium"
                                    : "truncate text-sm text-muted-foreground"
                                }
                              >
                                {skillRowName(skill.name, section.prefix)}
                              </p>
                              {projectId && (
                                <span className="text-xs text-muted-foreground">
                                  {overridden
                                    ? "Set for this project"
                                    : "Inherited from environment"}
                                </span>
                              )}
                            </div>
                            <p className="truncate text-xs text-muted-foreground">
                              {skill.description || "No description yet."}
                            </p>
                            {!single && (
                              <div className="flex min-w-0 flex-wrap gap-1">
                                {skill.providers.map((id) => {
                                  const item = byId.get(id);
                                  const title = item?.displayName ?? id;
                                  return (
                                    <span
                                      className="inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-xs text-muted-foreground"
                                      key={id}
                                    >
                                      {item && (
                                        <ProviderInstanceIcon
                                          driverKind={item.driver}
                                          displayName={title}
                                          size="compact"
                                        />
                                      )}
                                      {title}
                                      {skill.providers.length === 1 ? " only" : ""}
                                    </span>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                          <div className="pointer-events-none relative flex items-center justify-end gap-2 [&>*:not(svg)]:pointer-events-auto">
                            {overridden && settings && (
                              <Tooltip>
                                <TooltipTrigger
                                  render={
                                    <Button
                                      size="icon-sm"
                                      aria-label={`Reset ${skill.name} to the environment default`}
                                      variant="ghost"
                                      disabled={disabled}
                                      onClick={() =>
                                        save(
                                          skill.name,
                                          !isSkillDisabled(settings.disabledSkills, skill.name),
                                        )
                                      }
                                    >
                                      <RotateCcwIcon aria-hidden />
                                    </Button>
                                  }
                                />
                                <TooltipPopup>Reset to environment default</TooltipPopup>
                              </Tooltip>
                            )}
                            <SkillSwitch
                              reach={reach}
                              providerName={providerName}
                              label={skill.name}
                              checked={skill.settingsEnabled}
                              disabled={disabled}
                              onChange={(enabled) => save(skill.name, enabled)}
                            />
                            <ChevronRightIcon
                              aria-hidden
                              className="size-4 text-muted-foreground"
                            />
                          </div>
                        </div>
                      );
                    })}
                  </SettingsGroup>
                )}
              </section>
            );
          })
        )}
      </SettingsPageContainer>
      {selected && (
        <SkillDialog
          name={selected}
          choices={{ skills, providers: providers ?? [], open }}
          environmentName={
            <div className="flex min-w-0 items-center gap-2 text-muted-foreground">
              <EnvironmentMachineIcon
                kind={resolveEnvironmentMachineKind(config)}
                className="size-4 shrink-0"
                aria-hidden
              />
              <span className="truncate">{environmentLabel}</span>
            </div>
          }
          onClose={back}
          actions={
            details && (
              <label className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
                <span className="max-w-48 truncate">{scopeLabel}</span>
                <SkillSwitch
                  reach={skillSwitchReach(details, providers ?? [])}
                  providerName={providerName}
                  label={`Enable ${selected} · ${scopeLabel}`}
                  checked={details.settingsEnabled}
                  disabled={disabled}
                  onChange={(enabled) => save(selected, enabled)}
                />
              </label>
            )
          }
        >
          {(raw, setRaw) =>
            details ? (
              <SkillDetails
                key={selected}
                raw={raw}
                setRaw={setRaw}
                skill={details}
                environmentId={environmentId}
                root={root}
                initialProvider={activeFilter}
              />
            ) : (
              <SkillPage>
                {query.error ? (
                  <p role="alert">{query.error}</p>
                ) : query.isPending || !query.data ? (
                  <ToolsLoading label="Loading skill" />
                ) : (
                  <p role="status">
                    This skill is unavailable in the selected environment or project.
                  </p>
                )}
              </SkillPage>
            )
          }
        </SkillDialog>
      )}
    </>
  );
}
