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
  type ProjectId,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import { FideMcpRecovery, useMcpFailures } from "./FideMcpRecovery";
import { isSkillDisabled } from "@t3tools/shared/agentTools";
import { mergeProjectDisabledSkills } from "@t3tools/shared/projectSettings";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import { ChevronRightIcon, PlusIcon, SearchIcon } from "lucide-react";
import { RegistryContext } from "@effect/atom-react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { useMessages } from "gt-react";
import { useContext, useRef, useState, type ReactNode } from "react";

import {
  FIDE_BUILTIN_MCP_SERVER_NAME,
  FideBuiltinMcpPage,
  FideBuiltinMcpRow,
} from "./FideBuiltinMcp";
import { shouldShowBuiltInTools } from "./builtinToolsSection.logic";

import { GatewayAccountsTab } from "../gateway/GatewayAccountsTab";
import {
  AddWorkspaceConnectionAction,
  type AttachEnvironmentOption,
  AttachToEnvironmentDialog,
} from "../gateway/GatewayAttachConnectionDialog";
import type { WorkspaceConnectTarget } from "../gateway/gatewayAttach.logic";
import { GatewayAppsTab } from "../gateway/GatewayAppsTab";
import { GatewayConnectionsTab } from "../gateway/GatewayConnectionsTab";
import { GatewayPrefetch } from "../gateway/GatewayTabFrame";
import { EnvironmentPluginsSection } from "../plugins/EnvironmentPluginsSection";
import { FideCopyablePath } from "../FideCopyablePath";
import { FideMcpServerEditor } from "../plugins/FideMcpServerEditor";
import {
  FideMcpGatewaySignInControl,
  FideMcpGatewayStatus,
  useFideGatewayServers,
} from "../plugins/FideMcpGatewayRowControls";
import { FideNativeMcpPage, type NativeMcpPageMode } from "../plugins/FideNativeMcpSection";
import { FideToolsDetailPage, FideToolsDialog } from "../plugins/FideToolsDetailPage";
import { FideToolsOverlaps, FideToolsPluginSkills } from "../plugins/FideToolsOverlaps";
import {
  FideCreateSkillPage,
  FideMcpServerInspectorPage,
  FideSkillInspectorPage,
} from "../plugins/FideToolsInspector";
import { useFidePluginCount } from "../plugins/useFidePluginCount";
import { cn } from "~/lib/utils";
import type { EnvironmentPresentation } from "~/state/environments";
import { useServerConfigs } from "~/state/entities";
import { useManagedPolicy } from "~/state/managedPolicy";
import { formatEnvironmentQueryError } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentsWithScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { ProviderInstanceIcon } from "~/components/chat/ProviderInstanceIcon";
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
import { WorkspacePageContainer } from "~/components/WorkspacePageContainer";
import { SettingsScopeSentence } from "~/components/settings/SettingsScopeSentence";
import { SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
import { useSearchableSetting } from "~/components/settings/settingsSearch";
import { FIDE_MCP_SERVERS_SEARCH_ID } from "../settingsNav";
import {
  agentSkillSectionHint,
  collectEnabledSkillProviders,
  collectSkillProviders,
  collectSkillRows,
  filterSkillRows,
  filterSkillRowsByProvider,
  groupAgentSkillRows,
  groupUserSkillRows,
  matchesMcpEntry,
  listMcpServerRows,
  mcpServerEnabledPatch,
  type McpServerRow,
  projectOverridePatch,
  SKILL_GROUP_HINTS,
  SKILL_GROUP_LABELS,
  type SkillRow,
  skillsDisabledPatch,
  type ToolsMcpSelection,
  type ToolsSkillSelection,
  type ToolsTab,
  type UserSkillGroupKind,
} from "./toolsSettings.logic";

const EMPTY_PROVIDERS: ReadonlyArray<ServerProvider> = [];

type ToolsSettingsSnapshot = NonNullable<
  ReturnType<typeof useSettingsScope>["connectedEnvironments"][number]["serverConfig"]
>["settings"];

interface ToolsTarget {
  readonly key: string;
  readonly environment: EnvironmentPresentation;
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
              environment,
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
    environment,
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

function serverPath(projectId: ProjectId | null, name: string) {
  return projectId === null
    ? `mcpServers.${name}`
    : `projectSettingsOverrides.${projectId}.mcpServers.${name}`;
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
  const registry = useContext(RegistryContext);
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
    const pushed = registry.get(serverEnvironment.settingsValueAtom(target.environmentId));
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
    return updateSettings({ environmentId: target.environmentId, input: { patch } }).then(
      (outcome) => {
        if (outcome._tag === "Failure") written.current.delete(target.environmentId);
        return outcome._tag === "Success";
      },
    );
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
          <FideCopyablePath path={target.cwd} truncate className="min-w-0" />
        ) : null}
      </div>
      {action ? <div className="flex items-center justify-end">{action}</div> : null}
    </div>
  );
}

function TabCount({ count }: { readonly count: number }) {
  return <span className="ms-1 text-xs tabular-nums text-muted-foreground">{count}</span>;
}

/**
 * Opens a detail page, or returns to the list with `undefined`. The URL names the server or skill
 * but not where it lives, so a page opened from one of several environments in scope also passes
 * that environment, narrowing the scope to it.
 */
export type SelectToolsDetail<Selection> = (
  selection: Selection | undefined,
  environmentId?: EnvironmentId,
) => void;

/** A detail page that can't show what the URL names, saying why. */
function ToolsDetailUnavailable({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <FideToolsDetailPage title={title}>
      <p className="py-6 text-sm text-muted-foreground">{children}</p>
    </FideToolsDetailPage>
  );
}

interface ToolsDetailModal {
  readonly node: ReactNode;
  readonly size: "md" | "lg";
}

const AMBIGUOUS_TARGET_TEXT =
  "Several checkouts in scope could hold this. Pick one in the scope filter above.";

type WorkspaceToolsTab = "apps" | "connections" | "accounts";
type ActiveToolsTab = ToolsTab | WorkspaceToolsTab;

function parseWorkspaceToolsTab(hash: string): WorkspaceToolsTab | null {
  const normalized = hash.replace(/^#/, "");
  if (normalized === "apps" || normalized === "connections" || normalized === "accounts") {
    return normalized;
  }
  return null;
}

/** Settings → Tools: plugins, MCP servers, skills, apps, connections, and accounts, as tabs. */
export function ToolsSettings({
  tab = "plugins",
  selectedPlugin,
  onSelectPlugin,
  installingPlugin,
  onInstallPlugin,
  selectedMcp,
  onSelectMcp,
  selectedSkill,
  onSelectSkill,
  onTabChange,
}: {
  readonly tab?: ToolsTab;
  readonly selectedPlugin?: string | undefined;
  readonly onSelectPlugin?: (
    name: string | undefined,
    environmentId?: EnvironmentId | null,
  ) => void;
  readonly installingPlugin?: boolean;
  readonly onInstallPlugin?: (open: boolean) => void;
  readonly selectedMcp?: ToolsMcpSelection | undefined;
  readonly onSelectMcp: SelectToolsDetail<ToolsMcpSelection>;
  readonly selectedSkill?: ToolsSkillSelection | undefined;
  readonly onSelectSkill: SelectToolsDetail<ToolsSkillSelection>;
  readonly onTabChange: (tab: ToolsTab) => void;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const [localWorkspaceTab, setLocalWorkspaceTab] = useState<WorkspaceToolsTab | null>(null);
  const [pendingAttach, setPendingAttach] = useState<WorkspaceConnectTarget | null>(null);
  const isToolsSettingsRoute = location.pathname.endsWith("/settings/tools");
  const hashWorkspaceTab = isToolsSettingsRoute ? parseWorkspaceToolsTab(location.hash) : null;
  const hasEnvironmentDetail =
    selectedPlugin !== undefined ||
    installingPlugin === true ||
    selectedMcp !== undefined ||
    selectedSkill !== undefined;
  const activeTab: ActiveToolsTab = hasEnvironmentDetail
    ? tab
    : (hashWorkspaceTab ?? localWorkspaceTab ?? tab);
  const isEnvironmentTab = activeTab === "plugins" || activeTab === "mcp" || activeTab === "skills";

  const targets = useToolsTargets();
  const failures = useMcpFailures(targets);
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
            (shouldShowBuiltInTools(target.environment) ? 1 : 0) +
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

  const tabs = (
    <ToggleGroup
      aria-label="Tools"
      variant="segmented"
      value={[activeTab]}
      onValueChange={(next) => {
        const value = next[0];
        if (value === "apps" || value === "connections" || value === "accounts") {
          if (isToolsSettingsRoute) {
            void navigate({
              hash: value,
              replace: true,
              resetScroll: false,
              hashScrollIntoView: false,
            });
          } else {
            setLocalWorkspaceTab(value);
          }
          return;
        }
        if (value === "plugins" || value === "mcp" || value === "skills") {
          setLocalWorkspaceTab(null);
          if (isToolsSettingsRoute && hashWorkspaceTab !== null) {
            void navigate({
              hash: "",
              replace: true,
              resetScroll: false,
              hashScrollIntoView: false,
            });
          }
          onTabChange(value);
        }
      }}
    >
      <Toggle value="plugins">
        Plugins
        {pluginCount !== null ? <TabCount count={pluginCount} /> : null}
      </Toggle>
      <Toggle value="mcp">
        MCP servers{" "}
        {failures.length > 0 && (
          <Badge variant="warning" size="sm">
            Needs attention
          </Badge>
        )}
        {mcpCount !== null ? <TabCount count={mcpCount} /> : null}
      </Toggle>
      <Toggle value="skills">
        Skills
        {skillsCount !== null ? <TabCount count={skillsCount} /> : null}
      </Toggle>
      <Toggle value="apps">Apps</Toggle>
      <Toggle value="connections">Connections</Toggle>
      <Toggle value="accounts">Accounts</Toggle>
    </ToggleGroup>
  );
  return (
    <div
      className="topbar-scroll-fade scrollbar-gutter-both flex-1 overflow-y-auto"
      data-settings-page-scroll
    >
      <WorkspacePageContainer width="readable" className="gap-8">
        <GatewayPrefetch />
        <div className="px-3 sm:px-4">{tabs}</div>
        {isEnvironmentTab ? <SettingsScopeSentence prefix="Tools for" /> : null}
        {activeTab === "plugins" ? (
          <EnvironmentPluginsSection
            selectedPlugin={selectedPlugin}
            {...(onSelectPlugin === undefined ? {} : { onSelectPlugin })}
            {...(installingPlugin === undefined ? {} : { installingPlugin })}
            {...(onInstallPlugin === undefined ? {} : { onInstallPlugin })}
          />
        ) : activeTab === "mcp" ? (
          <McpServersPanel
            selected={selectedMcp}
            onSelect={onSelectMcp}
            onOpenPlugin={onSelectPlugin}
            pendingAttach={pendingAttach}
            onPendingAttachHandled={() => setPendingAttach(null)}
            onOpenConnectionsTab={() => {
              if (isToolsSettingsRoute) {
                void navigate({
                  hash: "connections",
                  replace: true,
                  resetScroll: false,
                  hashScrollIntoView: false,
                });
              } else {
                setLocalWorkspaceTab("connections");
              }
            }}
          />
        ) : activeTab === "skills" ? (
          <SkillsPanel
            selected={selectedSkill}
            onSelect={onSelectSkill}
            onOpenPlugin={onSelectPlugin}
          />
        ) : activeTab === "apps" ? (
          <GatewayAppsTab />
        ) : activeTab === "connections" ? (
          <GatewayConnectionsTab
            onAttachToEnvironment={(target) => {
              setPendingAttach(target);
              setLocalWorkspaceTab(null);
              if (isToolsSettingsRoute && hashWorkspaceTab !== null) {
                void navigate({
                  hash: "",
                  replace: true,
                  resetScroll: false,
                  hashScrollIntoView: false,
                });
              }
              onTabChange("mcp");
            }}
          />
        ) : (
          <GatewayAccountsTab
            onOpenAppsTab={() => {
              if (isToolsSettingsRoute) {
                void navigate({
                  hash: "apps",
                  replace: true,
                  resetScroll: false,
                  hashScrollIntoView: false,
                });
              } else {
                setLocalWorkspaceTab("apps");
              }
            }}
          />
        )}
      </WorkspacePageContainer>
    </div>
  );
}

// ── Skills ───────────────────────────────────────────────────────────

function SkillsPanel({
  selected,
  onSelect,
  onOpenPlugin,
}: {
  readonly selected: ToolsSkillSelection | undefined;
  readonly onSelect: SelectToolsDetail<ToolsSkillSelection>;
  readonly onOpenPlugin?: ((name: string, environmentId: EnvironmentId) => void) | undefined;
}) {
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
  // Warm missing project skill snapshots from the server's 5-minute cache without spinning the
  // manual Refresh button on tab switches.
  useCheckoutScans(environments, environmentProviders);
  const refreshing = rescanning;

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
  const activeProvider =
    activeProviderFilter === null
      ? undefined
      : availableProviders.find((provider) => provider.instanceId === activeProviderFilter);
  const activeProviderLabel = activeProvider?.displayName ?? "All agents";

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
  const open = (target: ToolsTarget, selection: ToolsSkillSelection) =>
    onSelect(selection, grouped ? target.environmentId : undefined);
  const backToList = () => onSelect(undefined);
  const newSkillButton = (target: ToolsTarget) =>
    fileWriters.has(target.environmentId) ? (
      <Button size="sm" variant="outline" onClick={() => open(target, { name: "new" })}>
        <PlusIcon className="size-3.5" aria-hidden />
        Skill
      </Button>
    ) : undefined;
  const singleTarget = !grouped ? targets[0] : undefined;

  const anyProjectBlockedByOwnedServer = targets.some((target) => {
    const access = accessFor(target);
    return isProjectScope && access.canWriteSettings && !access.canWriteProjectEntry;
  });

  const detail = ((): ToolsDetailModal | null => {
    if (selected === undefined) return null;
    if (selected.name === "new") {
      const candidates = targets.filter((target) => fileWriters.has(target.environmentId));
      const target = candidates.length === 1 ? candidates[0] : undefined;
      if (target === undefined) {
        return {
          size: "md",
          node: (
            <ToolsDetailUnavailable title="New skill">
              {candidates.length > 1
                ? AMBIGUOUS_TARGET_TEXT
                : "Creating skills needs permission to write files on this environment."}
            </ToolsDetailUnavailable>
          ),
        };
      }
      return {
        size: "md",
        node: (
          <FideCreateSkillPage
            key={target.key}
            environmentId={target.environmentId}
            environment={{ label: target.label, machineKind: target.machineKind }}
            scope={isProjectScope && target.cwd !== null ? "project" : "personal"}
            cwd={target.cwd}
            scopeLabel={
              (scope.kind === "project" || scope.kind === "checkout") && target.cwd !== null
                ? grouped
                  ? `${scope.group.displayName} (${target.label})`
                  : scope.group.displayName
                : target.label
            }
            onCreated={() => {
              rescanEnvironment(target.environmentId);
              backToList();
            }}
            onCancel={backToList}
          />
        ),
      };
    }

    // A path names one skill folder; without one, the name is looked up in what agents load.
    const found = targetSkills.flatMap(({ target, rows }) => {
      const row = rows.find((candidate) =>
        selected.path === undefined
          ? candidate.name === selected.name
          : candidate.paths.includes(selected.path),
      );
      const skillPath = selected.path ?? row?.paths[0];
      if (skillPath !== undefined && (row !== undefined || targets.length === 1)) {
        return [{ target, skillPath }];
      }
      return [];
    });
    const match = found.length === 1 ? found[0] : undefined;
    if (match === undefined) {
      return {
        size: "lg",
        node: (
          <ToolsDetailUnavailable title={selected.name}>
            {found.length > 1
              ? AMBIGUOUS_TARGET_TEXT
              : refreshing
                ? "Loading skills…"
                : `No skill named ${selected.name} in this scope.`}
          </ToolsDetailUnavailable>
        ),
      };
    }
    return {
      size: "lg",
      node: (
        <FideSkillInspectorPage
          key={`${match.target.key}:${match.skillPath}`}
          target={{
            environmentId: match.target.environmentId,
            environment: {
              label: match.target.label,
              machineKind: match.target.machineKind,
            },
            projectId: match.target.projectId,
            name: selected.name,
            skillPath: match.skillPath,
            canWriteFiles: fileWriters.has(match.target.environmentId),
          }}
          onChanged={() => rescanEnvironment(match.target.environmentId)}
          onDeleted={() => {
            rescanEnvironment(match.target.environmentId);
            backToList();
          }}
        />
      ),
    };
  })();

  return (
    <>
      <SettingsSection
        {...searchableSetting("tools-skills")}
        hideTitle
        variant="plain"
        className="px-3 sm:px-4"
      >
        <div className="flex flex-wrap items-center gap-2">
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
              <SelectTrigger size="sm" className="w-auto min-w-36" aria-label="Filter by agent">
                <SelectValue>
                  {activeProvider === undefined ? (
                    "All agents"
                  ) : (
                    <span className="inline-flex items-center gap-1.5">
                      <ProviderInstanceIcon
                        driverKind={activeProvider.driver}
                        displayName={activeProvider.displayName}
                        accentColor={activeProvider.accentColor}
                        acpRegistryIconUrl={activeProvider.iconUrl}
                        size="compact"
                        showBadge={false}
                        iconClassName="size-3.5 shrink-0"
                      />
                      <span>{activeProvider.displayName}</span>
                    </span>
                  )}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="end">
                <SelectItem value="__all__">All agents</SelectItem>
                {availableProviders.map((provider) => (
                  <SelectItem key={provider.instanceId} value={provider.instanceId}>
                    <span className="inline-flex items-center gap-1.5">
                      <ProviderInstanceIcon
                        driverKind={provider.driver}
                        displayName={provider.displayName}
                        accentColor={provider.accentColor}
                        acpRegistryIconUrl={provider.iconUrl}
                        size="compact"
                        showBadge={false}
                        iconClassName="size-3.5 shrink-0"
                      />
                      <span>{provider.displayName}</span>
                    </span>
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
            <TooltipPopup side="top">Rescan skill folders</TooltipPopup>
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
          const filteredRows = filterSkillRows(providerRows, query);
          const userGroups = groupUserSkillRows(filteredRows);
          const userTotals = new Map<UserSkillGroupKind, number>();
          for (const row of providerRows) {
            if (row.group === "project" || row.group === "personal") {
              userTotals.set(row.group, (userTotals.get(row.group) ?? 0) + 1);
            }
          }
          const allAgentSections = groupAgentSkillRows(providerRows, activeProviderFilter);
          const allAgentSectionById = new Map(
            allAgentSections.map((section) => [section.provider.instanceId, section]),
          );
          const agentSections = groupAgentSkillRows(filteredRows, activeProviderFilter);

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
          const inspectSkill = (row: SkillRow) => {
            const skillPath = row.paths[0];
            if (skillPath === undefined) return;
            open(target, { name: row.name, path: skillPath });
          };

          const pluginSkills = (
            <FideToolsPluginSkills
              environmentId={target.environmentId}
              environment={{ label: target.label, machineKind: target.machineKind }}
              projectId={target.projectId}
              query={query}
              onOpenPlugin={onOpenPlugin}
            />
          );

          const sections =
            rows.length === 0 ? (
              <>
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
                {pluginSkills}
              </>
            ) : userGroups.length === 0 && agentSections.length === 0 ? (
              <>
                <SettingsSection title="Skills" hideTitle={grouped}>
                  <SettingsRow
                    title={
                      query.trim()
                        ? `No skills match “${query.trim()}”`
                        : `No skills for ${activeProviderLabel}`
                    }
                  />
                </SettingsSection>
                {pluginSkills}
              </>
            ) : (
              <>
                {userGroups.map(({ group, rows: groupRows }) => (
                  <SkillListSection
                    key={group}
                    title={SKILL_GROUP_LABELS[group]}
                    hint={SKILL_GROUP_HINTS[group]}
                    total={userTotals.get(group) ?? groupRows.length}
                    items={groupRows.map(listItem)}
                    emptyText="No matching skills."
                    canWrite={canWrite}
                    enabledProviders={enabledProviders}
                    showAgentExceptions
                    onToggle={(skillRows, enabled) => setSkillsDisabled(skillRows, !enabled)}
                    onInspect={inspectSkill}
                  />
                ))}
                {pluginSkills}
                {agentSections.map((section) => {
                  const fullSection =
                    allAgentSectionById.get(section.provider.instanceId) ?? section;
                  return (
                    <SkillListSection
                      key={`agent:${section.provider.instanceId}`}
                      icon={
                        <ProviderInstanceIcon
                          driverKind={section.provider.driver}
                          displayName={section.provider.displayName}
                          accentColor={section.provider.accentColor}
                          acpRegistryIconUrl={section.provider.iconUrl}
                          size="compact"
                          showBadge={false}
                          iconClassName="size-3.5 shrink-0"
                        />
                      }
                      title={`${section.provider.displayName} skills`}
                      hint={agentSkillSectionHint(fullSection)}
                      total={fullSection.rows.length}
                      items={section.rows.map(listItem)}
                      emptyText="No matching skills."
                      canWrite={canWrite}
                      enabledProviders={enabledProviders}
                      showKindBadge={fullSection.hasBuiltIn && fullSection.hasPlugin}
                      showSwitches={section.supportsDisabling}
                      onToggle={(skillRows, enabled) => setSkillsDisabled(skillRows, !enabled)}
                      onInspect={inspectSkill}
                    />
                  );
                })}
              </>
            );

          if (!grouped) {
            return (
              <div key={target.key} className="space-y-6">
                {sections}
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
              <div className="space-y-4">{sections}</div>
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
      <FideToolsDialog open={detail !== null} onClose={backToList} size={detail?.size ?? "lg"}>
        {detail?.node}
      </FideToolsDialog>
    </>
  );
}

// ── MCP servers ──────────────────────────────────────────────────────

interface PendingRemoval {
  readonly target: ToolsTarget;
  readonly row: McpServerRow;
}

function McpServersPanel({
  selected,
  onSelect,
  onOpenPlugin,
  onOpenConnectionsTab,
  pendingAttach,
  onPendingAttachHandled,
}: {
  readonly selected: ToolsMcpSelection | undefined;
  readonly onSelect: SelectToolsDetail<ToolsMcpSelection>;
  readonly onOpenPlugin?: ((name: string, environmentId: EnvironmentId) => void) | undefined;
  readonly onOpenConnectionsTab: () => void;
  readonly pendingAttach: WorkspaceConnectTarget | null;
  readonly onPendingAttachHandled: () => void;
}) {
  const serverConfigs = useServerConfigs();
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
  const [removing, setRemoving] = useState<PendingRemoval | null>(null);
  const [removingBusy, setRemovingBusy] = useState(false);
  const [signInNext, setSignInNext] = useState<{
    readonly environmentId: EnvironmentId;
    readonly name: string;
  } | null>(null);
  const open = (target: ToolsTarget, selection: ToolsMcpSelection) =>
    onSelect(selection, grouped ? target.environmentId : undefined);
  const backToList = () => onSelect(undefined);
  const rowsFor = (target: ToolsTarget) =>
    listMcpServerRows({
      environment: target.settings?.mcpServers ?? {},
      project:
        target.projectId === null
          ? null
          : (target.settings?.projectSettingsOverrides[target.projectId]?.mcpServers ?? {}),
    });

  /** Each target's own servers at this scope. */
  const serversAt = (settings: ToolsSettingsSnapshot, targetProject: ProjectId | null) =>
    targetProject === null
      ? settings.mcpServers
      : (settings.projectSettingsOverrides[targetProject]?.mcpServers ?? {});

  const m = useMessages();
  const registry = useContext(RegistryContext);
  const current = (target: ToolsTarget, row: McpServerRow) => {
    const config = registry.get(serverEnvironment.configValueAtom(target.environmentId));
    const access = accessFor(target);
    if (
      !access.canWriteSettings ||
      !access.canManageServers ||
      isManagedSettingPath(config?.managedPolicy, serverPath(target.projectId, row.name))
    ) {
      toastManager.add({ type: "error", title: "You can no longer change this server." });
      return false;
    }
    const snapshot = config?.settings;
    if (snapshot && matchesMcpEntry(serversAt(snapshot, target.projectId)[row.name], row.config))
      return true;
    toastManager.add({
      type: "error",
      title: "Server changed or was removed. Reopen it before saving.",
    });
    return false;
  };
  const release = async (target: ToolsTarget, row: McpServerRow) => {
    if (!current(target, row)) return false;
    if (row.config.transport.type !== "http") return true;
    const result = await signOut({
      environmentId: target.environmentId,
      input: { server: row.name, removingFrom: target.projectId },
    });
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: `Couldn’t sign out of ${row.name}`,
        description: formatEnvironmentQueryError(result.cause, m),
      });
      return false;
    }
    return current(target, row);
  };
  const saveServer = async (
    target: ToolsTarget,
    row: McpServerRow | null,
    name: string,
    config: McpServerConfig,
  ) => {
    if (row) {
      if (row.name !== name || !current(target, row)) return;
      const before = row.config.transport;
      if (
        before.type === "http" &&
        (config.transport.type !== "http" || before.url !== config.transport.url) &&
        !(await release(target, row))
      )
        return;
    }
    const saved = await persist(target, ({ settings, projectId }) => {
      const existing = serversAt(settings, projectId);
      if (
        row ? !matchesMcpEntry(existing[name], row.config) : existing[name]?.transport !== undefined
      ) {
        toastManager.add({
          type: "error",
          title: "The server configuration changed. Reopen it before saving.",
        });
        return null;
      }
      return projectId === null
        ? { mcpServers: { [name]: config } }
        : projectOverridePatch(settings, projectId, "mcpServers", { ...existing, [name]: config });
    });
    if (!saved) return;
    if (!row && target.projectId === null && config.transport.type === "http")
      setSignInNext({ environmentId: target.environmentId, name });
    backToList();
  };

  const attachWorkspaceConnection = async (
    target: ToolsTarget,
    name: string,
    config: McpServerConfig,
  ) => {
    const saved = await persist(target, ({ settings }) => {
      if (
        Object.hasOwn(settings.mcpServers, name) &&
        settings.mcpServers[name]?.transport !== undefined
      ) {
        toastManager.add({
          type: "error",
          title: "The server configuration changed. Reopen it before saving.",
        });
        return null;
      }
      return { mcpServers: { [name]: config } };
    });
    if (!saved) return;
    if (config.transport.type === "http") {
      setSignInNext({ environmentId: target.environmentId, name });
    }
    backToList();
  };

  const setEnabled = (target: ToolsTarget, row: McpServerRow, enabled: boolean) =>
    persist(target, ({ settings, projectId }) =>
      mcpServerEnabledPatch(settings, projectId, row.name, enabled),
    );

  /** Drops the project's own server or its switch, or the environment's server. */
  const dropEntry = (target: ToolsTarget, row: McpServerRow) =>
    persist(target, ({ settings, projectId }) => {
      const existing = serversAt(settings, projectId);
      const entry = existing[row.name];
      if (
        row.origin === "project-switch"
          ? !entry || entry.transport !== undefined || entry.enabled !== row.config.enabled
          : !matchesMcpEntry(entry, row.config)
      ) {
        toastManager.add({
          type: "error",
          title: "Server changed or was removed. Reopen it before trying again.",
        });
        return null;
      }
      if (projectId === null) return { mcpServers: { [row.name]: null } };
      return { removeProjectMcpServer: { projectId, name: row.name } };
    });

  const confirmRemove = async () => {
    if (!removing || removingBusy) return;
    const { target, row } = removing;
    setRemovingBusy(true);
    const removed = await release(target, row)
      .then((released) => (released ? dropEntry(target, row) : false))
      .finally(() => setRemovingBusy(false));
    if (!removed) return;
    setRemoving(null);
    if (selected?.server === row.name) backToList();
  };

  const attachEnvironments: AttachEnvironmentOption[] = targets.flatMap((target) => {
    const access = accessFor(target);
    if (!access.canWriteSettings || !access.canManageServers) return [];
    const policy = serverConfigs.get(target.environmentId)?.managedPolicy;
    return [
      {
        environmentId: target.environmentId,
        label: target.label,
        disabledReason: policy?.lockedSettings.includes("mcpServers")
          ? `Managed by ${policy.organization}.`
          : undefined,
        ...environmentMcpServerNamesAndUrls(target.settings),
        onAttach: ({ name, config }) => attachWorkspaceConnection(target, name, config),
      },
    ];
  });
  // Project targets can repeat an environment; attaching always writes environment settings.
  const uniqueAttachEnvironments = attachEnvironments.filter(
    (option, index) =>
      attachEnvironments.findIndex((other) => other.environmentId === option.environmentId) ===
      index,
  );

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

  const detail = ((): ToolsDetailModal | null => {
    if (selected === undefined) return null;
    const builtin = selected.scope === "builtin";
    const native = selected.scope === "native";
    const adding = !builtin && !native && selected.server === "new";
    const title = adding
      ? "Add an MCP server"
      : builtin
        ? FIDE_BUILTIN_MCP_SERVER_NAME
        : selected.server;
    const candidates = builtin
      ? targets.filter((target) => shouldShowBuiltInTools(target.environment))
      : native || adding
        ? targets
        : targets.filter((target) => rowsFor(target).some((row) => row.name === selected.server));
    const target = candidates.length === 1 ? candidates[0] : undefined;
    if (target === undefined) {
      return {
        size: !adding && selected.mode !== "edit" ? "lg" : "md",
        node: (
          <ToolsDetailUnavailable title={title}>
            {builtin && candidates.length > 1 ? (
              <div className="space-y-4">
                <div className="-mx-3 sm:-mx-4">
                  <SettingsScopeSentence prefix="Tools for" />
                </div>
                <p>Pick a specific environment above to configure its built-in Fide tools.</p>
              </div>
            ) : candidates.length > 1 ? (
              AMBIGUOUS_TARGET_TEXT
            ) : targets.some((entry) => entry.settings === undefined) ? (
              "Loading servers…"
            ) : builtin ? (
              "Built-in Fide MCP tools need a Fide server."
            ) : (
              `No MCP server named ${selected.server} in this scope.`
            )}
          </ToolsDetailUnavailable>
        ),
      };
    }
    if (builtin) {
      return {
        size: "lg",
        node: (
          <FideBuiltinMcpPage
            key={`builtin:${target.key}`}
            environment={target.environment}
            projectId={target.projectId}
            {...(scope.kind === "project" || scope.kind === "checkout"
              ? { projectLabel: scope.group.displayName }
              : {})}
          />
        ),
      };
    }
    if (native) {
      return {
        size: "lg",
        node: (
          <FideNativeMcpPage
            key={`${target.key}:${selected.server}`}
            environmentId={target.environmentId}
            environment={{ label: target.label, machineKind: target.machineKind }}
            projectId={target.projectId}
            serverName={selected.server}
            mode={selected.mode === "transfer" ? "transfer" : "inspect"}
            onDone={backToList}
          />
        ),
      };
    }
    const access = accessFor(target);
    const canEditServers = access.canWriteSettings && access.canManageServers;
    const takenNames = (exclude: string | null) =>
      new Set(
        (target.settings === undefined
          ? []
          : Object.entries(serversAt(target.settings, target.projectId))
              .filter(([, entry]) => entry.transport !== undefined)
              .map(([name]) => name)
        ).filter((name) => name !== exclude),
      );
    if (adding) {
      return {
        size: "md",
        node: canEditServers ? (
          <McpServerEditPage
            key={`add:${target.key}`}
            target={target}
            isProjectScope={isProjectScope}
            scopeLabel={scopeLabelFor(target)}
            row={null}
            takenNames={takenNames(null)}
            onSave={({ name, config }) => saveServer(target, null, name, config)}
            onCancel={backToList}
          />
        ) : (
          <ToolsDetailUnavailable title={title}>
            Adding servers needs permission to change settings and manage providers on this
            environment.
          </ToolsDetailUnavailable>
        ),
      };
    }
    const row = rowsFor(target).find((candidate) => candidate.name === selected.server);
    if (row === undefined) return null;
    if (selected.mode === "edit") {
      return {
        size: "md",
        node:
          canEditServers && (!isProjectScope || row.origin === "project") ? (
            <McpServerEditPage
              key={`edit:${target.key}:${row.name}`}
              target={target}
              isProjectScope={isProjectScope}
              scopeLabel={scopeLabelFor(target)}
              row={row}
              takenNames={takenNames(row.name)}
              onSave={({ name, config }) => saveServer(target, row, name, config)}
              onCancel={backToList}
            />
          ) : (
            <ToolsDetailUnavailable title={title}>
              {isProjectScope && row.origin !== "project"
                ? "This server comes from the environment. Edit it with the scope set to that environment."
                : "Editing servers needs permission to change settings and manage providers on this environment."}
            </ToolsDetailUnavailable>
          ),
      };
    }
    const canEditThisRow =
      canEditServers &&
      (!isProjectScope || row.origin === "project") &&
      !isManagedSettingPath(
        target.environment.serverConfig?.managedPolicy,
        serverPath(target.projectId, row.name),
      );
    return {
      size: "lg",
      node: (
        <FideMcpServerInspectorPage
          key={`${target.key}:${row.name}`}
          icon={<McpServerIcon icon={undefined} command={row.config.transport.type === "stdio"} />}
          target={{
            environmentId: target.environmentId,
            environment: { label: target.label, machineKind: target.machineKind },
            projectId: target.projectId,
            serverName: row.name,
            transportSummary: mcpServerTransportSummary(row.config.transport),
          }}
          {...(canEditThisRow
            ? {
                onEdit: () =>
                  open(target, {
                    server: row.name,
                    scope: row.origin === "project" ? "project" : "env",
                    mode: "edit",
                  }),
                onRemove: () => setRemoving({ target, row }),
              }
            : {})}
        />
      ),
    };
  })();

  return (
    <>
      {singleTarget && singleTargetCanEdit ? (
        <div className="flex flex-wrap items-center justify-end gap-2 px-3 sm:px-4">
          <AddWorkspaceConnectionButton
            target={singleTarget}
            onAttach={({ name, config }) => attachWorkspaceConnection(singleTarget, name, config)}
            onOpenConnectionsTab={onOpenConnectionsTab}
          />
          <AddServerButton
            environmentId={singleTarget.environmentId}
            isProjectScope={isProjectScope}
            onClick={() => open(singleTarget, { server: "new" })}
          />
        </div>
      ) : null}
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
            onAdd={() => open(target, { server: "new" })}
            onAttachWorkspaceConnection={({ name, config }) =>
              attachWorkspaceConnection(target, name, config)
            }
            onOpenConnectionsTab={onOpenConnectionsTab}
            onReset={(row) => dropEntry(target, row)}
            onEnabledChange={(row, enabled) => setEnabled(target, row, enabled)}
            onInspect={(row) =>
              open(target, {
                server: row.name,
                scope: row.origin === "project" ? "project" : "env",
                mode: "inspect",
              })
            }
            onOpenNativeServer={(name, mode) =>
              open(target, { server: name, scope: "native", mode })
            }
            onOpenBuiltin={() =>
              open(target, {
                server: FIDE_BUILTIN_MCP_SERVER_NAME.toLowerCase(),
                scope: "builtin",
                mode: "inspect",
              })
            }
            onOpenPlugin={onOpenPlugin}
          />
        ))
      )}
      {anyMissingManagePermission && targets.length > 0 ? (
        <p className="px-3 text-xs text-muted-foreground sm:px-4">
          {anyMissingManageWithOwnedServer
            ? "Adding, editing or removing servers, and switching servers for a project that has its own, needs permission to manage providers on that environment."
            : "Adding, editing or removing servers needs permission to manage providers on that environment."}
        </p>
      ) : null}
      <p className="px-3 text-xs text-muted-foreground sm:px-4">
        Servers you add here are given to Claude, Codex, Grok Build, OpenCode and ACP agents. Muse
        Code and Pi aren&apos;t supported yet. Changes apply to new agent sessions.
      </p>
      <AlertDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open && !removingBusy) setRemoving(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {removing?.row.name}?</AlertDialogTitle>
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
      <AttachToEnvironmentDialog
        target={pendingAttach}
        environments={uniqueAttachEnvironments}
        onClose={onPendingAttachHandled}
      />
      <FideToolsDialog open={detail !== null} onClose={backToList} size={detail?.size ?? "lg"}>
        {detail?.node}
      </FideToolsDialog>
    </>
  );
}

function environmentMcpServerNamesAndUrls(settings: ToolsSettingsSnapshot | undefined): {
  readonly takenNames: ReadonlySet<string>;
  readonly existingUrls: ReadonlySet<string>;
} {
  const mcpServers = settings?.mcpServers ?? {};
  const takenNames = new Set<string>();
  const existingUrls = new Set<string>();
  for (const [name, config] of Object.entries(mcpServers)) {
    takenNames.add(name);
    if (config.transport.type === "http") {
      existingUrls.add(config.transport.url);
    }
  }
  return { takenNames, existingUrls };
}

function AddWorkspaceConnectionButton({
  target,
  onAttach,
  onOpenConnectionsTab,
}: {
  readonly target: ToolsTarget;
  readonly onAttach: (server: { name: string; config: McpServerConfig }) => Promise<void>;
  readonly onOpenConnectionsTab: () => void;
}) {
  const policy = useManagedPolicy(target.environmentId);
  const lockedReason = policy?.lockedSettings.includes("mcpServers")
    ? `Managed by ${policy.organization}.`
    : undefined;
  const { takenNames, existingUrls } = environmentMcpServerNamesAndUrls(target.settings);
  return (
    <AddWorkspaceConnectionAction
      environmentId={target.environmentId}
      environmentLabel={target.label}
      disabledReason={lockedReason}
      existingUrls={existingUrls}
      takenNames={takenNames}
      onAttach={onAttach}
      onOpenConnectionsTab={onOpenConnectionsTab}
    />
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
        Server
      </Button>
    </ManagedControl>
  );
}

/** Adds a server, or edits `row`, on one target; a managed server stays locked. */
function McpServerEditPage({
  target,
  isProjectScope,
  scopeLabel,
  row,
  takenNames,
  onSave,
  onCancel,
}: {
  readonly target: ToolsTarget;
  readonly isProjectScope: boolean;
  readonly scopeLabel: string;
  readonly row: McpServerRow | null;
  readonly takenNames: ReadonlySet<string>;
  readonly onSave: (server: { name: string; config: McpServerConfig }) => Promise<void>;
  readonly onCancel: () => void;
}) {
  const policy = useManagedPolicy(target.environmentId);
  const locked =
    row === null
      ? !isProjectScope && policy?.lockedSettings.includes("mcpServers") === true
      : isManagedSettingPath(policy, serverPath(target.projectId, row.name));
  if (locked) {
    return (
      <ToolsDetailUnavailable title={row?.name ?? "Add an MCP server"}>
        Managed by {policy?.organization}.
      </ToolsDetailUnavailable>
    );
  }
  return (
    <FideMcpServerEditor
      environmentId={target.environmentId}
      environment={{ label: target.label, machineKind: target.machineKind }}
      scopeLabel={scopeLabel}
      initial={row === null ? null : { name: row.name, config: row.config }}
      takenNames={takenNames}
      onSave={onSave}
      onCancel={onCancel}
    />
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
  onAttachWorkspaceConnection,
  onOpenConnectionsTab,
  onReset,
  onEnabledChange,
  onInspect,
  onOpenNativeServer,
  onOpenBuiltin,
  onOpenPlugin,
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
  readonly onAttachWorkspaceConnection: (server: {
    name: string;
    config: McpServerConfig;
  }) => Promise<void>;
  readonly onOpenConnectionsTab: () => void;
  readonly onReset: (row: McpServerRow) => void;
  readonly onEnabledChange: (row: McpServerRow, enabled: boolean) => void;
  readonly onInspect: (row: McpServerRow) => void;
  readonly onOpenNativeServer: (name: string, mode: NativeMcpPageMode) => void;
  readonly onOpenBuiltin: () => void;
  readonly onOpenPlugin?: ((name: string, environmentId: EnvironmentId) => void) | undefined;
}) {
  const hasBuiltin = shouldShowBuiltInTools(target.environment);
  const gateway = useFideGatewayServers(target.environmentId, true);
  const policy = useManagedPolicy(target.environmentId);
  const managedNotice = policy && `Managed by ${policy.organization}.`;
  const lockedReason = (name: string) =>
    isManagedSettingPath(policy, serverPath(target.projectId, name)) ? managedNotice : undefined;

  const canEditServers = access.canWriteSettings && access.canManageServers;
  // The environment's own switch is part of the server definition.
  const canSwitchServers = isProjectScope ? access.canWriteProjectEntry : canEditServers;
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
    <div className="flex flex-wrap items-center gap-2">
      <AddWorkspaceConnectionButton
        target={target}
        onAttach={onAttachWorkspaceConnection}
        onOpenConnectionsTab={onOpenConnectionsTab}
      />
      <AddServerButton
        environmentId={target.environmentId}
        isProjectScope={isProjectScope}
        onClick={onAdd}
      />
    </div>
  ) : undefined;

  const ownSection = (
    <SettingsSection
      {...(index === 0 ? searchableSetting(FIDE_MCP_SERVERS_SEARCH_ID) : {})}
      title={
        grouped && !isProjectScope
          ? target.label
          : isProjectScope
            ? "Project MCP servers"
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
      {ownRows.length === 0 && (isProjectScope || !hasBuiltin) ? (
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
        <>
          {!isProjectScope && hasBuiltin ? (
            <FideBuiltinMcpRow
              environment={target.environment}
              projectId={null}
              onInspect={onOpenBuiltin}
            />
          ) : null}
          {ownRows.map((row) => (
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
              onEnabledChange={(enabled) => onEnabledChange(row, enabled)}
              onInspect={() => onInspect(row)}
            />
          ))}
        </>
      )}
    </SettingsSection>
  );

  const inheritedSection =
    isProjectScope && (hasBuiltin || inheritedRows.length > 0) ? (
      <SettingsSection
        title="Environment MCP servers"
        description="Inherited from this environment. Changes here override them for this project only."
      >
        {hasBuiltin ? (
          <FideBuiltinMcpRow
            environment={target.environment}
            projectId={target.projectId}
            onInspect={onOpenBuiltin}
          />
        ) : null}
        {inheritedRows.map((row) => (
          <McpServerSettingsRow
            key={row.name}
            environmentId={target.environmentId}
            row={row}
            gatewayServer={gateway.byName.get(row.name)}
            signInNext={signInNext === row.name}
            onSignInNextHandled={onSignInNextHandled}
            onRecheck={gateway.refresh}
            canSwitch={canSwitchServers}
            onEnabledChange={(enabled) => onEnabledChange(row, enabled)}
            onInspect={() => onInspect(row)}
            {...(row.origin === "project-switch" ? { onReset: () => onReset(row) } : {})}
          />
        ))}
      </SettingsSection>
    ) : null;

  const recovery = (
    <FideMcpRecovery
      stock={!hasBuiltin}
      environmentId={target.environmentId}
      projectId={target.projectId}
      label={target.cwd ?? target.label}
      onInspect={(name) => {
        const row = ownRows.find((r) => r.name === name);
        if (row) onInspect(row);
      }}
    />
  );
  const overlaps = (
    <FideToolsOverlaps
      environmentId={target.environmentId}
      environment={{ label: target.label, machineKind: target.machineKind }}
      projectId={target.projectId}
      onOpenNativeServer={onOpenNativeServer}
      onOpenPlugin={onOpenPlugin}
    />
  );

  if (grouped && isProjectScope) {
    return (
      <div className="space-y-3">
        <EnvironmentHeading target={target} showCwd={duplicateEnvironment} action={addButton} />
        <div className="space-y-4">
          {recovery}
          {ownSection}
          {inheritedSection}
          {overlaps}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {recovery}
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
  onEnabledChange,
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
  readonly onEnabledChange: (enabled: boolean) => void;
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
    <div
      className={cn(
        "relative flex min-w-0 items-center justify-between gap-4 px-3 py-3 transition-colors hover:bg-accent/50 sm:px-4",
      )}
    >
      <button
        type="button"
        className="min-w-0 flex-1 cursor-pointer space-y-0.5 rounded-sm text-left outline-none after:absolute after:inset-0 after:content-[''] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        onClick={onInspect}
      >
        <div
          className={cn(
            "flex min-w-0 items-center gap-1.5 text-sm font-medium",
            !row.config.enabled && "text-muted-foreground",
          )}
        >
          <McpServerIcon icon={gatewayServer?.icon} command={transport.type === "stdio"} />
          <span className="truncate">{row.name}</span>
          <Badge variant="outline" size="sm">
            {transport.type === "stdio" ? "Command" : "URL"}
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
        </div>
        <div className="break-all font-mono text-xs text-muted-foreground">
          {mcpServerTransportSummary(transport)}
        </div>
        {status ? <div className="pt-1">{status}</div> : null}
      </button>
      <span className="flex shrink-0 items-center gap-2">
        <span className="relative z-10 flex items-center gap-2">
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
          <ManagedControl reason={lockedReason}>
            <Switch
              aria-label={`${row.name} server`}
              checked={row.config.enabled}
              disabled={!canSwitch}
              onCheckedChange={onEnabledChange}
            />
          </ManagedControl>
        </span>
        <ChevronRightIcon
          aria-hidden
          className="pointer-events-none size-4 shrink-0 text-muted-foreground"
        />
      </span>
    </div>
  );
}
