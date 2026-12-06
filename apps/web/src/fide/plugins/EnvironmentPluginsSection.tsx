import { connectionStatusTitle } from "@t3tools/client-runtime/connection";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  resolveEnvironmentMachineKind,
  type EnvironmentId,
  type FidePluginSource,
  type ProjectId,
} from "@t3tools/contracts";
import { ChevronRightIcon, PlusIcon, PuzzleIcon, RefreshCwIcon } from "lucide-react";
import { useContext, useEffect, useState, type ReactNode } from "react";
import { AsyncResult } from "effect/reactivity";
import { useMessages } from "gt-react";

import { EnvironmentMachineIcon } from "~/components/EnvironmentMachineIcon";
import { ITEM_ROW_CLASSNAME } from "~/components/settings/itemRows";
import { SettingsGroup } from "~/components/settings/SettingsGroup";
import { SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
import { settingsScopeEnvironmentLabel } from "~/components/settings/settingsScopeAxis";
import { useSettingsScope } from "~/components/settings/SettingsScopeContext";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { requestConfirmDialog } from "~/confirmDialog";
import { cn } from "~/lib/utils";
import { environmentIdsKey } from "~/state/environmentAtomList";
import { useEnvironments } from "~/state/environments";
import { useProjects } from "~/state/entities";
import { formatEnvironmentQueryError } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";

import { FidePluginDetailView } from "./FidePluginDetailView";
import {
  failureMessage,
  pluginCommandOptions,
  pluginList,
  pluginLists,
  retryCommand,
  setProjectEnabledCommand,
  uninstallCommand,
} from "./pluginCommands";
import { PluginInstallDialog, type PluginInstallTarget } from "./PluginInstallDialog";
import {
  connectingEnvironmentIds,
  defaultProjectIds,
  environmentGroups,
  installTargets,
  isUnsupportedPluginRpc,
  listStateFromFailure,
  pluginDetailView,
  pluginOverview,
  switchChanges,
  unsupportedPluginsText,
  type EnvironmentPluginGroup,
  type PluginDetailMissingEnvironment,
  type PluginListState,
  type PluginOverviewItem,
  type PluginProjectMember,
  type ProjectPluginRow,
  type ScopeEnvironment,
} from "./pluginScope";

type InstallRequest = {
  readonly targets: readonly [PluginInstallTarget, ...PluginInstallTarget[]];
  readonly initialSource?: string;
  readonly recorded?: { readonly source: FidePluginSource; readonly fromLabel: string };
};

type InstalledRow = Extract<ProjectPluginRow, { readonly kind: "installed" }>;

const cardKey = (environmentId: EnvironmentId, name: string) => `${environmentId}\n${name}`;

const statusToneFor = (kind: PluginOverviewItem["status"]["kind"]) => {
  switch (kind) {
    case "failed":
      return "bg-destructive";
    case "unavailable":
    case "needs-auth":
      return "bg-warning";
    case "on":
      return "bg-success";
    case "connecting":
    case "off":
      return "bg-muted-foreground/60";
  }
};

/**
 * Settings → Tools (Plugins tab): defaults to All projects across All environments (grouped by
 * environment), and respects project/checkout/environment filters from the top scope bar.
 */
export function EnvironmentPluginsSection({
  tabs,
  selectedPlugin,
  onSelectPlugin,
}: {
  readonly tabs?: ReactNode;
  readonly selectedPlugin?: string | undefined;
  readonly onSelectPlugin?: (
    name: string | undefined,
    environmentId?: EnvironmentId | null,
  ) => void;
}) {
  const messages = useMessages();
  const registry = useContext(RegistryContext);
  const { scope, search } = useSettingsScope();
  const { environments: allAvailableEnvironments } = useEnvironments();
  const allProjects = useProjects();

  const toScopeEnvironment = (
    environment: (typeof allAvailableEnvironments)[number],
    pool: readonly (typeof allAvailableEnvironments)[number][],
  ): ScopeEnvironment => ({
    environmentId: environment.environmentId,
    label: settingsScopeEnvironmentLabel(environment, pool),
    machineKind: resolveEnvironmentMachineKind(environment.serverConfig),
    fideServer: environment.serverConfig
      ? environment.serverConfig.environment.capabilities.fideServer === true
      : undefined,
    connected: environment.connection.phase === "connected",
    connectionStatus: connectionStatusTitle(environment.connection, messages),
  });

  const allScopeEnvironments = allAvailableEnvironments.map((environment) =>
    toScopeEnvironment(environment, allAvailableEnvironments),
  );
  const members: readonly PluginProjectMember[] =
    scope.kind === "project" || scope.kind === "checkout"
      ? scope.members.map((member) => ({
          environmentId: member.environmentId,
          id: member.id,
          title: member.title,
        }))
      : [];
  const projectTitle = scope.kind === "project" || scope.kind === "checkout" ? scope.label : "";
  const memberEnvironmentIds =
    members.length > 0 ? new Set(members.map((member) => member.environmentId)) : null;
  const scopeEnvironments =
    memberEnvironmentIds !== null
      ? allScopeEnvironments.filter((environment) =>
          memberEnvironmentIds.has(environment.environmentId),
        )
      : search.machine !== undefined
        ? allScopeEnvironments.filter((environment) => environment.environmentId === search.machine)
        : allScopeEnvironments;

  const connectedIds = allScopeEnvironments.flatMap((environment) =>
    environment.connected ? [environment.environmentId] : [],
  );
  const scopeConnectedIds = scopeEnvironments.flatMap((environment) =>
    environment.connected ? [environment.environmentId] : [],
  );
  const results = useAtomValue(pluginLists(environmentIdsKey(connectedIds)));
  const lists = new Map(
    connectedIds.map((environmentId, index): [EnvironmentId, PluginListState] => {
      const result = results[index]!;
      return [
        environmentId,
        AsyncResult.isSuccess(result)
          ? { kind: "loaded", plugins: result.value.plugins }
          : AsyncResult.isFailure(result)
            ? listStateFromFailure(
                result.cause,
                formatEnvironmentQueryError(result.cause, messages),
              )
            : { kind: "loading" },
      ];
    }),
  );

  const groups = environmentGroups(scopeEnvironments, lists);
  const allGroups = environmentGroups(allScopeEnvironments, lists);

  const scopedGroups = groups;
  const groupByEnvironment = scopedGroups.length > 1;
  const overview = pluginOverview(groups, members);
  const detail =
    selectedPlugin !== undefined
      ? pluginDetailView(groups, selectedPlugin, members, allGroups)
      : null;

  const targetFor = (environment: ScopeEnvironment): PluginInstallTarget => ({
    environmentId: environment.environmentId,
    label: environment.label,
    machineKind: environment.machineKind,
    fideServer: environment.fideServer,
    projects: allProjects.filter(
      (project) =>
        project.environmentId === environment.environmentId && project.isScratch !== true,
    ),
    defaultProjectIds: defaultProjectIds(members, environment.environmentId),
  });
  const targetsFor = (list: readonly ScopeEnvironment[]) => {
    const [first, ...rest] = list.map(targetFor);
    return first === undefined ? null : ([first, ...rest] as const);
  };
  const headerTargets = targetsFor(installTargets(groups));

  const runUninstall = useAtomCommand(uninstallCommand, pluginCommandOptions);
  const runSetProjectEnabled = useAtomCommand(setProjectEnabledCommand, pluginCommandOptions);
  const runRetry = useAtomCommand(retryCommand, pluginCommandOptions);
  const [installing, setInstalling] = useState<InstallRequest | null>(null);
  const [cardErrors, setCardErrors] = useState<Readonly<Record<string, string>>>({});
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());

  const markBusy = (key: string, on: boolean) =>
    setBusy((current) => {
      const next = new Set(current);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });

  const reload = (environmentIds: readonly EnvironmentId[] = scopeConnectedIds) => {
    for (const environmentId of environmentIds) {
      registry.refresh(pluginList({ environmentId, input: {} }));
    }
  };

  const loading = groups.some((group) => group.state.kind === "loading");
  const connectingKey = connectingEnvironmentIds(groups).join(",");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps a refresh timer while an MCP server is connecting.
  useEffect(() => {
    if (connectingKey === "") return;
    const ids = connectingKey.split(",") as EnvironmentId[];
    const timer = window.setInterval(() => {
      for (const environmentId of ids) {
        registry.refresh(pluginList({ environmentId, input: {} }));
      }
    }, 1500);
    return () => window.clearInterval(timer);
  }, [connectingKey, registry]);

  const setCardError = (key: string, message: string | null) =>
    setCardErrors((current) => {
      const next = { ...current };
      if (message === null) delete next[key];
      else next[key] = message;
      return next;
    });

  const openPlugin = (name: string, environmentId: EnvironmentId) => {
    const alreadyScopedToEnvironment = search.machine === environmentId;
    onSelectPlugin?.(name, alreadyScopedToEnvironment ? undefined : environmentId);
  };

  const clearSelectedPlugin = () => {
    onSelectPlugin?.(undefined);
  };

  const remove = async (environment: ScopeEnvironment, name: string) => {
    const confirmed = await requestConfirmDialog(
      `Remove ${name} from ${environment.label}?\nIts tools and skills leave every project there.`,
      { variant: "destructive" },
    );
    if (confirmed !== true) return;
    const key = cardKey(environment.environmentId, name);
    markBusy(key, true);
    setCardError(key, null);
    // Commands settle into results instead of throwing, so cleanup follows the await.
    const outcome = await runUninstall({
      environmentId: environment.environmentId,
      input: { name },
    });
    markBusy(key, false);
    if (outcome._tag === "Failure") {
      setCardError(key, failureMessage(outcome));
      return;
    }
    reload([environment.environmentId]);
    if (selectedPlugin === name) {
      clearSelectedPlugin();
    }
  };

  const setEnabled = async (
    environmentId: EnvironmentId,
    name: string,
    projectIds: readonly ProjectId[],
    enabled: boolean,
  ) => {
    const key = cardKey(environmentId, name);
    markBusy(key, true);
    setCardError(key, null);
    let problem: string | null = null;
    let changed = 0;
    for (const projectId of projectIds) {
      const outcome = await runSetProjectEnabled({
        environmentId,
        input: { name, projectId, enabled },
      });
      if (outcome._tag === "Failure") {
        problem = failureMessage(outcome);
        if (projectIds.length > 1) {
          problem += ` ${changed} of ${projectIds.length} checkouts were changed before it stopped.`;
        }
        break;
      }
      changed += 1;
    }
    markBusy(key, false);
    if (problem !== null) setCardError(key, problem);
    reload([environmentId]);
  };

  const retryPlugin = async (environment: ScopeEnvironment, name: string) => {
    const key = cardKey(environment.environmentId, name);
    markBusy(key, true);
    setCardError(key, null);
    const outcome = await runRetry({
      environmentId: environment.environmentId,
      input: { name },
    });
    markBusy(key, false);
    if (outcome._tag === "Failure") {
      setCardError(
        key,
        isUnsupportedPluginRpc(outcome.cause)
          ? unsupportedPluginsText(environment)
          : failureMessage(outcome),
      );
      return;
    }
    reload([environment.environmentId]);
  };

  const installMissing = (rows: readonly PluginDetailMissingEnvironment[]) => {
    const first = rows[0];
    const targets = targetsFor(rows.map((candidate) => candidate.environment));
    if (first === undefined || targets === null) return;
    setInstalling(
      first.install.kind === "github"
        ? { targets, initialSource: first.install.url, recorded: first.install }
        : { targets },
    );
  };

  return (
    <div className="space-y-6">
      {detail !== null ? (
        <FidePluginDetailView
          detail={detail}
          multiEnvironmentScope={groupByEnvironment}
          projectTitle={projectTitle}
          allProjects={allProjects}
          busy={busy}
          errors={cardErrors}
          loading={loading}
          connectedCount={scopeConnectedIds.length}
          onBack={clearSelectedPlugin}
          onSelectEnvironment={(environmentId) => onSelectPlugin?.(detail.name, environmentId)}
          onRefresh={() => reload()}
          onRetryPlugin={(environment, name) => void retryPlugin(environment, name)}
          onOAuthChanged={(environmentId) => reload([environmentId])}
          onInputsSaved={(environmentId) => reload([environmentId])}
          onRemove={(environment, name) => void remove(environment, name)}
          onSetProjectEnabled={(environmentId, name, projectId, enabled) =>
            void setEnabled(environmentId, name, [projectId], enabled)
          }
          onSetScopedProjectEnabled={(row: InstalledRow, enabled: boolean) =>
            void setEnabled(
              row.environment.environmentId,
              row.entry.name,
              switchChanges(row, enabled),
              enabled,
            )
          }
          onInstallMissing={installMissing}
        />
      ) : (
        <>
          <div id="tools-plugins" className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 sm:px-4">
              {tabs ?? (
                <p role="status" className="text-sm text-muted-foreground">
                  {scopeEnvironments.length === 0
                    ? "Connect an environment to manage its plugins."
                    : overview.items.length > 0
                      ? "Choose a plugin to manage its settings, sign-in, and enabled projects."
                      : "Install a plugin from GitHub or a local folder on an environment."}
                </p>
              )}
              <div className="flex shrink-0 items-center gap-1.5">
                <Button
                  size="xs"
                  variant="ghost-muted"
                  disabled={scopeConnectedIds.length === 0 || loading}
                  onClick={() => reload()}
                >
                  <RefreshCwIcon className={cn("size-3.5", loading && "animate-spin")} />
                  Refresh
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={headerTargets === null || busy.size > 0}
                  onClick={() =>
                    headerTargets !== null && setInstalling({ targets: headerTargets })
                  }
                >
                  <PlusIcon className="size-3.5" />
                  Install a plugin
                </Button>
              </div>
            </div>

            {scopeEnvironments.length === 0 ? (
              <SettingsGroup>
                <SettingsRow
                  title="No environments"
                  description="Connect an environment to manage its plugins."
                />
              </SettingsGroup>
            ) : groupByEnvironment ? (
              <div className="space-y-5">
                {scopedGroups.map((group) => {
                  const envOverview = pluginOverview([group], members);
                  return (
                    <SettingsSection
                      key={group.environment.environmentId}
                      title={group.environment.label}
                      icon={
                        group.environment.machineKind ? (
                          <EnvironmentMachineIcon
                            aria-hidden
                            kind={group.environment.machineKind}
                            className="size-4 shrink-0 text-muted-foreground"
                          />
                        ) : undefined
                      }
                    >
                      {group.state.kind !== "loaded" ? (
                        <PendingEnvironmentRow
                          group={group}
                          onRetry={() => reload([group.environment.environmentId])}
                        />
                      ) : envOverview.items.length === 0 ? (
                        <SettingsRow
                          title="No plugins installed"
                          description={`No plugins are installed on ${group.environment.label}.`}
                        />
                      ) : (
                        envOverview.items.map((item) => (
                          <PluginOverviewRow
                            key={item.name}
                            item={item}
                            onSelect={() => openPlugin(item.name, group.environment.environmentId)}
                          />
                        ))
                      )}
                    </SettingsSection>
                  );
                })}
              </div>
            ) : scopedGroups[0] !== undefined && scopedGroups[0].state.kind !== "loaded" ? (
              <SettingsGroup>
                <PendingEnvironmentRow
                  group={scopedGroups[0]}
                  onRetry={() => reload([scopedGroups[0]!.environment.environmentId])}
                />
              </SettingsGroup>
            ) : overview.items.length === 0 && overview.loadedEnvironments.length > 0 ? (
              <SettingsGroup>
                <SettingsRow
                  title="No plugins installed"
                  description={`No plugins are installed on ${overview.loadedEnvironments.map((environment) => environment.label).join(", ")}.`}
                />
              </SettingsGroup>
            ) : overview.items.length > 0 ? (
              <SettingsGroup>
                {overview.items.map((item) => (
                  <PluginOverviewRow
                    key={item.name}
                    item={item}
                    onSelect={() => {
                      const envId =
                        item.installedEnvironments[0]?.environment.environmentId ??
                        scopedGroups[0]?.environment.environmentId;
                      if (envId !== undefined) openPlugin(item.name, envId);
                    }}
                  />
                ))}
              </SettingsGroup>
            ) : null}
          </div>

          <p className="px-3 text-xs text-muted-foreground sm:px-4">
            Plugins install per environment from a local folder or GitHub. Their skills and tools
            reach every provider in the projects you turn them on for.
          </p>
        </>
      )}

      {installing !== null ? (
        <PluginInstallDialog
          key={installing.initialSource ?? installing.targets.map((t) => t.environmentId).join()}
          {...installing}
          onInstalled={reload}
          onClose={() => setInstalling(null)}
        />
      ) : null}
    </div>
  );
}

function PluginOverviewRow({
  item,
  onSelect,
}: {
  readonly item: PluginOverviewItem;
  readonly onSelect: () => void;
}) {
  const description =
    item.entry.definition.status === "ok"
      ? item.entry.definition.description
      : item.entry.definition.problem;

  return (
    <button
      type="button"
      className={cn(
        ITEM_ROW_CLASSNAME,
        "flex w-full min-w-0 cursor-pointer items-center gap-3 text-left outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
      )}
      onClick={onSelect}
    >
      <PuzzleIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span className="truncate text-sm font-medium text-foreground">{item.name}</span>
          {item.entry.version ? (
            <span className="shrink-0 text-xs text-muted-foreground">{item.entry.version}</span>
          ) : null}
        </span>
        {description ? (
          <span className="block truncate text-xs text-muted-foreground">{description}</span>
        ) : null}
      </span>
      <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
        <span
          aria-hidden
          className={cn("size-1.5 rounded-full", statusToneFor(item.status.kind))}
        />
        {item.status.label}
      </span>
      <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
    </button>
  );
}

function PendingEnvironmentRow({
  group,
  onRetry,
}: {
  readonly group: EnvironmentPluginGroup;
  readonly onRetry: () => void;
}) {
  const { environment, state } = group;
  const description = (() => {
    switch (state.kind) {
      case "loading":
        return "Loading plugins…";
      case "not-connected":
        return `Not connected (${state.status}). Connect this environment to manage its plugins.`;
      case "unsupported":
        return unsupportedPluginsText(environment);
      case "failed":
        return state.message;
      case "loaded":
        return "";
    }
  })();

  const control =
    state.kind === "failed" ? (
      <Button size="xs" variant="outline" onClick={onRetry}>
        <RefreshCwIcon className="size-3" />
        Retry
      </Button>
    ) : state.kind === "unsupported" ? (
      <Badge size="sm" variant="warning">
        {environment.fideServer === true
          ? "Update needed"
          : environment.fideServer === false
            ? "T3 Code"
            : "Unavailable"}
      </Badge>
    ) : state.kind === "loading" ? (
      <Badge size="sm" variant="outline">
        Loading…
      </Badge>
    ) : (
      <Badge size="sm" variant="outline">
        {state.kind === "not-connected" ? state.status : ""}
      </Badge>
    );

  return (
    <SettingsRow
      title={
        <span className="flex items-center gap-2">
          {environment.machineKind ? (
            <EnvironmentMachineIcon
              aria-hidden
              kind={environment.machineKind}
              className="size-4 shrink-0 text-muted-foreground"
            />
          ) : null}
          <span className="truncate">{environment.label}</span>
        </span>
      }
      description={description}
      control={control}
    />
  );
}
