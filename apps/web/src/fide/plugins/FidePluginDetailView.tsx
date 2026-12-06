import type { EnvironmentId, FidePluginEntry, ProjectId } from "@t3tools/contracts";
import { ChevronRightIcon, PuzzleIcon, RefreshCwIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import { EnvironmentMachineIcon } from "~/components/EnvironmentMachineIcon";
import { ITEM_ROW_CLASSNAME } from "~/components/settings/itemRows";
import { SettingsGroup } from "~/components/settings/SettingsGroup";
import { SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Switch } from "~/components/ui/switch";
import { cn } from "~/lib/utils";
import { useAtomCommand } from "~/state/use-atom-command";

import { failureMessage, pluginCommandOptions, updateInputsCommand } from "./pluginCommands";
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
import { PluginContentSections, PluginMcpServersSection } from "./PluginInspectSections";
import {
  formatMcpServerSummary,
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

type InstalledRow = Extract<ProjectPluginRow, { readonly kind: "installed" }>;

const countLabel = (count: number, singular: string) =>
  `${count} ${count === 1 ? singular : `${singular}s`}`;

const pluginCapabilities = (plugin: FidePluginEntry) => {
  const { definition } = plugin;
  if (definition.status !== "ok") return { parts: [] as string[], notes: [] as string[] };
  const parts = [
    definition.skills.length > 0
      ? `Skills: ${definition.skills.map((skill) => skill.name).join(", ")}`
      : null,
    formatMcpServerSummary(plugin),
  ].filter((part): part is string => part !== null);
  const skipped = definition.skipped ?? [];
  const skippedReasons = new Set(skipped.map((item) => item.reason));
  const advisoryWarnings = definition.warnings.filter(
    (warning) => ![...skippedReasons].some((reason) => warning.includes(reason)),
  );
  const notes = [
    ...advisoryWarnings,
    ...skipped.map((item) => `Skipped ${item.name}: ${item.reason}`),
  ];
  return { parts, notes };
};

export function FidePluginDetailView({
  detail,
  multiEnvironmentScope,
  projectTitle,
  allProjects,
  busy,
  errors,
  loading,
  connectedCount,
  onBack,
  onSelectEnvironment,
  onRefresh,
  onRetryPlugin,
  onOAuthChanged,
  onInputsSaved,
  onRemove,
  onSetProjectEnabled,
  onSetScopedProjectEnabled,
  onInstallMissing,
}: {
  readonly detail: PluginDetailView;
  readonly multiEnvironmentScope: boolean;
  readonly projectTitle: string;
  readonly allProjects: ReadonlyArray<{
    readonly id: ProjectId;
    readonly title: string;
    readonly environmentId: EnvironmentId;
    readonly isScratch?: boolean | undefined;
  }>;
  readonly busy: ReadonlySet<string>;
  readonly errors: Readonly<Record<string, string>>;
  readonly loading: boolean;
  readonly connectedCount: number;
  readonly onBack: () => void;
  readonly onSelectEnvironment: (environmentId: EnvironmentId) => void;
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
}) {
  const activeItem = multiEnvironmentScope ? undefined : detail.installed[0];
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
  const activeCapabilities = activeItem === undefined ? null : pluginCapabilities(activeItem.entry);
  const activeHasIssues = activeItem !== undefined && pluginHasRuntimeIssues(activeItem.entry);
  const activeStatusBadge =
    activeItem === undefined ? null : statusBadgeFor(activeItem, activeProjects);
  const activeExecutionTier =
    activeItem !== undefined && activeItem.entry.definition.status === "ok"
      ? activeItem.entry.definition.executionTier
      : undefined;
  const githubMissing = detail.missing.filter((row) => row.install.kind === "github");

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3 px-3 sm:px-4">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <PuzzleIcon className="size-4.5 shrink-0 text-foreground" />
            <h2 className="truncate text-lg font-semibold text-foreground">{detail.name}</h2>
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
          {activeCapabilities !== null && activeCapabilities.parts.length > 0 ? (
            <p className="text-xs text-muted-foreground">{activeCapabilities.parts.join(" · ")}</p>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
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
          <Button
            size="xs"
            variant="ghost-muted"
            disabled={connectedCount === 0 || loading}
            onClick={onRefresh}
          >
            <RefreshCwIcon className={cn("size-3.5", loading && "animate-spin")} />
            Refresh
          </Button>
        </div>
      </div>

      {multiEnvironmentScope ? (
        <div className="space-y-4">
          <p role="status" className="px-3 text-sm text-muted-foreground sm:px-4">
            Choose an environment to manage {detail.name}.
          </p>
          {detail.installed.length > 0 ? (
            <SettingsGroup>
              {detail.installed.map((item) => {
                const envProjects = allProjects.filter(
                  (project) =>
                    project.environmentId === item.environment.environmentId &&
                    project.isScratch !== true,
                );
                return (
                  <button
                    key={item.environment.environmentId}
                    type="button"
                    className={cn(
                      ITEM_ROW_CLASSNAME,
                      "flex w-full min-w-0 cursor-pointer items-center gap-3 text-left outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    )}
                    onClick={() => onSelectEnvironment(item.environment.environmentId)}
                  >
                    {item.environment.machineKind ? (
                      <EnvironmentMachineIcon
                        aria-hidden
                        kind={item.environment.machineKind}
                        className="size-4 shrink-0 text-muted-foreground"
                      />
                    ) : null}
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-2">
                        <span className="truncate text-sm font-medium text-foreground">
                          {item.environment.label}
                        </span>
                        {item.entry.version ? (
                          <span className="shrink-0 text-xs text-muted-foreground">
                            {item.entry.version}
                          </span>
                        ) : null}
                      </span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {pluginCapabilities(item.entry).parts.join(" · ") || "Installed"}
                      </span>
                    </span>
                    {statusBadgeFor(item, envProjects)}
                    <ChevronRightIcon
                      aria-hidden
                      className="size-4 shrink-0 text-muted-foreground"
                    />
                  </button>
                );
              })}
            </SettingsGroup>
          ) : null}

          {detail.missing.length > 0 ? (
            <SettingsSection
              title="Not installed on"
              headerAction={
                githubMissing.length > 1 ? (
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => onInstallMissing(githubMissing)}
                  >
                    Install on {githubMissing.length} environments
                  </Button>
                ) : null
              }
            >
              {detail.missing.map((row) => (
                <SettingsRow
                  key={row.environment.environmentId}
                  title={
                    <span className="flex items-center gap-2">
                      {row.environment.machineKind ? (
                        <EnvironmentMachineIcon
                          aria-hidden
                          kind={row.environment.machineKind}
                          className="size-4 shrink-0 text-muted-foreground"
                        />
                      ) : null}
                      <span className="truncate">{row.environment.label}</span>
                    </span>
                  }
                  description={
                    row.install.kind === "folder"
                      ? `Installed from a folder on ${row.install.fromLabel}, which can't be copied. Install it from a folder on ${row.environment.label}.`
                      : `Install ${detail.name} from GitHub on ${row.environment.label}.`
                  }
                  control={
                    <Button size="xs" variant="outline" onClick={() => onInstallMissing([row])}>
                      {row.install.kind === "github" ? "Install" : "Install from a folder"}
                    </Button>
                  }
                />
              ))}
            </SettingsSection>
          ) : null}

          {detail.pending.length > 0 ? (
            <SettingsSection title="Unavailable environments">
              {detail.pending.map((group) => (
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
              ))}
            </SettingsSection>
          ) : null}
        </div>
      ) : activeItem === undefined ? (
        <SettingsSection title={detail.name} hideTitle>
          {detail.pending.length > 0 ? (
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
      ) : (
        <PluginEnvironmentDetail
          item={activeItem}
          projectTitle={projectTitle}
          projects={activeProjects}
          busy={activeBusy}
          error={activeError}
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
        />
      )}
    </div>
  );
}

function statusBadgeFor(
  item: PluginDetailInstalledEnvironment,
  projects: ReadonlyArray<{ readonly id: ProjectId }>,
) {
  const { entry, projectRow } = item;
  const unavailable = entry.definition.status === "unavailable";
  const serverFailures = pluginServerFailures(entry);
  const needsAuthServers = pluginNeedsAuthServers(entry);
  const connectingServers = pluginConnectingServers(entry);
  const enabled = new Set(entry.enabledProjectIds);
  const enabledCount = projects.filter((project) => enabled.has(project.id)).length;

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
  if (projectRow !== undefined) {
    if (projectRow.state === "on") {
      return (
        <Badge size="sm" variant="success">
          On
        </Badge>
      );
    }
    if (projectRow.state === "partial") {
      return (
        <Badge size="sm" variant="warning">
          Partial
        </Badge>
      );
    }
    return (
      <Badge size="sm" variant="outline">
        Off
      </Badge>
    );
  }
  return enabledCount > 0 ? (
    <Badge size="sm" variant="success">
      On in {countLabel(enabledCount, "project")}
    </Badge>
  ) : (
    <Badge size="sm" variant="outline">
      Off
    </Badge>
  );
}

function PluginEnvironmentDetail({
  item,
  projectTitle,
  projects,
  busy,
  error,
  onRetry,
  onOAuthChanged,
  onInputsSaved,
  onRemove,
  onSetProjectEnabled,
  onSetScopedProjectEnabled,
}: {
  readonly item: PluginDetailInstalledEnvironment;
  readonly projectTitle: string;
  readonly projects: ReadonlyArray<{ readonly id: ProjectId; readonly title: string }>;
  readonly busy: boolean;
  readonly error: string | undefined;
  readonly onRetry: () => void;
  readonly onOAuthChanged: () => void;
  readonly onInputsSaved: () => void;
  readonly onRemove: () => void;
  readonly onSetProjectEnabled: (projectId: ProjectId, enabled: boolean) => void;
  readonly onSetScopedProjectEnabled: (row: InstalledRow, enabled: boolean) => void;
}) {
  const { environment, entry, projectRow } = item;
  const unavailable = entry.definition.status === "unavailable";
  const runtimeProblems = pluginRuntimeProblems(entry);
  const { notes } = pluginCapabilities(entry);
  const enabled = new Set(entry.enabledProjectIds);
  const hasInputs = pluginHasInputs(entry);
  const specs: InputSpecs = entry.definition.status === "ok" ? entry.definition.inputs : {};
  const formResetKey = `${environment.environmentId}:${entry.name}:${JSON.stringify(entry.inputs)}:${(entry.redactedInputs ?? []).join(",")}`;
  // Server failures show on their server under MCP servers.
  const hasAlerts =
    unavailable || runtimeProblems.length > 0 || notes.length > 0 || error !== undefined;

  return (
    <div className="space-y-6">
      {hasAlerts ? (
        <div className="space-y-1.5 rounded-xl border border-border/70 bg-muted/25 px-3.5 py-3 text-xs sm:px-4">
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
          {error ? (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          ) : null}
        </div>
      ) : null}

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

      <SettingsSection title={projectRow !== undefined ? "Project access" : "Enabled projects"}>
        {projectRow !== undefined ? (
          <SettingsRow
            title={projectTitle}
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
        ) : projects.length === 0 ? (
          <SettingsRow
            title="No projects yet"
            description={`Add a project on ${environment.label} to turn ${entry.name} on.`}
          />
        ) : (
          projects.map((project) => (
            <SettingsRow
              key={project.id}
              title={project.title}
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

      <PluginMcpServersSection
        environmentId={environment.environmentId}
        entry={entry}
        busy={busy}
        onRetry={onRetry}
        onOAuthChanged={onOAuthChanged}
      />

      {entry.definition.status === "ok" ? (
        <PluginContentSections environmentId={environment.environmentId} entry={entry} />
      ) : null}

      <SettingsSection title="Source">
        <SettingsRow
          title={entry.source !== undefined ? "GitHub source" : "Local folder"}
          description={
            entry.source !== undefined ? (
              <PluginSourceLink source={entry.source} />
            ) : (
              <span className="break-all font-mono text-2xs">{entry.root}</span>
            )
          }
          control={
            <Button size="xs" variant="destructive-outline" disabled={busy} onClick={onRemove}>
              <Trash2Icon className="size-3.5" />
              Remove
            </Button>
          }
        />
      </SettingsSection>
    </div>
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
