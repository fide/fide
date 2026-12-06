import {
  AuthFilesystemWriteScope,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  isManagedSettingPath,
  resolveEnvironmentMachineKind,
  type EnvironmentId,
  type EnvironmentMachineKind,
  type McpGatewayServer,
  type McpServerConfig,
  mcpServerTransportSummary,
  type McpServerProjectOverride,
  type ProjectId,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import { isSkillDisabled } from "@t3tools/shared/agentTools";
import { mergeProjectDisabledSkills } from "@t3tools/shared/projectSettings";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import { FileCode2Icon, MoreHorizontalIcon, PlusIcon, SearchIcon } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";

import { EnvironmentPluginsSection } from "../plugins/EnvironmentPluginsSection";
import { FideMcpServerDialog } from "../plugins/FideMcpServerDialog";
import {
  FideMcpGatewaySignInControl,
  FideMcpGatewayStatus,
  useFideGatewayServers,
} from "../plugins/FideMcpGatewayRowControls";
import { FideToolsOverlaps, FideToolsPluginSkills } from "../plugins/FideToolsOverlaps";
import {
  FideCreateSkillDialog,
  useFideMcpServerInspector,
  useFideSkillInspector,
} from "../plugins/FideToolsInspector";
import { useFidePluginCount } from "../plugins/useFidePluginCount";
import { cn } from "~/lib/utils";
import { useManagedPolicy } from "~/state/managedPolicy";
import { formatEnvironmentQueryError } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentsWithScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { EnvironmentMachineIcon } from "~/components/EnvironmentMachineIcon";
import { ManagedControl, ManagedNotice } from "~/components/ManagedPolicy";
import { McpServerIcon } from "~/components/McpServerIcon";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "~/components/ui/input-group";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { RefreshIcon } from "~/components/ui/refresh-icon";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Switch } from "~/components/ui/switch";
import { toastManager } from "~/components/ui/toast";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import {
  type SkillEnvironment,
  useCheckoutScans,
  useEnvironmentProviders,
} from "./SkillEnvironments";
import { SkillListSection, type SkillListRow } from "./SkillList";
import { useSettingsScope } from "~/components/settings/SettingsScopeContext";
import {
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "~/components/settings/settingsLayout";
import { useSearchableSetting } from "~/components/settings/settingsSearch";
import { FIDE_MCP_SERVERS_SEARCH_ID } from "../settingsNav";
import {
  collectEnabledSkillProviders,
  collectSkillProviders,
  collectSkillRows,
  filterSkillRows,
  filterSkillRowsByProvider,
  groupSkillRows,
  listMcpServerRows,
  mcpServerEnabledPatch,
  type McpServerRow,
  projectOverridePatch,
  SKILL_GROUP_HINTS,
  SKILL_GROUP_LABELS,
  type SkillGroupKind,
  type SkillRow,
  skillsDisabledPatch,
  type ToolsTab,
} from "./toolsSettings.logic";

const EMPTY_PROVIDERS: ReadonlyArray<ServerProvider> = [];

type ToolsSettingsSnapshot = NonNullable<
  ReturnType<typeof useSettingsScope>["connectedEnvironments"][number]["serverConfig"]
>["settings"];

interface ToolsTarget {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly machineKind: EnvironmentMachineKind | null;
  readonly projectId: ProjectId | null;
  readonly cwd: string | null;
  readonly settings: ToolsSettingsSnapshot | undefined;
}

/**
 * The environments (or project checkouts) in scope. Under "All environments" or a
 * multi-environment project, each target renders in its own grouped section so every
 * switch and server edit applies only to the environment the user is looking at.
 */
function useToolsTargets(): ReadonlyArray<ToolsTarget> {
  const { scope, connectedEnvironments } = useSettingsScope();
  const connected = new Map(
    connectedEnvironments.map((environment) => [environment.environmentId, environment]),
  );
  if (scope.kind === "project" || scope.kind === "checkout") {
    return scope.members.flatMap((member) => {
      const environment = connected.get(member.environmentId);
      return environment
        ? [
            {
              key: `${member.environmentId}:${member.id}`,
              environmentId: member.environmentId,
              label: environment.label,
              machineKind: resolveEnvironmentMachineKind(environment.serverConfig),
              projectId: member.id,
              cwd: member.workspaceRoot,
              settings: environment.serverConfig?.settings,
            },
          ]
        : [];
    });
  }
  return connectedEnvironments.map((environment) => ({
    key: environment.environmentId,
    environmentId: environment.environmentId,
    label: environment.label,
    machineKind: resolveEnvironmentMachineKind(environment.serverConfig),
    projectId: null,
    cwd: null,
    settings: environment.serverConfig?.settings,
  }));
}

interface TargetAccess {
  readonly canWriteSettings: boolean;
  readonly canManageServers: boolean;
  readonly projectOwnsServer: boolean;
  readonly canWriteProjectEntry: boolean;
}

/**
 * Per-target write permissions. The server checks every write; this keeps controls honest
 * per environment. A project write resends the project's whole entry, so once a project
 * owns a server, any project write carries that server and needs provider management.
 */
function useToolsAccessLookup() {
  const { connectedEnvironments } = useSettingsScope();
  const writers = useEnvironmentsWithScope(connectedEnvironments, AuthSettingsWriteScope);
  const managers = useEnvironmentsWithScope(connectedEnvironments, AuthProvidersManageScope);
  return (target: ToolsTarget): TargetAccess => {
    const canWriteSettings = writers.has(target.environmentId);
    const canManageServers = managers.has(target.environmentId);
    const projectOwnsServer =
      target.projectId !== null &&
      Object.values(
        target.settings?.projectSettingsOverrides[target.projectId]?.mcpServers ?? {},
      ).some((server) => server.transport !== undefined);
    return {
      canWriteSettings,
      canManageServers,
      projectOwnsServer,
      canWriteProjectEntry: canWriteSettings && (!projectOwnsServer || canManageServers),
    };
  };
}

/**
 * Write a Tools change to one target: `apply` returns the patch for the environment key or
 * the project's entry. A patch replaces a whole list or entry, so it builds on what this page
 * last wrote, not the last push: a second click before the first save returns must not undo it.
 */
function usePersistToolsPatch() {
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "update tools",
  });
  const written = useRef(
    new Map<
      string,
      { readonly base: ToolsSettingsSnapshot; readonly next: ToolsSettingsSnapshot }
    >(),
  );
  return (
    target: ToolsTarget,
    apply: (input: {
      readonly settings: ToolsSettingsSnapshot;
      readonly projectId: ProjectId | null;
    }) => ServerSettingsPatch | null,
  ) => {
    const pushed = target.settings;
    if (!pushed) return;
    const pending = written.current.get(target.environmentId);
    // Once the server pushes newer settings, they are the base again.
    const settings = pending !== undefined && pending.base === pushed ? pending.next : pushed;
    const patch = apply({ settings, projectId: target.projectId });
    if (patch === null) return;
    written.current.set(target.environmentId, {
      base: pushed,
      next: applyServerSettingsPatch(settings, patch),
    });
    void updateSettings({ environmentId: target.environmentId, input: { patch } });
  };
}

function EnvironmentHeading({
  target,
  showCwd,
  action,
}: {
  readonly target: ToolsTarget;
  readonly showCwd: boolean;
  readonly action?: ReactNode;
}) {
  return (
    <div className="flex min-h-7 flex-wrap items-center justify-between gap-x-4 gap-y-1 px-3 sm:px-4">
      <div className="flex min-w-0 items-center gap-2">
        <h2 className="flex min-h-7 items-center gap-2 text-base font-semibold text-foreground">
          {target.machineKind ? (
            <EnvironmentMachineIcon
              aria-hidden
              kind={target.machineKind}
              className="size-4 shrink-0 text-muted-foreground"
            />
          ) : null}
          <span className="truncate">{target.label}</span>
        </h2>
        {showCwd && target.cwd ? (
          <span className="truncate font-mono text-xs text-muted-foreground">{target.cwd}</span>
        ) : null}
      </div>
      {action ? <div className="flex items-center justify-end">{action}</div> : null}
    </div>
  );
}

function TabCount({ count }: { readonly count: number }) {
  return <span className="ms-1 text-xs tabular-nums text-muted-foreground">{count}</span>;
}

/** Settings → Tools: plugins, MCP servers, and skills agents get, as three tabs. */
export function ToolsSettings({
  tab = "plugins",
  selectedPlugin,
  onSelectPlugin,
  onTabChange,
}: {
  readonly tab?: ToolsTab;
  readonly selectedPlugin?: string | undefined;
  readonly onSelectPlugin?: (
    name: string | undefined,
    environmentId?: EnvironmentId | null,
  ) => void;
  readonly onTabChange: (tab: ToolsTab) => void;
}) {
  const targets = useToolsTargets();
  const uniqueEnvironmentIds = [...new Set(targets.map((target) => target.environmentId))];
  const pluginCount = useFidePluginCount(uniqueEnvironmentIds);
  const environmentProviders = useEnvironmentProviders(
    targets.map((target) => ({ environmentId: target.environmentId, cwd: target.cwd })),
  );
  const mcpCount =
    targets.length > 0 && targets.every((target) => target.settings !== undefined)
      ? targets.reduce(
          (sum, target) =>
            sum +
            listMcpServerRows({
              environment: target.settings?.mcpServers ?? {},
              project:
                target.projectId === null
                  ? null
                  : (target.settings?.projectSettingsOverrides[target.projectId]?.mcpServers ?? {}),
            }).length,
          0,
        )
      : null;
  const skillsCount =
    targets.length > 0
      ? targets.reduce((sum, target) => {
          const providers =
            environmentProviders.find((entry) => entry.environmentId === target.environmentId)
              ?.providers ?? EMPTY_PROVIDERS;
          return sum + collectSkillRows(providers, target.cwd).length;
        }, 0)
      : null;

  // Each tab puts these at the start of its own toolbar row.
  const tabs = (
    <ToggleGroup
      aria-label="Tools"
      variant="segmented"
      value={[tab]}
      onValueChange={(next) => {
        const value = next[0];
        if (value === "plugins" || value === "mcp" || value === "skills") onTabChange(value);
      }}
    >
      <Toggle value="plugins">
        Plugins
        {pluginCount !== null ? <TabCount count={pluginCount} /> : null}
      </Toggle>
      <Toggle value="mcp">
        MCP servers
        {mcpCount !== null ? <TabCount count={mcpCount} /> : null}
      </Toggle>
      <Toggle value="skills">
        Skills
        {skillsCount !== null ? <TabCount count={skillsCount} /> : null}
      </Toggle>
    </ToggleGroup>
  );
  return (
    <SettingsPageContainer>
      {selectedPlugin === undefined ? (
        <p className="px-3 text-sm text-muted-foreground sm:px-4">
          Manage the MCP servers, skills, and plugins available to your agents.
        </p>
      ) : null}
      {tab === "plugins" ? (
        <EnvironmentPluginsSection
          tabs={tabs}
          selectedPlugin={selectedPlugin}
          {...(onSelectPlugin === undefined ? {} : { onSelectPlugin })}
        />
      ) : tab === "mcp" ? (
        <McpServersPanel tabs={tabs} />
      ) : (
        <SkillsPanel tabs={tabs} />
      )}
    </SettingsPageContainer>
  );
}

// ── Skills ───────────────────────────────────────────────────────────

function SkillsPanel({ tabs }: { tabs: ReactNode }) {
  const searchableSetting = useSearchableSetting();
  const { scope, connectedEnvironments } = useSettingsScope();
  const isProjectScope = scope.kind === "project" || scope.kind === "checkout";
  const targets = useToolsTargets();
  const grouped = targets.length > 1;
  const fileWriters = useEnvironmentsWithScope(connectedEnvironments, AuthFilesystemWriteScope);
  const duplicateEnvironment =
    new Set(targets.map((entry) => entry.environmentId)).size < targets.length;
  const environments: ReadonlyArray<SkillEnvironment> = targets.map((entry) => ({
    environmentId: entry.environmentId,
    cwd: entry.cwd,
  }));
  const environmentProviders = useEnvironmentProviders(environments);
  const accessFor = useToolsAccessLookup();
  const persist = usePersistToolsPatch();
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const [query, setQuery] = useState("");
  const [providerFilter, setProviderFilter] = useState<ProviderInstanceId | null>(null);
  const [rescanning, setRescanning] = useState(false);
  const [creatingSkill, setCreatingSkill] = useState<ToolsTarget | null>(null);
  const refreshing = useCheckoutScans(environments, environmentProviders) || rescanning;

  const targetSkills = targets.map((target) => {
    const providers =
      environmentProviders.find((entry) => entry.environmentId === target.environmentId)
        ?.providers ?? EMPTY_PROVIDERS;
    return {
      target,
      rows: collectSkillRows(providers, target.cwd),
      enabledProviders: collectEnabledSkillProviders(providers),
    };
  });
  const availableProviders = collectSkillProviders(targetSkills.flatMap((entry) => entry.rows));
  const activeProviderFilter =
    providerFilter !== null &&
    availableProviders.some((provider) => provider.instanceId === providerFilter)
      ? providerFilter
      : null;
  const activeProviderLabel =
    activeProviderFilter === null
      ? "All providers"
      : (availableProviders.find((provider) => provider.instanceId === activeProviderFilter)
          ?.displayName ?? "All providers");

  const rescan = async (scanTargets: ReadonlyArray<ToolsTarget> = targets) => {
    if (scanTargets.length === 0) return;
    setRescanning(true);
    await Promise.all(
      scanTargets.flatMap((target) => {
        const providers =
          environmentProviders.find((entry) => entry.environmentId === target.environmentId)
            ?.providers ?? EMPTY_PROVIDERS;
        return providers
          .filter((provider) => provider.enabled)
          .map((provider) =>
            refreshProviders({
              environmentId: target.environmentId,
              input: {
                instanceId: provider.instanceId,
                ...(target.cwd === null ? {} : { cwd: target.cwd }),
              },
            }),
          );
      }),
    );
    setRescanning(false);
  };
  const rescanEnvironment = (environmentId: EnvironmentId) =>
    void rescan(targets.filter((target) => target.environmentId === environmentId));
  const skillInspector = useFideSkillInspector({ onChanged: rescanEnvironment });
  const newSkillButton = (target: ToolsTarget) =>
    fileWriters.has(target.environmentId) ? (
      <Button size="sm" variant="outline" onClick={() => setCreatingSkill(target)}>
        <PlusIcon className="size-3.5" aria-hidden />
        New skill
      </Button>
    ) : undefined;
  const singleTarget = !grouped ? targets[0] : undefined;

  const anyProjectBlockedByOwnedServer = targets.some((target) => {
    const access = accessFor(target);
    return isProjectScope && access.canWriteSettings && !access.canWriteProjectEntry;
  });

  return (
    <>
      <SettingsSection
        {...searchableSetting("tools-skills")}
        hideTitle
        variant="plain"
        className="px-3 sm:px-4"
      >
        <div className="flex flex-wrap items-center gap-2">
          {tabs}
          <InputGroup className="min-w-48 flex-1">
            <InputGroupAddon>
              <SearchIcon />
            </InputGroupAddon>
            <InputGroupInput
              size="sm"
              placeholder="Search skills…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              aria-label="Search skills"
            />
          </InputGroup>
          {availableProviders.length > 1 ? (
            <Select
              value={activeProviderFilter ?? "__all__"}
              onValueChange={(value) => {
                setProviderFilter(
                  value === null || value === "__all__" ? null : (value as ProviderInstanceId),
                );
              }}
            >
              <SelectTrigger
                size="sm"
                className="w-auto min-w-36"
                aria-label="Filter by provider"
              >
                <SelectValue>{activeProviderLabel}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end">
                <SelectItem value="__all__">All providers</SelectItem>
                {availableProviders.map((provider) => (
                  <SelectItem key={provider.instanceId} value={provider.instanceId}>
                    {provider.displayName}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null}
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="icon-sm"
                  variant="outline"
                  aria-label={refreshing ? "Rescanning skills" : "Rescan skills"}
                  disabled={refreshing || targets.length === 0}
                  onClick={() => void rescan()}
                />
              }
            >
              <RefreshIcon refreshing={refreshing} />
            </TooltipTrigger>
            <TooltipPopup side="top">
              Rescan skill folders
            </TooltipPopup>
          </Tooltip>
          {singleTarget ? newSkillButton(singleTarget) : null}
        </div>
      </SettingsSection>
      {targets.length === 0 ? (
        <SettingsSection title="Skills">
          <SettingsRow title="No connected environments" />
        </SettingsSection>
      ) : (
        targetSkills.map(({ target, rows, enabledProviders }) => {
          const access = accessFor(target);
          const canWrite = isProjectScope ? access.canWriteProjectEntry : access.canWriteSettings;
          const envDisabled = target.settings?.disabledSkills ?? [];
          const projectDisabledOverrides =
            target.projectId === null
              ? undefined
              : target.settings?.projectSettingsOverrides[target.projectId]?.disabledSkills;
          const effectiveDisabled =
            projectDisabledOverrides === undefined
              ? envDisabled
              : mergeProjectDisabledSkills(envDisabled, projectDisabledOverrides);
          const providerRows = filterSkillRowsByProvider(rows, activeProviderFilter);
          const groups = groupSkillRows(filterSkillRows(providerRows, query));
          const totals = new Map<SkillGroupKind, number>();
          for (const row of providerRows) totals.set(row.group, (totals.get(row.group) ?? 0) + 1);

          const setSkillsDisabled = (skillRows: ReadonlyArray<SkillRow>, disabled: boolean) =>
            persist(target, ({ settings, projectId }) =>
              skillsDisabledPatch(
                settings,
                projectId,
                skillRows.map((row) => row.name),
                disabled,
              ),
            );
          const isOverridden = (name: string) =>
            isProjectScope &&
            Object.keys(projectDisabledOverrides ?? {}).some(
              (entry) => entry.toLowerCase() === name.toLowerCase(),
            );
          const listItem = (row: SkillRow): SkillListRow => ({
            row,
            disabled: isSkillDisabled(effectiveDisabled, row.name),
            overridden: isOverridden(row.name),
          });

          const body =
            rows.length === 0 ? (
              <SettingsSection title="Skills" hideTitle={grouped}>
                <SettingsRow
                  title={refreshing ? "Loading skills…" : "No skills yet"}
                  description={
                    refreshing
                      ? undefined
                      : "Agents load skills from folders like ~/.agents/skills and .claude/skills. Put one there and rescan."
                  }
                />
              </SettingsSection>
            ) : groups.length === 0 ? (
              <SettingsSection title="Skills" hideTitle={grouped}>
                <SettingsRow
                  title={
                    query.trim()
                      ? `No skills match “${query.trim()}”`
                      : `No skills for ${activeProviderLabel}`
                  }
                />
              </SettingsSection>
            ) : (
              groups.map(({ group, rows: groupRows }) => (
                <SkillListSection
                  key={group}
                  title={SKILL_GROUP_LABELS[group]}
                  hint={SKILL_GROUP_HINTS[group]}
                  total={totals.get(group) ?? groupRows.length}
                  items={groupRows.map(listItem)}
                  emptyText="No matching skills."
                  canWrite={canWrite}
                  enabledProviders={enabledProviders}
                  onToggle={(skillRows, enabled) => setSkillsDisabled(skillRows, !enabled)}
                  onInspect={(row) => {
                    const skillPath = row.paths[0];
                    if (skillPath === undefined) return;
                    skillInspector.open({
                      environmentId: target.environmentId,
                      projectId: target.projectId,
                      name: row.name,
                      skillPath,
                      canWriteFiles: fileWriters.has(target.environmentId),
                    });
                  }}
                />
              ))
            );

          const pluginSkills = (
            <FideToolsPluginSkills
              environmentId={target.environmentId}
              projectId={target.projectId}
              query={query}
            />
          );

          if (!grouped) {
            return (
              <div key={target.key} className="space-y-6">
                {body}
                {pluginSkills}
              </div>
            );
          }
          return (
            <div key={target.key} className="space-y-3">
              <EnvironmentHeading
                target={target}
                showCwd={duplicateEnvironment}
                action={newSkillButton(target)}
              />
              <div className="space-y-4">
                {body}
                {pluginSkills}
              </div>
            </div>
          );
        })
      )}
      {anyProjectBlockedByOwnedServer ? (
        <p className="px-3 text-xs text-muted-foreground sm:px-4">
          This project has its own MCP servers, so changing its skill switches needs permission to
          manage providers on that environment.
        </p>
      ) : null}
      <p className="px-3 text-xs text-muted-foreground sm:px-4">
        Skill switches apply to new Claude, Codex, and OpenCode sessions.
      </p>
      {skillInspector.dialog}
      {creatingSkill !== null ? (
        <FideCreateSkillDialog
          open
          onOpenChange={(open) => {
            if (!open) setCreatingSkill(null);
          }}
          environmentId={creatingSkill.environmentId}
          scope={isProjectScope && creatingSkill.cwd !== null ? "project" : "personal"}
          cwd={creatingSkill.cwd}
          scopeLabel={
            (scope.kind === "project" || scope.kind === "checkout") && creatingSkill.cwd !== null
              ? grouped
                ? `${scope.group.displayName} (${creatingSkill.label})`
                : scope.group.displayName
              : creatingSkill.label
          }
          onCreated={() => rescanEnvironment(creatingSkill.environmentId)}
        />
      ) : null}
    </>
  );
}

// ── MCP servers ──────────────────────────────────────────────────────

type ServerEditor =
  | { readonly mode: "add"; readonly target: ToolsTarget }
  | { readonly mode: "edit"; readonly target: ToolsTarget; readonly row: McpServerRow };

interface PendingRemoval {
  readonly target: ToolsTarget;
  readonly row: McpServerRow;
}

function McpServersPanel({ tabs }: { tabs: ReactNode }) {
  const searchableSetting = useSearchableSetting();
  const { scope } = useSettingsScope();
  const isProjectScope = scope.kind === "project" || scope.kind === "checkout";
  const targets = useToolsTargets();
  const grouped = targets.length > 1;
  const duplicateEnvironment =
    new Set(targets.map((entry) => entry.environmentId)).size < targets.length;
  const persist = usePersistToolsPatch();
  const signOut = useAtomCommand(serverEnvironment.mcpGatewaySignOut, { reportFailure: false });
  const accessFor = useToolsAccessLookup();
  const [editor, setEditor] = useState<ServerEditor | null>(null);
  const [removing, setRemoving] = useState<PendingRemoval | null>(null);
  const [removingBusy, setRemovingBusy] = useState(false);
  const [signInNext, setSignInNext] = useState<{
    readonly environmentId: EnvironmentId;
    readonly name: string;
  } | null>(null);
  const serverInspector = useFideMcpServerInspector();
  const inspectServer = (target: ToolsTarget, row: McpServerRow) =>
    serverInspector.open({
      environmentId: target.environmentId,
      projectId: target.projectId,
      serverName: row.name,
      transportSummary: mcpServerTransportSummary(row.config.transport),
    });

  /** Each target's own servers at this scope. */
  const serversAt = (settings: ToolsSettingsSnapshot, targetProject: ProjectId | null) =>
    targetProject === null
      ? settings.mcpServers
      : (settings.projectSettingsOverrides[targetProject]?.mcpServers ?? {});

  const addServer = (target: ToolsTarget, name: string, config: McpServerConfig) => {
    persist(target, ({ settings, projectId }) => {
      if (projectId === null) {
        return { mcpServers: { [name]: config } };
      }
      return projectOverridePatch(settings, projectId, "mcpServers", {
        ...serversAt(settings, projectId),
        [name]: config,
      });
    });
    if (target.projectId === null && config.transport.type === "http") {
      setSignInNext({ environmentId: target.environmentId, name });
    }
  };

  const editServer = async (
    target: ToolsTarget,
    previousRow: McpServerRow,
    name: string,
    config: McpServerConfig,
  ) => {
    const previous = previousRow.config.transport;
    const moved =
      target.projectId === null &&
      previous.type === "http" &&
      (name !== previousRow.name ||
        config.transport.type !== "http" ||
        config.transport.url !== previous.url);
    if (moved) {
      const signedOut = await signOut({
        environmentId: target.environmentId,
        input: { server: previousRow.name },
      });
      if (signedOut._tag === "Failure") {
        toastManager.add({
          type: "error",
          title: `Couldn't sign out of ${previousRow.name}`,
          description: formatEnvironmentQueryError(signedOut.cause),
        });
        return;
      }
    }
    persist(target, ({ settings, projectId }) => {
      const existing = serversAt(settings, projectId);
      const saved = Object.hasOwn(existing, previousRow.name)
        ? existing[previousRow.name]
        : undefined;
      if (saved?.transport === undefined) return null;
      const server = { enabled: saved.enabled, transport: config.transport };
      if (projectId === null) {
        return {
          mcpServers: {
            ...(previousRow.name !== name ? { [previousRow.name]: null } : {}),
            [name]: server,
          },
        };
      }
      const entries: Record<string, McpServerProjectOverride> = { ...existing };
      if (previousRow.name !== name) delete entries[previousRow.name];
      entries[name] = server;
      return projectOverridePatch(settings, projectId, "mcpServers", entries);
    });
  };

  const setEnabled = (target: ToolsTarget, row: McpServerRow, enabled: boolean) =>
    persist(target, ({ settings, projectId }) =>
      mcpServerEnabledPatch(settings, projectId, row.name, enabled),
    );

  /** Drops the project's own server or its switch, or the environment's server. */
  const dropEntry = (target: ToolsTarget, row: McpServerRow) =>
    persist(target, ({ settings, projectId }) => {
      const existing = serversAt(settings, projectId);
      if (!Object.hasOwn(existing, row.name)) return null;
      if (projectId === null) return { mcpServers: { [row.name]: null } };
      const entries: Record<string, McpServerProjectOverride> = { ...existing };
      delete entries[row.name];
      return projectOverridePatch(settings, projectId, "mcpServers", entries);
    });

  const confirmRemove = async () => {
    if (!removing) return;
    const { target, row } = removing;
    if (target.projectId === null && row.config.transport.type === "http") {
      setRemovingBusy(true);
      const signedOut = await signOut({
        environmentId: target.environmentId,
        input: { server: row.name },
      });
      setRemovingBusy(false);
      if (signedOut._tag === "Failure") {
        toastManager.add({
          type: "error",
          title: `Couldn't remove ${row.name}`,
          description: formatEnvironmentQueryError(signedOut.cause),
        });
        return;
      }
    }
    dropEntry(target, row);
    setRemoving(null);
  };

  const singleTarget = !grouped ? targets[0] : undefined;
  const singleTargetCanEdit =
    singleTarget !== undefined &&
    accessFor(singleTarget).canWriteSettings &&
    accessFor(singleTarget).canManageServers;
  const anyMissingManagePermission = targets.some((target) => !accessFor(target).canManageServers);
  const anyMissingManageWithOwnedServer = targets.some((target) => {
    const access = accessFor(target);
    return !access.canManageServers && isProjectScope && access.projectOwnsServer;
  });

  const scopeLabelFor = (target: ToolsTarget) =>
    scope.kind === "project" || scope.kind === "checkout"
      ? grouped
        ? `${scope.group.displayName} (${target.label})`
        : scope.group.displayName
      : target.label;

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 sm:px-4">
        {tabs}
        {singleTarget && singleTargetCanEdit ? (
          <AddServerButton
            environmentId={singleTarget.environmentId}
            isProjectScope={isProjectScope}
            onClick={() => setEditor({ mode: "add", target: singleTarget })}
          />
        ) : null}
      </div>
      {targets.length === 0 ? (
        <SettingsSection
          {...searchableSetting(FIDE_MCP_SERVERS_SEARCH_ID)}
          title="MCP servers"
          hideTitle
        >
          <SettingsRow title="No connected environments" />
        </SettingsSection>
      ) : (
        targets.map((target, index) => (
          <McpTargetSection
            key={target.key}
            target={target}
            index={index}
            grouped={grouped}
            isProjectScope={isProjectScope}
            duplicateEnvironment={duplicateEnvironment}
            access={accessFor(target)}
            searchableSetting={searchableSetting}
            signInNext={signInNext?.environmentId === target.environmentId ? signInNext.name : null}
            onSignInNextHandled={() => setSignInNext(null)}
            onAdd={() => setEditor({ mode: "add", target })}
            onEdit={(row) => setEditor({ mode: "edit", target, row })}
            onRemove={(row) => setRemoving({ target, row })}
            onReset={(row) => dropEntry(target, row)}
            onEnabledChange={(row, enabled) => setEnabled(target, row, enabled)}
            onInspect={(row) => inspectServer(target, row)}
          />
        ))
      )}
      {anyMissingManagePermission && targets.length > 0 ? (
        <p className="px-3 text-xs text-muted-foreground sm:px-4">
          {anyMissingManageWithOwnedServer ? (
            "Adding, editing or removing servers, and switching servers for a project that has its own, needs permission to manage providers on that environment."
          ) : (
            "Adding, editing or removing servers needs permission to manage providers on that environment."
          )}
        </p>
      ) : null}
      <p className="px-3 text-xs text-muted-foreground sm:px-4">
        Servers you add here are given to Claude, Codex, Grok Build, OpenCode and ACP agents. Muse
        Code and Pi aren&apos;t supported yet. Changes apply to new agent sessions.
      </p>
      {editor ? (
        <FideMcpServerDialog
          key={
            editor.mode === "edit"
              ? `edit:${editor.target.key}:${editor.row.name}`
              : `add:${editor.target.key}`
          }
          open
          onOpenChange={(open) => {
            if (!open) setEditor(null);
          }}
          scopeLabel={scopeLabelFor(editor.target)}
          initial={
            editor.mode === "edit" ? { name: editor.row.name, config: editor.row.config } : null
          }
          takenNames={
            new Set(
              (editor.target.settings === undefined
                ? []
                : Object.entries(serversAt(editor.target.settings, editor.target.projectId))
                    .filter(([, entry]) => entry.transport !== undefined)
                    .map(([name]) => name)
              ).filter((name) => editor.mode === "add" || name !== editor.row.name),
            )
          }
          onSave={({ name, config }) => {
            if (editor.mode === "edit") {
              void editServer(editor.target, editor.row, name, config);
            } else {
              addServer(editor.target, name, config);
            }
            setEditor(null);
          }}
        />
      ) : null}
      {serverInspector.dialog}
      <AlertDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open && !removingBusy) setRemoving(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Remove {removing?.row.name}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              New agent sessions stop getting this server, and its stored secrets are deleted.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose
              disabled={removingBusy}
              render={<Button variant="outline" disabled={removingBusy} />}
            >
              Cancel
            </AlertDialogClose>
            <Button
              variant="destructive"
              disabled={removingBusy}
              onClick={() => void confirmRemove()}
            >
              Remove
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}

function AddServerButton({
  environmentId,
  isProjectScope,
  onClick,
}: {
  readonly environmentId: EnvironmentId;
  readonly isProjectScope: boolean;
  readonly onClick: () => void;
}) {
  const policy = useManagedPolicy(environmentId);
  const lockedReason =
    !isProjectScope && policy?.lockedSettings.includes("mcpServers")
      ? `Managed by ${policy.organization}.`
      : undefined;
  return (
    <ManagedControl reason={lockedReason}>
      <Button size="sm" variant="outline" onClick={onClick}>
        <PlusIcon className="size-3.5" aria-hidden />
        Add server
      </Button>
    </ManagedControl>
  );
}

function McpTargetSection({
  target,
  index,
  grouped,
  isProjectScope,
  duplicateEnvironment,
  access,
  searchableSetting,
  signInNext,
  onSignInNextHandled,
  onAdd,
  onEdit,
  onRemove,
  onReset,
  onEnabledChange,
  onInspect,
}: {
  readonly target: ToolsTarget;
  readonly index: number;
  readonly grouped: boolean;
  readonly isProjectScope: boolean;
  readonly duplicateEnvironment: boolean;
  readonly access: TargetAccess;
  readonly searchableSetting: ReturnType<typeof useSearchableSetting>;
  readonly signInNext: string | null;
  readonly onSignInNextHandled: () => void;
  readonly onAdd: () => void;
  readonly onEdit: (row: McpServerRow) => void;
  readonly onRemove: (row: McpServerRow) => void;
  readonly onReset: (row: McpServerRow) => void;
  readonly onEnabledChange: (row: McpServerRow, enabled: boolean) => void;
  readonly onInspect: (row: McpServerRow) => void;
}) {
  const gateway = useFideGatewayServers(target.environmentId, !isProjectScope);
  const policy = useManagedPolicy(target.environmentId);
  const managedNotice = policy && `Managed by ${policy.organization}.`;
  const lockedReason = (name: string) =>
    !isProjectScope && isManagedSettingPath(policy, `mcpServers.${name}`)
      ? managedNotice
      : undefined;

  const canEditServers = access.canWriteSettings && access.canManageServers;
  // The environment's own switch is part of the server definition.
  const canSwitchServers = isProjectScope ? access.canWriteProjectEntry : canEditServers;
  const editable = (row: McpServerRow) =>
    canEditServers && (!isProjectScope || row.origin === "project");
  const rows = listMcpServerRows({
    environment: target.settings?.mcpServers ?? {},
    project:
      target.projectId === null
        ? null
        : (target.settings?.projectSettingsOverrides[target.projectId]?.mcpServers ?? {}),
  });
  const ownRows = isProjectScope ? rows.filter((row) => row.origin === "project") : rows;
  const inheritedRows = isProjectScope ? rows.filter((row) => row.origin !== "project") : [];

  const addButton = canEditServers ? (
    <AddServerButton
      environmentId={target.environmentId}
      isProjectScope={isProjectScope}
      onClick={onAdd}
    />
  ) : undefined;

  const ownSection = (
    <SettingsSection
      {...(index === 0 ? searchableSetting(FIDE_MCP_SERVERS_SEARCH_ID) : {})}
      title={
        grouped && !isProjectScope
          ? target.label
          : isProjectScope
            ? "This project"
            : "MCP servers"
      }
      hideTitle={!isProjectScope && !grouped}
      icon={
        grouped && !isProjectScope && target.machineKind ? (
          <EnvironmentMachineIcon
            aria-hidden
            kind={target.machineKind}
            className="size-4 shrink-0 text-muted-foreground"
          />
        ) : undefined
      }
      headerAction={grouped && !isProjectScope ? addButton : undefined}
    >
      {ownRows.length === 0 ? (
        <SettingsRow
          title={
            target.settings === undefined
              ? "Loading servers…"
              : isProjectScope
                ? "No servers just for this project"
                : "No servers yet"
          }
          description={
            isProjectScope
              ? "Add one here to give only this project's agents a server, or to point a shared server at a different account."
              : "Servers added here reach every agent, next to the servers each agent already loads from its own config."
          }
        />
      ) : (
        ownRows.map((row) => (
          <McpServerSettingsRow
            key={row.name}
            environmentId={target.environmentId}
            row={row}
            gatewayServer={!isProjectScope ? gateway.byName.get(row.name) : undefined}
            lockedReason={lockedReason(row.name)}
            signInNext={!isProjectScope && signInNext === row.name}
            onSignInNextHandled={onSignInNextHandled}
            onRecheck={gateway.refresh}
            canSwitch={canSwitchServers}
            canEdit={editable(row)}
            onEnabledChange={(enabled) => onEnabledChange(row, enabled)}
            onEdit={() => onEdit(row)}
            onRemove={() => onRemove(row)}
            onInspect={() => onInspect(row)}
          />
        ))
      )}
    </SettingsSection>
  );

  const inheritedSection =
    isProjectScope && inheritedRows.length > 0 ? (
      <SettingsSection
        title="Inherited"
      >
        {inheritedRows.map((row) => (
          <McpServerSettingsRow
            key={row.name}
            environmentId={target.environmentId}
            row={row}
            canSwitch={canSwitchServers}
            canEdit={false}
            onEnabledChange={(enabled) => onEnabledChange(row, enabled)}
            onInspect={() => onInspect(row)}
            {...(row.origin === "project-switch" ? { onReset: () => onReset(row) } : {})}
          />
        ))}
      </SettingsSection>
    ) : null;

  const overlaps = (
    <FideToolsOverlaps environmentId={target.environmentId} projectId={target.projectId} />
  );

  if (grouped && isProjectScope) {
    return (
      <div className="space-y-3">
        <EnvironmentHeading target={target} showCwd={duplicateEnvironment} action={addButton} />
        <div className="space-y-4">
          {ownSection}
          {inheritedSection}
          {overlaps}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {ownSection}
      {inheritedSection}
      {overlaps}
    </div>
  );
}

function McpServerSettingsRow({
  environmentId,
  row,
  gatewayServer,
  lockedReason,
  signInNext = false,
  onSignInNextHandled,
  onRecheck,
  canSwitch,
  canEdit,
  onEnabledChange,
  onEdit,
  onRemove,
  onReset,
  onInspect,
}: {
  readonly environmentId: EnvironmentId;
  readonly row: McpServerRow;
  readonly gatewayServer?: McpGatewayServer | undefined;
  readonly lockedReason?: string | undefined;
  readonly signInNext?: boolean;
  readonly onSignInNextHandled?: () => void;
  readonly onRecheck?: () => void;
  readonly canSwitch: boolean;
  readonly canEdit: boolean;
  readonly onEnabledChange: (enabled: boolean) => void;
  readonly onEdit?: () => void;
  readonly onRemove?: () => void;
  readonly onReset?: () => void;
  readonly onInspect: () => void;
}) {
  const transport = row.config.transport;
  const gatewayStatus =
    gatewayServer !== undefined ? (
      <FideMcpGatewayStatus server={gatewayServer} config={row.config} />
    ) : null;
  const status =
    gatewayStatus !== null || lockedReason !== undefined ? (
      <div className="grid gap-1">
        {gatewayStatus}
        {lockedReason !== undefined ? <ManagedNotice>{lockedReason}</ManagedNotice> : null}
      </div>
    ) : undefined;
  return (
    <SettingsRow
      title={
        <span className="flex min-w-0 items-center gap-1.5">
          <McpServerIcon icon={gatewayServer?.icon} command={transport.type === "stdio"} />
          <span className="truncate">{row.name}</span>
          <Badge variant="outline" size="sm">
            {transport.type === "stdio"
              ? "Command"
              : "URL"}
          </Badge>
          {row.replacesEnvironment ? (
            <Badge variant="info" size="sm">
              Replaces environment&apos;s
            </Badge>
          ) : null}
          {row.origin === "project-switch" ? (
            <Badge variant="info" size="sm">
              {row.config.enabled ? "On for this project" : "Off for this project"}
            </Badge>
          ) : null}
        </span>
      }
      description={
        <span className="break-all font-mono">{mcpServerTransportSummary(transport)}</span>
      }
      status={status}
      className={cn(!row.config.enabled && "[&_h3]:text-muted-foreground")}
      control={
        <span className="flex items-center gap-2">
          {gatewayServer !== undefined && onSignInNextHandled && onRecheck ? (
            <FideMcpGatewaySignInControl
              environmentId={environmentId}
              server={gatewayServer}
              signInNext={signInNext}
              onSignInNextHandled={onSignInNextHandled}
              onRecheck={onRecheck}
            />
          ) : null}
          {onReset ? (
            <Button size="xs" variant="ghost" onClick={onReset} disabled={!canSwitch}>
              Reset
            </Button>
          ) : null}
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="icon-sm"
                  variant="ghost-muted"
                  aria-label={`Inspect ${row.name} tools and code`}
                  onClick={onInspect}
                />
              }
            >
              <FileCode2Icon className="size-4" />
            </TooltipTrigger>
            <TooltipPopup side="top">Inspect tools and code</TooltipPopup>
          </Tooltip>
          {canEdit && onEdit && onRemove ? (
            <Menu>
              <ManagedControl reason={lockedReason}>
                <MenuTrigger
                  render={
                    <Button
                      size="icon-sm"
                      variant="ghost-muted"
                      aria-label={`${row.name} options`}
                    />
                  }
                >
                  <MoreHorizontalIcon className="size-4" />
                </MenuTrigger>
              </ManagedControl>
              <MenuPopup align="end">
                <MenuItem onClick={onEdit}>
                  Edit
                </MenuItem>
                <MenuItem variant="destructive" onClick={onRemove}>
                  Remove
                </MenuItem>
              </MenuPopup>
            </Menu>
          ) : null}
          <ManagedControl reason={lockedReason}>
            <Switch
              aria-label={`${row.name} server`}
              checked={row.config.enabled}
              disabled={!canSwitch}
              onCheckedChange={onEnabledChange}
            />
          </ManagedControl>
        </span>
      }
    />
  );
}
