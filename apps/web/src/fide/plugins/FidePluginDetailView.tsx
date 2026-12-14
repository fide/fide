import { PluginConnectionBindingsSection } from "./PluginConnectionBindingsSection";
import { PluginViewPermissions } from "./PluginViewPermissions";
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, FidePluginEntry, ProjectId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import {
  BookOpenIcon,
  ChevronRightIcon,
  FileCode2Icon,
  PlugIcon,
  RefreshCwIcon,
  ServerIcon,
  Trash2Icon,
  WebhookIcon,
} from "lucide-react";
import { useState, type ComponentType } from "react";

import { EnvironmentMachineIcon } from "~/components/EnvironmentMachineIcon";
import { ProjectFavicon, type ProjectFaviconProject } from "~/components/ProjectFavicon";
import { SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Switch } from "~/components/ui/switch";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";
import { useAtomCommand } from "~/state/use-atom-command";

import { FideCopyablePath } from "../FideCopyablePath";
import {
  failureMessage,
  pluginCommandOptions,
  pluginFilesList,
  updateInputsCommand,
} from "./pluginCommands";
import {
  buildUpdateInputs,
  hiddenSavedInputs,
  initialConfigureDraft,
  isConfigureDraftDirty,
  pluginHasInputs,
  type HiddenSavedInput,
  type InputDraftValue,
  type InputSpecs,
} from "./pluginInputs";
import { PluginInputsFields } from "./PluginInputsFields";
import { PluginHooksSection } from "./PluginHooksSection";
import {
  mcpServerViews,
  PluginFilesTab,
  PluginMcpServersSection,
  PluginSkillsTab,
} from "./PluginInspectSections";
import {
  isUnsupportedPluginRpc,
  pluginConnectingServers,
  pluginHasRuntimeIssues,
  pluginNeedsAuthServers,
  pluginRuntimeProblems,
  pluginServerFailures,
  switchChanges,
  unsupportedPluginsText,
  type EnvironmentPluginGroup,
  type PluginDetailInstalledEnvironment,
  type PluginDetailMissingEnvironment,
  type PluginDetailView,
  type ProjectPluginRow,
  type ScopeEnvironment,
} from "./pluginScope";
import { PluginSourceLink } from "./PluginSourceLink";
import { useReadPluginFile } from "./useReadPluginFile";

type InstalledRow = Extract<ProjectPluginRow, { readonly kind: "installed" }>;
type PluginDetailTab = "overview" | "mcp" | "skills" | "hooks" | "files";

const countLabel = (count: number, singular: string) =>
  `${count} ${count === 1 ? singular : `${singular}s`}`;

const pluginNotes = (plugin: FidePluginEntry): readonly string[] => {
  const { definition } = plugin;
  if (definition.status !== "ok") return [];
  const skipped = definition.skipped ?? [];
  const skippedReasons = new Set(skipped.map((item) => item.reason));
  const advisoryWarnings = definition.warnings.filter(
    (warning) => ![...skippedReasons].some((reason) => warning.includes(reason)),
  );
  return [...advisoryWarnings, ...skipped.map((item) => `Skipped ${item.name}: ${item.reason}`)];
};

export function FidePluginDetailView({
  detail,
  selectedEnvironmentId,
  otherInstallableEnvironments,
  projectTitle,
  allProjects,
  busy,
  errors,
  loading,
  connectedCount,
  onBack,
  onRefresh,
  onRetryPlugin,
  onOAuthChanged,
  onInputsSaved,
  onRemove,
  onSetProjectEnabled,
  onSetScopedProjectEnabled,
  onInstallMissing,
  onInstallOnAnotherEnvironment,
}: {
  readonly detail: PluginDetailView;
  readonly selectedEnvironmentId?: string | undefined;
  readonly otherInstallableEnvironments: number;
  readonly projectTitle: string;
  readonly allProjects: ReadonlyArray<
    ProjectFaviconProject & {
      readonly id: ProjectId;
      readonly isScratch?: boolean | undefined;
    }
  >;
  readonly busy: ReadonlySet<string>;
  readonly errors: Readonly<Record<string, string>>;
  readonly loading: boolean;
  readonly connectedCount: number;
  readonly onBack: () => void;
  readonly onRefresh: () => void;
  readonly onRetryPlugin: (environment: ScopeEnvironment, name: string) => void;
  readonly onOAuthChanged: (environmentId: EnvironmentId) => void;
  readonly onInputsSaved: (environmentId: EnvironmentId) => void;
  readonly onRemove: (environment: ScopeEnvironment, name: string) => void;
  readonly onSetProjectEnabled: (
    environmentId: EnvironmentId,
    name: string,
    projectId: ProjectId,
    enabled: boolean,
  ) => void;
  readonly onSetScopedProjectEnabled: (row: InstalledRow, enabled: boolean) => void;
  readonly onInstallMissing: (rows: readonly PluginDetailMissingEnvironment[]) => void;
  readonly onInstallOnAnotherEnvironment: (item: PluginDetailInstalledEnvironment) => void;
}) {
  const activeItem =
    (selectedEnvironmentId !== undefined
      ? detail.installed.find((item) => item.environment.environmentId === selectedEnvironmentId)
      : undefined) ?? detail.installed[0];
  const headerEntry = activeItem?.entry ?? detail.entry;
  const version = headerEntry?.version;
  const description =
    headerEntry?.definition.status === "ok" ? headerEntry.definition.description : undefined;
  const activeProjects =
    activeItem === undefined
      ? []
      : allProjects.filter(
          (project) =>
            project.environmentId === activeItem.environment.environmentId &&
            project.isScratch !== true,
        );
  const activeKey =
    activeItem === undefined
      ? null
      : `${activeItem.environment.environmentId}\n${activeItem.entry.name}`;
  const activeBusy = activeKey !== null && busy.has(activeKey);
  const activeError = activeKey === null ? undefined : errors[activeKey];
  const activeHasIssues = activeItem !== undefined && pluginHasRuntimeIssues(activeItem.entry);
  const activeStatusBadge = activeItem === undefined ? null : statusBadgeFor(activeItem);
  const activeExecutionTier =
    activeItem !== undefined && activeItem.entry.definition.status === "ok"
      ? activeItem.entry.definition.executionTier
      : undefined;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      <div className="flex shrink-0 flex-wrap items-start justify-between gap-3 ps-3 pe-10 sm:ps-4">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <PlugIcon className="size-4.5 shrink-0 text-foreground" />
            <h2 className="truncate text-lg font-semibold text-foreground">{detail.name}</h2>
            {activeItem !== undefined ? (
              <Badge size="sm" variant="outline">
                {activeItem.environment.machineKind ? (
                  <EnvironmentMachineIcon
                    aria-hidden
                    kind={activeItem.environment.machineKind}
                    className="size-3 shrink-0 text-muted-foreground"
                  />
                ) : null}
                <span>{activeItem.environment.label}</span>
              </Badge>
            ) : null}
            {version ? (
              <Badge size="sm" variant="outline">
                {version}
              </Badge>
            ) : null}
            {activeExecutionTier !== undefined ? (
              <Badge
                size="sm"
                variant={activeExecutionTier === "local-code" ? "warning" : "outline"}
              >
                {activeExecutionTier === "local-code" ? "Runs local code" : "No local code"}
              </Badge>
            ) : null}
            {activeStatusBadge}
          </div>
          {description ? <p className="text-xs text-muted-foreground">{description}</p> : null}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {activeItem !== undefined && activeHasIssues ? (
            <Button
              size="xs"
              variant="outline"
              disabled={activeBusy}
              onClick={() => onRetryPlugin(activeItem.environment, activeItem.entry.name)}
            >
              <RefreshCwIcon className={cn("size-3", activeBusy && "animate-spin")} />
              Retry
            </Button>
          ) : null}
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label="Refresh plugin"
                  disabled={connectedCount === 0 || loading}
                  onClick={onRefresh}
                />
              }
            >
              <RefreshCwIcon className={cn("size-3.5", loading && "animate-spin")} />
            </TooltipTrigger>
            <TooltipPopup side="bottom">Refresh</TooltipPopup>
          </Tooltip>
        </div>
      </div>

      {activeItem === undefined ? (
        <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-3 sm:px-4">
          <SettingsSection title={detail.name} hideTitle>
            {loading ? (
              <SettingsRow
                title={
                  <span className="inline-flex items-center gap-2">
                    <Spinner className="size-3.5" />
                    <span>Loading {detail.name}…</span>
                  </span>
                }
              />
            ) : detail.pending.length > 0 ? (
              detail.pending.map((group) => (
                <SettingsRow
                  key={group.environment.environmentId}
                  title={
                    <span className="flex items-center gap-2">
                      {group.environment.machineKind ? (
                        <EnvironmentMachineIcon
                          aria-hidden
                          kind={group.environment.machineKind}
                          className="size-4 shrink-0 text-muted-foreground"
                        />
                      ) : null}
                      <span className="truncate">{group.environment.label}</span>
                    </span>
                  }
                  description={pendingEnvironmentText(group)}
                />
              ))
            ) : detail.missing.length > 0 ? (
              detail.missing.map((row) => (
                <SettingsRow
                  key={row.environment.environmentId}
                  title={`Not installed on ${row.environment.label}`}
                  description={
                    row.install.kind === "folder"
                      ? `Installed from a folder on ${row.install.fromLabel}, which can't be copied. Install it from a folder on ${row.environment.label}.`
                      : `Install ${detail.name} from GitHub on ${row.environment.label}.`
                  }
                  control={
                    <Button size="sm" variant="outline" onClick={() => onInstallMissing([row])}>
                      {row.install.kind === "github" ? "Install" : "Install from a folder"}
                    </Button>
                  }
                />
              ))
            ) : (
              <SettingsRow
                title="Not installed on this environment"
                description={`${detail.name} is not installed here.`}
                control={
                  <Button size="sm" variant="outline" onClick={onBack}>
                    All plugins
                  </Button>
                }
              />
            )}
          </SettingsSection>
        </div>
      ) : (
        <PluginEnvironmentDetail
          key={`${activeItem.environment.environmentId}:${activeItem.entry.name}`}
          item={activeItem}
          otherInstallableEnvironments={otherInstallableEnvironments}
          projectTitle={projectTitle}
          projects={activeProjects}
          busy={activeBusy}
          error={activeError}
          onBack={onBack}
          onRetry={() => onRetryPlugin(activeItem.environment, activeItem.entry.name)}
          onOAuthChanged={() => onOAuthChanged(activeItem.environment.environmentId)}
          onInputsSaved={() => onInputsSaved(activeItem.environment.environmentId)}
          onRemove={() => onRemove(activeItem.environment, activeItem.entry.name)}
          onSetProjectEnabled={(projectId, enabled) =>
            onSetProjectEnabled(
              activeItem.environment.environmentId,
              activeItem.entry.name,
              projectId,
              enabled,
            )
          }
          onSetScopedProjectEnabled={onSetScopedProjectEnabled}
          onInstallOnAnotherEnvironment={() => onInstallOnAnotherEnvironment(activeItem)}
        />
      )}
    </div>
  );
}

function statusBadgeFor(item: PluginDetailInstalledEnvironment) {
  const { entry } = item;
  const unavailable = entry.definition.status === "unavailable";
  const serverFailures = pluginServerFailures(entry);
  const needsAuthServers = pluginNeedsAuthServers(entry);
  const connectingServers = pluginConnectingServers(entry);

  if (unavailable) {
    return (
      <Badge size="sm" variant="warning">
        Unavailable
      </Badge>
    );
  }
  if (serverFailures.length > 0) {
    return (
      <Badge size="sm" variant="error">
        {serverFailures.length === 1 ? "Server failed" : `${serverFailures.length} servers failed`}
      </Badge>
    );
  }
  if (entry.hooksPendingReview === true) {
    return (
      <Badge size="sm" variant="warning">
        Review hooks
      </Badge>
    );
  }
  if (needsAuthServers.length > 0) {
    return (
      <Badge size="sm" variant="warning">
        {needsAuthServers.some((server) => server.hasGrant)
          ? "Reconnect required"
          : "Sign in required"}
      </Badge>
    );
  }
  if (connectingServers.length > 0) {
    return (
      <Badge size="sm" variant="outline">
        Connecting…
      </Badge>
    );
  }
  return null;
}

function StatCard({
  icon: Icon,
  label,
  value,
  detail,
  tone = "default",
  onClick,
}: {
  readonly icon: ComponentType<{ readonly className?: string }>;
  readonly label: string;
  readonly value: string;
  readonly detail: string;
  readonly tone?: "default" | "warning" | "destructive";
  readonly onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="group flex min-w-0 cursor-pointer flex-col gap-1.5 rounded-xl border border-border/70 bg-card/50 p-3 text-left transition-colors outline-none hover:border-border hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      onClick={onClick}
    >
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <Icon aria-hidden className="size-3.5 shrink-0" />
          <span className="truncate">{label}</span>
        </span>
        <ChevronRightIcon
          aria-hidden
          className="size-3.5 shrink-0 text-muted-foreground/70 transition-transform group-hover:translate-x-0.5"
        />
      </div>
      <span className="text-lg font-semibold tabular-nums text-foreground">{value}</span>
      <span
        className={cn(
          "truncate text-xs",
          tone === "destructive"
            ? "text-destructive"
            : tone === "warning"
              ? "text-warning"
              : "text-muted-foreground",
        )}
      >
        {detail}
      </span>
    </button>
  );
}

function PluginEnvironmentDetail({
  item,
  otherInstallableEnvironments,
  projectTitle,
  projects,
  busy,
  error,
  onBack,
  onRetry,
  onOAuthChanged,
  onInputsSaved,
  onRemove,
  onSetProjectEnabled,
  onSetScopedProjectEnabled,
  onInstallOnAnotherEnvironment,
}: {
  readonly item: PluginDetailInstalledEnvironment;
  readonly otherInstallableEnvironments: number;
  readonly projectTitle: string;
  readonly projects: ReadonlyArray<ProjectFaviconProject & { readonly id: ProjectId }>;
  readonly busy: boolean;
  readonly error: string | undefined;
  readonly onBack: () => void;
  readonly onRetry: () => void;
  readonly onOAuthChanged: () => void;
  readonly onInputsSaved: () => void;
  readonly onRemove: () => void;
  readonly onSetProjectEnabled: (projectId: ProjectId, enabled: boolean) => void;
  readonly onSetScopedProjectEnabled: (row: InstalledRow, enabled: boolean) => void;
  readonly onInstallOnAnotherEnvironment: () => void;
}) {
  const { environment, entry, projectRow } = item;
  const [tab, setTab] = useState<PluginDetailTab>("overview");
  const [selectedFilePath, setSelectedFilePath] = useState<string | undefined>(undefined);
  const { state: codeState, read: readPluginFile } = useReadPluginFile();
  const filesResult = useAtomValue(
    pluginFilesList({ environmentId: environment.environmentId, input: { name: entry.name } }),
  );
  const filesUnsupported =
    AsyncResult.isFailure(filesResult) && isUnsupportedPluginRpc(filesResult.cause);
  const files = AsyncResult.isSuccess(filesResult) ? filesResult.value.files : [];

  const unavailable = entry.definition.status === "unavailable";
  const runtimeProblems = pluginRuntimeProblems(entry);
  const notes = pluginNotes(entry);
  const enabled = new Set(entry.enabledProjectIds);
  const hasInputs = pluginHasInputs(entry);
  const specs: InputSpecs = entry.definition.status === "ok" ? entry.definition.inputs : {};
  const mcpServers = mcpServerViews(entry);
  const skills = entry.definition.status === "ok" ? entry.definition.skills : [];
  const hooks = entry.definition.status === "ok" ? (entry.definition.hooks ?? []) : [];
  const showFilesTab = entry.definition.status === "ok" && !filesUnsupported;
  const formResetKey = `${environment.environmentId}:${entry.name}:${JSON.stringify(entry.inputs)}:${(entry.redactedInputs ?? []).join(",")}`;
  const serverFailures = pluginServerFailures(entry);
  const needsAuthServers = pluginNeedsAuthServers(entry);
  const connectingServers = pluginConnectingServers(entry);
  const totalTools = mcpServers.reduce(
    (sum, server) => sum + (server.live?.status === "connected" ? server.live.toolCount : 0),
    0,
  );

  const tabs: ReadonlyArray<{
    readonly id: PluginDetailTab;
    readonly label: string;
    readonly count?: number | undefined;
    readonly attention?: boolean | undefined;
  }> = [
    { id: "overview", label: "Overview" },
    ...(mcpServers.length > 0
      ? [
          {
            id: "mcp" as const,
            label: "MCP servers",
            count: mcpServers.length,
            attention: serverFailures.length > 0 || needsAuthServers.length > 0,
          },
        ]
      : []),
    ...(skills.length > 0
      ? [{ id: "skills" as const, label: "Skills", count: skills.length }]
      : []),
    ...(hooks.length > 0
      ? [
          {
            id: "hooks" as const,
            label: "Hooks",
            count: hooks.length,
            attention: entry.hooksPendingReview === true,
          },
        ]
      : []),
    ...(showFilesTab
      ? [
          {
            id: "files" as const,
            label: "Files",
            count: AsyncResult.isSuccess(filesResult) ? files.length : undefined,
          },
        ]
      : []),
  ];

  const resolvedTab: PluginDetailTab = tabs.some((candidate) => candidate.id === tab)
    ? tab
    : "overview";

  const openFile = (relativePath: string) => {
    setSelectedFilePath(relativePath);
    readPluginFile(environment.environmentId, {
      kind: "plugin",
      name: entry.name,
      relativePath,
    });
    setTab("files");
  };

  const hasAlerts =
    unavailable ||
    runtimeProblems.length > 0 ||
    notes.length > 0 ||
    error !== undefined ||
    entry.hooksPendingReview === true;

  const mcpStatDetail =
    serverFailures.length > 0
      ? `${serverFailures.length} failed`
      : needsAuthServers.length > 0
        ? needsAuthServers.some((server) => server.hasGrant)
          ? "Reconnect required"
          : "Sign in required"
        : connectingServers.length > 0
          ? "Connecting…"
          : totalTools > 0
            ? countLabel(totalTools, "enabled tool")
            : "Off";
  const mcpStatTone =
    serverFailures.length > 0 ? "destructive" : needsAuthServers.length > 0 ? "warning" : "default";

  const hasStatCards =
    mcpServers.length > 0 || skills.length > 0 || hooks.length > 0 || showFilesTab;

  return (
    <>
      <div className="shrink-0 overflow-x-auto px-3 sm:px-4">
        <ToggleGroup
          aria-label="Plugin sections"
          variant="segmented"
          value={[resolvedTab]}
          onValueChange={(next) => {
            const value = next[0] as PluginDetailTab | undefined;
            if (value !== undefined) setTab(value);
          }}
        >
          {tabs.map((itemTab) => (
            <Toggle key={itemTab.id} value={itemTab.id}>
              <span>{itemTab.label}</span>
              {itemTab.count !== undefined ? (
                <span className="ms-1 text-xs tabular-nums text-muted-foreground">
                  {itemTab.count}
                </span>
              ) : null}
              {itemTab.attention ? (
                <span aria-hidden className="ms-1 inline-block size-1.5 rounded-full bg-warning" />
              ) : null}
            </Toggle>
          ))}
        </ToggleGroup>
      </div>

      {resolvedTab === "files" ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden px-3 sm:px-4">
          <PluginFilesTab
            environmentId={environment.environmentId}
            entry={entry}
            selectedPath={selectedFilePath}
            codeState={codeState}
            onSelectPath={openFile}
            onEditedWithAgent={onBack}
          />
        </div>
      ) : (
        <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-3 sm:px-4">
          {resolvedTab === "overview" ? (
            <>
              {hasAlerts ? (
                <div className="space-y-2 rounded-xl border border-border/70 bg-muted/25 px-3.5 py-3 text-xs sm:px-4">
                  {unavailable && entry.definition.status === "unavailable" ? (
                    <p role="alert" className="text-destructive">
                      {entry.definition.problem}
                    </p>
                  ) : null}
                  {runtimeProblems.map((problem) => (
                    <p key={problem} className="text-warning">
                      {problem}
                    </p>
                  ))}
                  {notes.map((note) => (
                    <p key={note} className="text-warning">
                      {note}
                    </p>
                  ))}
                  {entry.hooksPendingReview === true ? (
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-warning">
                        This plugin has hooks waiting for your review before they can run.
                      </p>
                      <Button size="xs" variant="outline" onClick={() => setTab("hooks")}>
                        Review hooks
                      </Button>
                    </div>
                  ) : null}
                  {error ? (
                    <p role="alert" className="text-destructive">
                      {error}
                    </p>
                  ) : null}
                </div>
              ) : null}

              {hasStatCards ? (
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4">
                  {mcpServers.length > 0 ? (
                    <StatCard
                      icon={ServerIcon}
                      label="MCP servers"
                      value={String(mcpServers.length)}
                      detail={mcpStatDetail}
                      tone={mcpStatTone}
                      onClick={() => setTab("mcp")}
                    />
                  ) : null}
                  {skills.length > 0 ? (
                    <StatCard
                      icon={BookOpenIcon}
                      label="Skills"
                      value={String(skills.length)}
                      detail={skills.map((skill) => skill.name).join(", ")}
                      onClick={() => setTab("skills")}
                    />
                  ) : null}
                  {hooks.length > 0 ? (
                    <StatCard
                      icon={WebhookIcon}
                      label="Hooks"
                      value={String(hooks.length)}
                      detail={entry.hooksPendingReview === true ? "Needs review" : "Approved"}
                      tone={entry.hooksPendingReview === true ? "warning" : "default"}
                      onClick={() => setTab("hooks")}
                    />
                  ) : null}
                  {showFilesTab ? (
                    <StatCard
                      icon={FileCode2Icon}
                      label="Files"
                      value={AsyncResult.isSuccess(filesResult) ? String(files.length) : "…"}
                      detail="Browse plugin source"
                      onClick={() => setTab("files")}
                    />
                  ) : null}
                </div>
              ) : null}

              {entry.definition.status === "ok" && (
                <PluginViewPermissions plugin={entry.name} views={entry.definition.views} />
              )}
              {entry.definition.status === "ok" && entry.definition.connections?.length ? (
                <PluginConnectionBindingsSection
                  environmentId={environment.environmentId}
                  entry={entry}
                  dependencies={entry.definition.connections}
                  projectId={projectRow?.members[0]?.id ?? null}
                />
              ) : null}
              {entry.viewsPendingReview?.length ? (
                <p className="text-sm text-warning">
                  Open a view in the affected project to review its permissions.
                </p>
              ) : null}
              <SettingsSection
                title={
                  projectRow !== undefined
                    ? `Project access on ${environment.label}`
                    : `Projects on ${environment.label}`
                }
                icon={
                  environment.machineKind ? (
                    <EnvironmentMachineIcon
                      aria-hidden
                      kind={environment.machineKind}
                      className="size-4 shrink-0 text-muted-foreground"
                    />
                  ) : undefined
                }
              >
                {projectRow !== undefined ? (
                  (() => {
                    const memberProject = projects.find((candidate) =>
                      projectRow.members.some((member) => member.id === candidate.id),
                    );
                    return (
                      <SettingsRow
                        title={
                          <span className="inline-flex min-w-0 items-center gap-2">
                            {memberProject !== undefined ? (
                              <ProjectFavicon project={memberProject} className="size-4 shrink-0" />
                            ) : null}
                            <span className="truncate">{projectTitle}</span>
                          </span>
                        }
                        description={
                          projectRow.state === "partial"
                            ? `On for ${projectRow.members.filter((member) => entry.enabledProjectIds.includes(member.id)).length} of ${projectRow.members.length} checkouts.`
                            : undefined
                        }
                        control={
                          <Switch
                            checked={projectRow.state === "on"}
                            disabled={busy || (unavailable && projectRow.state === "off")}
                            aria-label={`Turn ${entry.name} on for ${projectTitle}`}
                            onCheckedChange={(checked) => {
                              if (switchChanges(projectRow, checked).length > 0) {
                                onSetScopedProjectEnabled(projectRow, checked);
                              }
                            }}
                          />
                        }
                      />
                    );
                  })()
                ) : projects.length === 0 ? (
                  <SettingsRow
                    title="No projects yet"
                    description={`Add a project on ${environment.label} to turn ${entry.name} on.`}
                  />
                ) : (
                  projects.map((project) => (
                    <SettingsRow
                      key={project.id}
                      title={
                        <span className="inline-flex min-w-0 items-center gap-2">
                          <ProjectFavicon project={project} className="size-4 shrink-0" />
                          <span className="truncate">{project.title}</span>
                        </span>
                      }
                      control={
                        <Switch
                          checked={enabled.has(project.id)}
                          disabled={busy || (unavailable && !enabled.has(project.id))}
                          aria-label={`Turn ${entry.name} on for ${project.title}`}
                          onCheckedChange={(checked) => onSetProjectEnabled(project.id, checked)}
                        />
                      }
                    />
                  ))
                )}
              </SettingsSection>

              {hasInputs ? (
                <SettingsSection title="Settings">
                  <div className="px-3 py-3 sm:px-4">
                    <PluginInlineInputsForm
                      key={formResetKey}
                      environment={environment}
                      entry={entry}
                      specs={specs}
                      onSaved={onInputsSaved}
                    />
                  </div>
                </SettingsSection>
              ) : null}

              <SettingsSection title="Source">
                <SettingsRow
                  title={entry.source !== undefined ? "GitHub source" : "Local folder"}
                  description={
                    entry.source !== undefined ? (
                      <PluginSourceLink source={entry.source} />
                    ) : (
                      <FideCopyablePath path={entry.root} className="text-2xs" />
                    )
                  }
                  control={
                    <Button
                      size="xs"
                      variant="destructive-outline"
                      disabled={busy}
                      onClick={onRemove}
                    >
                      <Trash2Icon className="size-3.5" />
                      Remove
                    </Button>
                  }
                />
                <SettingsRow
                  title="Environment"
                  description={
                    <span className="inline-flex items-center gap-1.5">
                      {environment.machineKind ? (
                        <EnvironmentMachineIcon
                          aria-hidden
                          kind={environment.machineKind}
                          className="size-3.5 shrink-0 text-muted-foreground"
                        />
                      ) : null}
                      <span>Installed on {environment.label}</span>
                    </span>
                  }
                  control={
                    otherInstallableEnvironments > 0 ? (
                      <Button size="xs" variant="outline" onClick={onInstallOnAnotherEnvironment}>
                        Clone to another environment…
                      </Button>
                    ) : undefined
                  }
                />
              </SettingsSection>
            </>
          ) : null}

          {resolvedTab === "mcp" ? (
            <PluginMcpServersSection
              environmentId={environment.environmentId}
              entry={entry}
              busy={busy}
              onRetry={onRetry}
              onOAuthChanged={onOAuthChanged}
            />
          ) : null}

          {resolvedTab === "skills" ? (
            <PluginSkillsTab entry={entry} files={files} onOpenFile={openFile} />
          ) : null}

          {resolvedTab === "hooks" ? (
            <PluginHooksSection
              environment={environment}
              entry={entry}
              onApproved={onInputsSaved}
            />
          ) : null}
        </div>
      )}
    </>
  );
}

function PluginInlineInputsForm({
  environment,
  entry,
  specs,
  onSaved,
}: {
  readonly environment: ScopeEnvironment;
  readonly entry: FidePluginEntry;
  readonly specs: InputSpecs;
  readonly onSaved: () => void;
}) {
  const redacted = new Set(entry.redactedInputs ?? []);
  const hasSensitiveInput = Object.values(specs).some((spec) => spec.sensitive === true);
  const [draft, setDraft] = useState<Record<string, InputDraftValue>>(() =>
    initialConfigureDraft(specs, entry),
  );
  const [cleared, setCleared] = useState<ReadonlySet<string>>(new Set());
  const [showErrors, setShowErrors] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [pendingHidden, setPendingHidden] = useState<readonly HiddenSavedInput[] | null>(null);
  const runUpdateInputs = useAtomCommand(updateInputsCommand, pluginCommandOptions);

  const built = buildUpdateInputs(specs, draft, redacted, cleared);
  const dirty = isConfigureDraftDirty(specs, draft, entry, cleared);

  const updateField = (key: string, value: InputDraftValue) => {
    setDraft((current) => ({ ...current, [key]: value }));
    if (cleared.has(key)) {
      setCleared((current) => {
        const next = new Set(current);
        next.delete(key);
        return next;
      });
    }
    setSavedNotice(false);
    setProblem(null);
  };

  const toggleClear = (key: string, clear: boolean) => {
    setCleared((current) => {
      const next = new Set(current);
      if (clear) next.add(key);
      else next.delete(key);
      return next;
    });
    if (clear) {
      setDraft((current) => ({ ...current, [key]: "" }));
    }
    setSavedNotice(false);
    setProblem(null);
  };

  const resetDraft = () => {
    setDraft(initialConfigureDraft(specs, entry));
    setCleared(new Set());
    setShowErrors(false);
    setSavedNotice(false);
    setProblem(null);
  };

  const commitSave = async (clearHiddenKeys: readonly string[]) => {
    const payload = buildUpdateInputs(specs, draft, redacted, cleared, { clearHiddenKeys });
    if (!payload.ok) {
      setShowErrors(true);
      setPendingHidden(null);
      return;
    }
    setPendingHidden(null);
    setSaving(true);
    setProblem(null);
    setSavedNotice(false);
    const outcome = await runUpdateInputs({
      environmentId: environment.environmentId,
      input: {
        name: entry.name,
        inputs: payload.inputs,
        ...(payload.clearInputs.length > 0 ? { clearInputs: [...payload.clearInputs] } : {}),
      },
    });
    setSaving(false);
    if (outcome._tag === "Failure") {
      setProblem(
        isUnsupportedPluginRpc(outcome.cause)
          ? unsupportedPluginsText(environment)
          : failureMessage(outcome),
      );
      return;
    }
    setCleared(new Set());
    setSavedNotice(true);
    onSaved();
  };

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (saving) return;
    if (!built.ok) {
      setShowErrors(true);
      return;
    }
    const hidden = hiddenSavedInputs(specs, draft, entry.inputs, redacted);
    if (hidden.length > 0) {
      setPendingHidden(hidden);
      return;
    }
    void commitSave([]);
  };

  const footerNote = savedNotice
    ? "Saved. Affected MCP servers are reconnecting."
    : hasSensitiveInput
      ? "Secrets stay in this environment's secret store."
      : null;

  return (
    <>
      <form className="space-y-4" aria-busy={saving} onSubmit={handleSubmit}>
        <PluginInputsFields
          environmentId={environment.environmentId}
          specs={specs}
          draft={draft}
          errors={showErrors && !built.ok ? built.errors : {}}
          disabled={saving}
          mode="configure"
          redacted={redacted}
          cleared={cleared}
          onChange={updateField}
          onToggleClear={toggleClear}
        />

        {problem !== null ? (
          <p role="alert" className="text-xs text-destructive">
            {problem}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <p className="text-xs text-muted-foreground">{footerNote ?? ""}</p>
          <div className="flex items-center gap-2">
            {dirty ? (
              <Button
                type="button"
                size="sm"
                variant="ghost-muted"
                disabled={saving}
                onClick={resetDraft}
              >
                Reset
              </Button>
            ) : null}
            <Button type="submit" size="sm" disabled={saving || !dirty || !built.ok}>
              {saving ? "Saving…" : "Save settings"}
            </Button>
          </div>
        </div>
      </form>

      {pendingHidden !== null ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !saving) setPendingHidden(null);
          }}
        >
          <DialogPopup>
            <DialogHeader>
              <DialogTitle>Clear hidden settings?</DialogTitle>
              <DialogDescription>
                This change hides{" "}
                {pendingHidden
                  .map((item) => (item.sensitive ? `${item.title} (secret)` : item.title))
                  .join(", ")}
                , which {pendingHidden.length === 1 ? "has a saved value" : "have saved values"} on{" "}
                <span className="font-medium text-foreground">{environment.label}</span>. Inactive
                settings are not sent to MCP servers.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={saving}
                onClick={() => setPendingHidden(null)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={saving}
                onClick={() => void commitSave([])}
              >
                Keep saved
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={saving}
                onClick={() => void commitSave(pendingHidden.map((item) => item.key))}
              >
                Clear hidden settings
              </Button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      ) : null}
    </>
  );
}

const pendingEnvironmentText = (group: EnvironmentPluginGroup): string => {
  switch (group.state.kind) {
    case "not-connected":
      return `${group.environment.label} is not connected (${group.state.status}). Connect it to manage its plugins.`;
    case "loading":
      return `Loading plugins on ${group.environment.label}…`;
    case "unsupported":
      return unsupportedPluginsText(group.environment);
    case "failed":
      return `Could not list plugins on ${group.environment.label}: ${group.state.message}`;
    case "loaded":
      return "";
  }
};
