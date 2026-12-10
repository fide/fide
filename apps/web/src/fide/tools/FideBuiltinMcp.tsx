import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  AuthSettingsWriteScope,
  isManagedSettingPath,
  type FideBuiltinToolDisplayGroupId,
  type FideBuiltinToolGroupInfo,
  type FideBuiltinToolsConfig,
  type FideBuiltinToolsPolicyResult,
  type FideBuiltinToolsSetPolicyInput,
  type FidePluginMcpTool,
  type ProjectId,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { useMessages } from "gt-react";
import { ChevronRightIcon, SearchIcon } from "lucide-react";
import { useContext, useId, useState } from "react";

import { ManagedControl } from "~/components/ManagedPolicy";
import { McpServerIcon } from "~/components/McpServerIcon";
import { SettingsScopeSentence } from "~/components/settings/SettingsScopeSentence";
import { SettingResetButton } from "~/components/settings/settingsLayout";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "~/components/ui/input-group";
import { Spinner } from "~/components/ui/spinner";
import { Switch } from "~/components/ui/switch";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";
import { useProjects } from "~/state/entities";
import type { EnvironmentPresentation } from "~/state/environments";
import { useManagedPolicy } from "~/state/managedPolicy";
import { formatEnvironmentQueryError } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";

import { FideToolsDetailPage } from "../plugins/FideToolsDetailPage";
import { McpToolDetails } from "../plugins/McpToolDetails";
import {
  builtinToolsPolicy,
  isUnsupportedBuiltinToolsRpc,
  setBuiltinToolsPolicyCommand,
} from "./builtinToolsCommands";
import {
  buildCapabilityPatch,
  buildCapabilityResetPatch,
  buildGroupResetPatch,
  buildGroupTogglePatch,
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
  type BuiltInCapabilityKey,
  type ProjectSummary,
} from "./builtinToolsSection.logic";

export const FIDE_BUILTIN_MCP_SERVER_NAME = "Fide";

function useSaveBuiltinPolicy(environment: EnvironmentPresentation, projectId: ProjectId | null) {
  const environmentId = environment.environmentId;
  const registry = useContext(RegistryContext);
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const setPolicy = useAtomCommand(setBuiltinToolsPolicyCommand, {
    label: "update built-in tools",
  });
  // One save at a time: each patch is built from the policy shown, so a second click before
  // the first save returns would undo it.
  const [busy, setBusy] = useState(false);

  const savePolicy = async (patch: FideBuiltinToolsSetPolicyInput["patch"]) => {
    setBusy(true);
    const outcome = await setPolicy({
      environmentId,
      input: { ...(projectId === null ? {} : { projectId }), patch },
    });
    if (outcome._tag === "Success") {
      registry.refresh(builtinToolsPolicy({ environmentId, input: {} }));
    }
    setBusy(false);
  };

  return { canWrite, busy, setBusy, savePolicy };
}

function capabilityKeyForGroup(
  groupId: FideBuiltinToolDisplayGroupId,
): BuiltInCapabilityKey | undefined {
  if (groupId === "browser") return "enableAgentBrowserAccess";
  if (groupId === "device") return "enableAgentDeviceAccess";
  return undefined;
}

function resolveDisplayGroupState(
  group: FideBuiltinToolGroupInfo,
  config: FideBuiltinToolsConfig,
  settings: NonNullable<EnvironmentPresentation["serverConfig"]>["settings"] | undefined,
  projectId: ProjectId | null,
): { readonly enabled: boolean; readonly isOverridden: boolean } {
  if (group.id === "browser" || group.id === "device") {
    if (settings === undefined) return { enabled: true, isOverridden: false };
    return resolveCapability(
      settings,
      projectId,
      group.id === "browser" ? "enableAgentBrowserAccess" : "enableAgentDeviceAccess",
    );
  }
  return resolveGroupEnabled(config, projectId, group.id);
}

function groupToolsOf(group: FideBuiltinToolGroupInfo): ReadonlyArray<FidePluginMcpTool> {
  if (group.toolDetails !== undefined && group.toolDetails.length > 0) {
    return group.toolDetails;
  }
  return group.tools.map((name) => ({ name, modelName: name }));
}

function summarizePolicy(
  policy: FideBuiltinToolsPolicyResult,
  settings: NonNullable<EnvironmentPresentation["serverConfig"]>["settings"] | undefined,
  projectId: ProjectId | null,
) {
  const server = resolveServerEnabled(policy.config, projectId);
  const restrict = resolveRestrictToProject(policy.config, projectId);
  let total = 0;
  let active = 0;
  for (const group of policy.groups) {
    const groupState = resolveDisplayGroupState(group, policy.config, settings, projectId);
    const locked = isGroupLockedByRestriction(group, restrict.value);
    for (const toolName of group.tools) {
      total += 1;
      const toolState = resolveToolEnabled(policy.config, projectId, toolName);
      if (server.enabled && groupState.enabled && !locked && toolState.enabled) {
        active += 1;
      }
    }
  }
  return { server, total, active };
}

/**
 * Row for the built-in `Fide` MCP server inside Settings → Tools → MCP servers.
 * Stock T3 Code servers have no built-in tool policy, so this renders nothing for them.
 */
export function FideBuiltinMcpRow({
  environment,
  projectId,
  onInspect,
}: {
  readonly environment: EnvironmentPresentation;
  readonly projectId: ProjectId | null;
  readonly onInspect: () => void;
}) {
  if (!shouldShowBuiltInTools(environment)) return null;
  return (
    <FideBuiltinMcpRowLoaded
      environment={environment}
      projectId={projectId}
      onInspect={onInspect}
    />
  );
}

function useEnvironmentProjectSummaries(
  environmentId: EnvironmentPresentation["environmentId"],
): ReadonlyArray<ProjectSummary> {
  return useProjects()
    .filter((project) => project.environmentId === environmentId)
    .map((project) => ({ id: project.id, name: project.title }));
}

function OverrideChip({
  label,
  tooltip,
}: {
  readonly label: string;
  readonly tooltip?: string | undefined;
}) {
  if (tooltip === undefined) {
    return (
      <Badge variant="info" size="sm">
        {label}
      </Badge>
    );
  }
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span className="inline-flex shrink-0">
            <Badge variant="info" size="sm">
              {label}
            </Badge>
          </span>
        }
      />
      <TooltipPopup side="top">{tooltip}</TooltipPopup>
    </Tooltip>
  );
}

function FideBuiltinMcpRowLoaded({
  environment,
  projectId,
  onInspect,
}: {
  readonly environment: EnvironmentPresentation;
  readonly projectId: ProjectId | null;
  readonly onInspect: () => void;
}) {
  const result = useAtomValue(
    builtinToolsPolicy({ environmentId: environment.environmentId, input: {} }),
  );
  const { canWrite, busy, savePolicy } = useSaveBuiltinPolicy(environment, projectId);
  const envProjects = useEnvironmentProjectSummaries(environment.environmentId);
  const isProject = projectId !== null;
  const settings = environment.serverConfig?.settings;

  const loaded = AsyncResult.isSuccess(result) ? result.value : undefined;
  const unsupported = AsyncResult.isFailure(result) && isUnsupportedBuiltinToolsRpc(result.cause);
  const summary = loaded ? summarizePolicy(loaded, settings, projectId) : undefined;
  const projectOverrideCount =
    loaded !== undefined && projectId !== null
      ? countProjectOverrides(loaded.config, settings, loaded.groups, projectId)
      : 0;
  const overridingProjects =
    loaded !== undefined && projectId === null
      ? projectsOverridingFideServer(loaded.config, settings, loaded.groups, envProjects)
      : [];
  const envOverrideChip =
    overridingProjects.length > 0 ? formatProjectOverrideSummary(overridingProjects) : undefined;
  const enabled = summary?.server.enabled ?? true;
  const disabled = !canWrite || busy || loaded === undefined;

  const subtitle = unsupported
    ? `Update Fide on ${environment.label} to configure built-in tools.`
    : summary !== undefined
      ? !summary.server.enabled
        ? `Built-in MCP server · Off (${summary.total} tools)`
        : summary.active === summary.total
          ? `Built-in MCP server · ${summary.total} tools`
          : `Built-in MCP server · ${summary.active} of ${summary.total} on`
      : AsyncResult.isFailure(result)
        ? "Built-in tools unavailable"
        : "Built-in MCP server";

  return (
    <div className="relative flex min-w-0 items-center justify-between gap-4 px-3 py-3 transition-colors hover:bg-accent/50 sm:px-4">
      <button
        type="button"
        className="min-w-0 flex-1 cursor-pointer space-y-0.5 rounded-sm text-left outline-none after:absolute after:inset-0 after:content-[''] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        onClick={onInspect}
      >
        <div
          className={cn(
            "flex min-w-0 flex-wrap items-center gap-1.5 text-sm font-medium",
            !enabled && "text-muted-foreground",
          )}
        >
          <McpServerIcon icon={undefined} command={false} />
          <span className="truncate">{FIDE_BUILTIN_MCP_SERVER_NAME}</span>
          <Badge variant="outline" size="sm">
            Built-in
          </Badge>
          {isProject && projectOverrideCount > 0 ? (
            <Badge variant="info" size="sm">
              {projectOverrideCount} {projectOverrideCount === 1 ? "override" : "overrides"}
            </Badge>
          ) : null}
          {!isProject && envOverrideChip !== undefined ? (
            <OverrideChip label={envOverrideChip.label} tooltip={envOverrideChip.tooltip} />
          ) : null}
        </div>
        <div className="text-xs text-muted-foreground">{subtitle}</div>
      </button>
      <span className="flex shrink-0 items-center gap-2">
        <span className="relative z-10 flex items-center gap-2">
          {isProject && summary?.server.isOverridden ? (
            <Button
              size="xs"
              variant="ghost"
              disabled={disabled}
              onClick={() => void savePolicy({ enabled: null })}
            >
              Reset
            </Button>
          ) : null}
          {!unsupported ? (
            <Switch
              aria-label="Fide built-in MCP server"
              checked={enabled}
              disabled={disabled}
              onCheckedChange={(next) => void savePolicy({ enabled: next })}
            />
          ) : null}
        </span>
        <ChevronRightIcon
          aria-hidden
          className="pointer-events-none size-4 shrink-0 text-muted-foreground"
        />
      </span>
    </div>
  );
}

/**
 * Detail modal for the built-in `Fide` MCP server inside Settings → Tools → MCP servers.
 * Uses the same `McpToolDetails` UI as other MCP servers, organized into collapsible groups.
 */
export function FideBuiltinMcpPage({
  environment,
  projectId,
  projectLabel,
}: {
  readonly environment: EnvironmentPresentation;
  readonly projectId: ProjectId | null;
  readonly projectLabel?: string | undefined;
}) {
  const messages = useMessages();
  const result = useAtomValue(
    builtinToolsPolicy({ environmentId: environment.environmentId, input: {} }),
  );
  const { canWrite, busy, setBusy, savePolicy } = useSaveBuiltinPolicy(environment, projectId);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "update built-in tools",
  });
  const managedPolicy = useManagedPolicy(environment.environmentId);
  const [query, setQuery] = useState("");
  const isProject = projectId !== null;

  const loaded = AsyncResult.isSuccess(result) ? result.value : undefined;
  const server = loaded ? resolveServerEnabled(loaded.config, projectId) : undefined;
  const disabled = !canWrite || busy;

  const saveSettings = async (patch: ServerSettingsPatch) => {
    setBusy(true);
    await updateSettings({ environmentId: environment.environmentId, input: { patch } });
    setBusy(false);
  };

  return (
    <FideToolsDetailPage
      icon={<McpServerIcon icon={undefined} command={false} />}
      title={FIDE_BUILTIN_MCP_SERVER_NAME}
      subtitle="Built-in MCP server"
      actions={
        server !== undefined ? (
          <div className="flex items-center gap-2">
            {isProject && server.isOverridden ? (
              <Button
                size="xs"
                variant="ghost"
                disabled={disabled}
                onClick={() => void savePolicy({ enabled: null })}
              >
                Reset
              </Button>
            ) : null}
            <Switch
              aria-label="Fide built-in MCP server"
              checked={server.enabled}
              disabled={disabled}
              onCheckedChange={(next) => void savePolicy({ enabled: next })}
            />
          </div>
        ) : undefined
      }
    >
      <div className="-mx-3 sm:-mx-4">
        <SettingsScopeSentence prefix="Tools for" />
      </div>

      {AsyncResult.isFailure(result) ? (
        <p className="py-6 text-sm text-muted-foreground">
          {isUnsupportedBuiltinToolsRpc(result.cause)
            ? `Update Fide on ${environment.label} to configure built-in tools.`
            : formatEnvironmentQueryError(result.cause, messages)}
        </p>
      ) : loaded === undefined ? (
        <p className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
          <Spinner className="size-4" />
          Loading built-in tools…
        </p>
      ) : (
        <FideBuiltinMcpToolsBody
          environment={environment}
          projectId={projectId}
          projectLabel={projectLabel}
          policy={loaded}
          managedPolicy={managedPolicy}
          disabled={disabled}
          query={query}
          onQueryChange={setQuery}
          onSavePolicy={savePolicy}
          onSaveSettings={saveSettings}
        />
      )}
    </FideToolsDetailPage>
  );
}

function FideBuiltinMcpToolsBody({
  environment,
  projectId,
  projectLabel,
  policy,
  managedPolicy,
  disabled,
  query,
  onQueryChange,
  onSavePolicy,
  onSaveSettings,
}: {
  readonly environment: EnvironmentPresentation;
  readonly projectId: ProjectId | null;
  readonly projectLabel?: string | undefined;
  readonly policy: FideBuiltinToolsPolicyResult;
  readonly managedPolicy: ReturnType<typeof useManagedPolicy>;
  readonly disabled: boolean;
  readonly query: string;
  readonly onQueryChange: (query: string) => void;
  readonly onSavePolicy: (patch: FideBuiltinToolsSetPolicyInput["patch"]) => Promise<void>;
  readonly onSaveSettings: (patch: ServerSettingsPatch) => Promise<void>;
}) {
  const settings = environment.serverConfig?.settings;
  const envProjects = useEnvironmentProjectSummaries(environment.environmentId);
  const { config, groups } = policy;
  const server = resolveServerEnabled(config, projectId);
  const restrict = resolveRestrictToProject(config, projectId);
  const needle = query.trim().toLowerCase();
  const totalTools = groups.reduce((sum, group) => sum + group.tools.length, 0);
  const isProject = projectId !== null;
  const projectOverrideCount =
    projectId !== null ? countProjectOverrides(config, settings, groups, projectId) : 0;
  const envOverridingProjects =
    projectId === null ? projectsOverridingFideServer(config, settings, groups, envProjects) : [];
  const restrictOverridingProjects =
    projectId === null ? projectsOverridingRestrictToProject(config, envProjects) : [];
  const restrictEnvChip =
    restrictOverridingProjects.length > 0
      ? formatProjectOverrideSummary(restrictOverridingProjects)
      : undefined;

  const resetAllProjectOverrides = async () => {
    if (projectId === null) return;
    await onSavePolicy({
      enabled: null,
      restrictToProject: null,
      disabledGroups: null,
      disabledTools: null,
    });
    if (settings !== undefined) {
      const browserOverridden = resolveCapability(
        settings,
        projectId,
        "enableAgentBrowserAccess",
      ).isOverridden;
      const deviceOverridden = resolveCapability(
        settings,
        projectId,
        "enableAgentDeviceAccess",
      ).isOverridden;
      if (browserOverridden || deviceOverridden) {
        const {
          enableAgentBrowserAccess: _b,
          enableAgentDeviceAccess: _d,
          ...rest
        } = settings.projectSettingsOverrides[projectId] ?? {};
        await onSaveSettings({
          projectSettingsOverrides: {
            [projectId]: Object.keys(rest).length === 0 ? null : rest,
          },
        });
      }
    }
  };

  const filteredGroups = groups
    .map((group) => {
      const allTools = groupToolsOf(group);
      if (needle.length === 0) return { group, tools: allTools };
      const groupMatches =
        group.label.toLowerCase().includes(needle) ||
        group.description.toLowerCase().includes(needle);
      const matchingTools = groupMatches
        ? allTools
        : allTools.filter(
            (tool) =>
              tool.name.toLowerCase().includes(needle) ||
              (tool.description?.toLowerCase().includes(needle) ?? false),
          );
      return { group, tools: matchingTools };
    })
    .filter((entry) => entry.tools.length > 0);

  return (
    <div className="space-y-4">
      {isProject ? (
        <div
          className={cn(
            "flex flex-wrap items-center justify-between gap-3 rounded-lg border px-3 py-2.5",
            projectOverrideCount > 0
              ? "border-border bg-muted/40"
              : "border-border/60 bg-transparent",
          )}
        >
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs font-medium text-foreground">
                {projectOverrideCount > 0
                  ? `Managed at project level${projectLabel ? ` (${projectLabel})` : ""}`
                  : "Inheriting environment defaults"}
              </span>
              {projectOverrideCount > 0 ? (
                <Badge variant="info" size="sm">
                  {projectOverrideCount} {projectOverrideCount === 1 ? "override" : "overrides"}
                </Badge>
              ) : null}
            </div>
            <p className="text-xs text-muted-foreground">
              {projectOverrideCount > 0
                ? "Changes below apply only to this project. Reset to inherit environment defaults again."
                : "Toggle any switch below to customize Fide permissions for this project."}
            </p>
          </div>
          {projectOverrideCount > 0 ? (
            <Button
              size="xs"
              variant="outline"
              disabled={disabled}
              onClick={() => void resetAllProjectOverrides()}
            >
              Reset all to defaults
            </Button>
          ) : null}
        </div>
      ) : envOverridingProjects.length > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 bg-muted/20 px-3 py-2 text-xs text-muted-foreground">
          <span>
            Project overrides active in{" "}
            <span className="font-medium text-foreground">
              {envOverridingProjects.map((project) => project.name).join(", ")}
            </span>
            .
          </span>
        </div>
      ) : null}

      <div className="flex min-w-0 items-center justify-between gap-4 rounded-lg border border-border/60 bg-muted/20 px-3 py-2.5">
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <span
              className={cn(
                "text-sm font-medium",
                server.enabled ? "text-foreground" : "text-muted-foreground",
              )}
            >
              Cross-project access
            </span>
            {isProject && restrict.isOverridden ? (
              <Badge size="sm" variant="info">
                Overridden
              </Badge>
            ) : null}
            {!isProject && restrictEnvChip !== undefined ? (
              <OverrideChip label={restrictEnvChip.label} tooltip={restrictEnvChip.tooltip} />
            ) : null}
          </div>
          <p className="text-xs text-muted-foreground">
            {!server.enabled
              ? "Off while the Fide server is disabled."
              : isProject
                ? "Let Fide tools view or message threads in other projects and manage environment settings. Does not affect shell or file access."
                : "Default for projects on this environment. Let Fide tools view or message threads in other projects and manage environment settings. Does not affect shell or file access."}
          </p>
        </div>
        <span className="flex shrink-0 items-center gap-2">
          {isProject && restrict.isOverridden ? (
            <SettingResetButton
              ariaLabel="Reset cross-project access to the environment default"
              tooltip="Use the environment default"
              disabled={disabled}
              onClick={() => void onSavePolicy({ restrictToProject: null })}
            />
          ) : null}
          <Switch
            size="sm"
            aria-label="Cross-project access"
            checked={server.enabled && !restrict.value}
            disabled={disabled || !server.enabled}
            onCheckedChange={(allow) => void onSavePolicy({ restrictToProject: !allow })}
          />
        </span>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-medium text-muted-foreground">Tools · {totalTools}</span>
        <InputGroup className="w-full sm:w-64">
          <InputGroupAddon>
            <SearchIcon />
          </InputGroupAddon>
          <InputGroupInput
            size="sm"
            placeholder="Filter tools…"
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            aria-label="Filter built-in tools"
          />
        </InputGroup>
      </div>

      {filteredGroups.length === 0 ? (
        <p className="py-6 text-sm text-muted-foreground">No tools match “{query.trim()}”.</p>
      ) : (
        <div className="space-y-3">
          {filteredGroups.map(({ group, tools }) => (
            <BuiltinToolGroupSection
              key={group.id}
              group={group}
              visibleTools={tools}
              config={config}
              settings={settings}
              managedPolicy={managedPolicy}
              projectId={projectId}
              envProjects={envProjects}
              serverEnabled={server.enabled}
              restrictToProject={restrict.value}
              forceOpen={needle.length > 0}
              disabled={disabled}
              onSavePolicy={onSavePolicy}
              onSaveSettings={onSaveSettings}
            />
          ))}
        </div>
      )}

      <p className="text-xs text-muted-foreground">
        Disabled tool calls are refused immediately. Some agents may still list a tool until their
        session restarts.
      </p>
    </div>
  );
}

function BuiltinToolGroupSection({
  group,
  visibleTools,
  config,
  settings,
  managedPolicy,
  projectId,
  envProjects,
  serverEnabled,
  restrictToProject,
  forceOpen,
  disabled,
  onSavePolicy,
  onSaveSettings,
}: {
  readonly group: FideBuiltinToolGroupInfo;
  readonly visibleTools: ReadonlyArray<FidePluginMcpTool>;
  readonly config: FideBuiltinToolsConfig;
  readonly settings: NonNullable<EnvironmentPresentation["serverConfig"]>["settings"] | undefined;
  readonly managedPolicy: ReturnType<typeof useManagedPolicy>;
  readonly projectId: ProjectId | null;
  readonly envProjects: ReadonlyArray<ProjectSummary>;
  readonly serverEnabled: boolean;
  readonly restrictToProject: boolean;
  readonly forceOpen: boolean;
  readonly disabled: boolean;
  readonly onSavePolicy: (patch: FideBuiltinToolsSetPolicyInput["patch"]) => Promise<void>;
  readonly onSaveSettings: (patch: ServerSettingsPatch) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const isProject = projectId !== null;
  const capabilityKey = capabilityKeyForGroup(group.id);
  const resolved = resolveDisplayGroupState(group, config, settings, projectId);
  const locked = isGroupLockedByRestriction(group, restrictToProject);
  const groupActive = serverEnabled && resolved.enabled && !locked;
  const activeCount = groupActive
    ? group.tools.filter((name) => resolveToolEnabled(config, projectId, name).enabled).length
    : 0;
  const expanded = forceOpen || open;

  const disabledToolNames = new Set(
    visibleTools
      .filter((tool) => !groupActive || !resolveToolEnabled(config, projectId, tool.name).enabled)
      .map((tool) => tool.name),
  );
  const lockedToolNames =
    disabled || !groupActive ? new Set(visibleTools.map((tool) => tool.name)) : undefined;

  const overriddenTools = isProject
    ? visibleTools.filter((tool) => resolveToolEnabled(config, projectId, tool.name).isOverridden)
    : [];
  const projectGroupOverrideCount = isProject
    ? (resolved.isOverridden ? 1 : 0) +
      group.tools.filter((name) => resolveToolEnabled(config, projectId, name).isOverridden).length
    : 0;

  const envGroupOverridingProjects = !isProject
    ? (() => {
        const byId = new Map<ProjectId, ProjectSummary>();
        for (const project of projectsOverridingGroup(config, settings, group.id, envProjects)) {
          byId.set(project.id, project);
        }
        for (const toolName of group.tools) {
          for (const project of projectsOverridingTool(config, toolName, envProjects)) {
            byId.set(project.id, project);
          }
        }
        return [...byId.values()].toSorted((a, b) => a.name.localeCompare(b.name));
      })()
    : [];
  const envGroupChip =
    envGroupOverridingProjects.length > 0
      ? formatProjectOverrideSummary(envGroupOverridingProjects)
      : undefined;

  const toolBadges = new Map<string, { readonly label: string; readonly tooltip?: string }>();
  if (isProject) {
    for (const tool of overriddenTools) {
      toolBadges.set(tool.name, { label: "Overridden" });
    }
  } else {
    for (const tool of visibleTools) {
      const overriding = projectsOverridingTool(config, tool.name, envProjects);
      if (overriding.length > 0) {
        toolBadges.set(tool.name, formatProjectOverrideSummary(overriding));
      }
    }
  }

  const managedReason =
    !isProject && capabilityKey !== undefined && isManagedSettingPath(managedPolicy, capabilityKey)
      ? `Managed by ${managedPolicy?.organization}.`
      : undefined;

  const statusNote = !serverEnabled
    ? "Off while the Fide server is disabled."
    : locked
      ? "Off while cross-project access is disabled."
      : undefined;

  const handleGroupToggle = (next: boolean) => {
    if (group.id === "browser" || group.id === "device") {
      if (settings === undefined) return;
      void onSaveSettings(
        buildCapabilityPatch(
          settings,
          projectId,
          group.id === "browser" ? "enableAgentBrowserAccess" : "enableAgentDeviceAccess",
          next,
        ),
      );
      return;
    }
    void onSavePolicy(buildGroupTogglePatch(config, projectId, group.id, next));
  };

  const handleGroupReset = () => {
    if (projectId === null) return;
    if (group.id === "browser" || group.id === "device") {
      if (settings === undefined) return;
      void onSaveSettings(
        buildCapabilityResetPatch(
          settings,
          projectId,
          group.id === "browser" ? "enableAgentBrowserAccess" : "enableAgentDeviceAccess",
        ),
      );
      return;
    }
    void onSavePolicy(buildGroupResetPatch(config, projectId, group.id));
  };

  return (
    <div className="overflow-hidden rounded-lg border border-border/60">
      <div className="flex min-w-0 items-center justify-between gap-3 bg-muted/20 px-3 py-2.5">
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={panelId}
          onClick={() => setOpen((current) => !current)}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <ChevronRightIcon
            aria-hidden
            className={cn(
              "size-3.5 shrink-0 text-muted-foreground transition-transform",
              expanded && "rotate-90",
            )}
          />
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 flex-wrap items-center gap-1.5">
              <span
                className={cn(
                  "text-sm font-medium",
                  groupActive ? "text-foreground" : "text-muted-foreground",
                )}
              >
                {group.label}
              </span>
              <Badge size="sm" variant="outline">
                {activeCount === group.tools.length
                  ? `${group.tools.length}`
                  : `${activeCount}/${group.tools.length}`}
              </Badge>
              {isProject && projectGroupOverrideCount > 0 ? (
                <Badge size="sm" variant="info">
                  {projectGroupOverrideCount}{" "}
                  {projectGroupOverrideCount === 1 ? "override" : "overrides"}
                </Badge>
              ) : null}
              {!isProject && envGroupChip !== undefined ? (
                <OverrideChip label={envGroupChip.label} tooltip={envGroupChip.tooltip} />
              ) : null}
            </span>
            <span className="block truncate text-xs text-muted-foreground">
              {statusNote ?? group.description}
            </span>
          </span>
        </button>
        <span className="flex shrink-0 items-center gap-2">
          {isProject && resolved.isOverridden ? (
            <SettingResetButton
              ariaLabel={`Reset ${group.label} to the environment default`}
              tooltip="Use the environment default"
              disabled={disabled}
              onClick={handleGroupReset}
            />
          ) : null}
          <ManagedControl reason={managedReason}>
            <Switch
              size="sm"
              aria-label={group.label}
              checked={groupActive}
              disabled={
                disabled || !serverEnabled || locked || (capabilityKey !== undefined && !settings)
              }
              onCheckedChange={handleGroupToggle}
            />
          </ManagedControl>
        </span>
      </div>
      {expanded ? (
        <div id={panelId} className="space-y-2 border-t border-border/50 p-2.5">
          <McpToolDetails
            tools={visibleTools}
            defaultShowAll
            disabledTools={disabledToolNames}
            togglingTools={lockedToolNames}
            toolBadges={toolBadges.size > 0 ? toolBadges : undefined}
            onToggleTool={(toolName, enabled) =>
              void onSavePolicy(buildToolTogglePatch(config, projectId, toolName, enabled))
            }
          />
          {overriddenTools.length > 0 && projectId !== null ? (
            <div className="flex justify-end">
              <Button
                size="xs"
                variant="ghost-muted"
                disabled={disabled}
                onClick={() => {
                  const inherited = new Set(config.environment.disabledTools ?? []);
                  const next = new Set(config.projects[projectId]?.disabledTools ?? inherited);
                  for (const tool of overriddenTools) {
                    if (inherited.has(tool.name)) next.add(tool.name);
                    else next.delete(tool.name);
                  }
                  const sortedNext = [...next].toSorted();
                  const sortedInherited = [...inherited].toSorted();
                  const matchesInherited =
                    sortedNext.length === sortedInherited.length &&
                    sortedNext.every((name, idx) => name === sortedInherited[idx]);
                  void onSavePolicy({ disabledTools: matchesInherited ? null : sortedNext });
                }}
              >
                Reset tool overrides in {group.label}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
