import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  suggestMcpServerName,
  AuthFilesystemWriteScope,
  isManagedSettingPath,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  type EnvironmentId,
  type FideNativeMcpProvider,
  type FideNativeMcpServer,
  type ProjectId,
  ProviderDriverKind,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import {
  BotIcon,
  ChevronRightIcon,
  FolderInputIcon,
  Trash2Icon,
  TriangleAlertIcon,
} from "lucide-react";
import { useContext, useId, useState, type ReactNode } from "react";

import { ProviderInstanceIcon } from "~/components/chat/ProviderInstanceIcon";
import { McpServerIcon } from "~/components/McpServerIcon";
import { SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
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
import { Checkbox } from "~/components/ui/checkbox";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { RefreshIcon } from "~/components/ui/refresh-icon";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Spinner } from "~/components/ui/spinner";
import { AgentMcpServerRows } from "~/components/settings/ToolsSettingsPanel";
import { useMcpServerDialog } from "~/components/settings/McpServerDialog";
import { useManagedPolicy } from "~/state/managedPolicy";
import { FideSessionSwitch } from "../tools/FideMcpRecovery";
import { toastManager } from "~/components/ui/toast";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";

import { FideCopyablePath } from "../FideCopyablePath";
import { buildFixMcpServerPrompt, buildFixNativeConfigPrompt } from "./askAgentPrompts";
import {
  FideToolsDetailFooter,
  FideToolsDetailPage,
  type ToolsDetailEnvironment,
} from "./FideToolsDetailPage";
import { inspectProblem, inspectStateOf } from "./FideToolsInspector";
import { McpToolDetails } from "./McpToolDetails";
import type { CallTool } from "./McpToolRunner";
import {
  nativeMcpActions,
  nativeMcpProviderLabel,
  nativeMcpScopeLabel,
  nativeMcpTransferNotes,
  sortNativeMcpIssues,
  sortNativeMcpServers,
} from "./nativeMcp.logic";
import {
  callNativeMcpToolCommand,
  failureMessage,
  moveNativeMcpToFideCommand,
  nativeMcpInspection,
  nativeMcpList,
  pluginCommandOptions,
  removeNativeMcpCommand,
  setNativeMcpEnabledCommand,
} from "./pluginCommands";
import { isUnsupportedPluginRpc } from "./pluginScope";
import { useAskAgent } from "./useAskAgent";

const UNSUPPORTED_NATIVE_TEXT =
  "This environment's server can't change provider MCP configs. Update Fide there first.";

const supportsSessionSwitch = (driver: string, name: string) =>
  driver === "claude" || (driver === "codex" && !name.includes("."));

const nativeSource = (server: FideNativeMcpServer, projectId: ProjectId | null) => ({
  filePath: server.filePath,
  keyPath: [...server.keyPath],
  format: server.format,
  ...(projectId === null ? {} : { projectId }),
});

const nativeMutation = (server: FideNativeMcpServer, projectId: ProjectId | null) => ({
  ...nativeSource(server, projectId),
  provider: server.provider,
  fingerprint: server.fingerprint,
});

const NATIVE_PROVIDER_TO_DRIVER: Readonly<Record<FideNativeMcpProvider, ProviderDriverKind>> = {
  claude: ProviderDriverKind.make("claudeAgent"),
  codex: ProviderDriverKind.make("codex"),
  opencode: ProviderDriverKind.make("opencode"),
  cursor: ProviderDriverKind.make("cursor"),
  kiro: ProviderDriverKind.make("kiro"),
  pi: ProviderDriverKind.make("pi"),
  antigravity: ProviderDriverKind.make("antigravity"),
  fx: ProviderDriverKind.make("fx"),
};

function NativeAgentLabel({
  provider,
  suffix,
}: {
  readonly provider: FideNativeMcpProvider;
  readonly suffix?: string | undefined;
}) {
  const label = nativeMcpProviderLabel(provider);
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <ProviderInstanceIcon
        driverKind={NATIVE_PROVIDER_TO_DRIVER[provider]}
        displayName={label}
        badgeContent="none"
        iconClassName="size-3.5 shrink-0"
      />
      <span className="truncate">{suffix ? `${label} · ${suffix}` : label}</span>
    </span>
  );
}

const nativeListAtom = (environmentId: EnvironmentId, projectId: ProjectId | null) =>
  nativeMcpList({ environmentId, input: projectId === null ? {} : { projectId } });

function useNativeMcpActions(environmentId: EnvironmentId) {
  return nativeMcpActions({
    providersManage: useEnvironmentScope(environmentId, AuthProvidersManageScope),
    settingsWrite: useEnvironmentScope(environmentId, AuthSettingsWriteScope),
    filesystemWrite: useEnvironmentScope(environmentId, AuthFilesystemWriteScope),
  });
}

/** What a provider-configured server's page shows. */
export type NativeMcpPageMode = "inspect" | "transfer";

/**
 * Settings → Tools (MCP servers tab): MCP servers configured directly in a provider's own config
 * files on this environment, which agents of that provider load outside Fide. Inspecting and
 * moving one into Fide open its page through `onOpen`.
 */
export function FideNativeMcpSection({
  onOpenPlugin,
  environmentId,
  projectId,
  onOpen,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly onOpenPlugin?: ((name: string, environmentId: EnvironmentId) => void) | undefined;
  readonly onOpen: (server: FideNativeMcpServer, mode: NativeMcpPageMode) => void;
}) {
  const registry = useContext(RegistryContext);
  const listAtom = nativeListAtom(environmentId, projectId);
  const result = useAtomValue(listAtom);
  const [providerFilter, setProviderFilter] = useState<string>("all");
  const askAgent = useAskAgent();

  if (AsyncResult.isFailure(result) && isUnsupportedPluginRpc(result.cause))
    return <FideStockAgentServers environmentId={environmentId} projectId={projectId} />;
  const refresh = () => {
    registry.refresh(listAtom);
  };
  const refreshButton = (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label="Refresh agent MCP servers"
            disabled={result.waiting}
            onClick={refresh}
          />
        }
      >
        <RefreshIcon refreshing={result.waiting} />
      </TooltipTrigger>
      <TooltipPopup side="top">Refresh</TooltipPopup>
    </Tooltip>
  );

  if (AsyncResult.isFailure(result)) {
    return (
      <SettingsSection title="MCP servers found in your agents" headerAction={refreshButton}>
        <SettingsRow
          title="Could not read agent MCP configs"
          description={failureMessage({ cause: result.cause })}
        />
      </SettingsSection>
    );
  }
  if (!AsyncResult.isSuccess(result)) return null;
  const { servers, issues } = result.value;
  if (servers.length === 0 && issues.length === 0) return null;

  const providers = [...new Set(servers.map((server) => server.provider))];
  const activeFilter = providers.includes(providerFilter as FideNativeMcpServer["provider"])
    ? providerFilter
    : "all";
  const visibleServers = sortNativeMcpServers(
    activeFilter === "all" ? servers : servers.filter((server) => server.provider === activeFilter),
  );
  const sessionRows = new Map<string, string>();
  for (const server of visibleServers) {
    if (!sessionRows.has(server.name) && supportsSessionSwitch(server.provider, server.name)) {
      sessionRows.set(server.name, server.id);
    }
  }
  const headerAction = (
    <div className="flex items-center gap-2">
      {providers.length >= 2 ? (
        <Select
          value={activeFilter}
          onValueChange={(value) => {
            if (value !== null) setProviderFilter(value);
          }}
        >
          <SelectTrigger aria-label="Show servers from" className="min-w-40" size="sm">
            <SelectValue>
              {activeFilter === "all" ? (
                "All agents"
              ) : (
                <NativeAgentLabel provider={activeFilter as FideNativeMcpProvider} />
              )}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup>
            <SelectItem value="all">All agents</SelectItem>
            {providers.map((provider) => (
              <SelectItem key={provider} value={provider}>
                <NativeAgentLabel provider={provider} />
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      ) : null}
      {refreshButton}
    </div>
  );

  return (
    <SettingsSection
      title="MCP servers found in your agents"
      description="Switches affect a name across Claude and Codex sessions in this environment. Open a server to change its provider file."
      headerAction={headerAction}
    >
      {sortNativeMcpIssues(issues).map((issue) => (
        <div
          key={`${issue.provider}:${issue.filePath}`}
          role="alert"
          className="flex items-start gap-2 px-3 py-2.5 text-xs sm:px-4"
        >
          <TriangleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-warning" />
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-foreground">
              <span>Could not read {nativeMcpProviderLabel(issue.provider)} config</span>
              <FideCopyablePath path={issue.filePath} className="text-foreground" />
            </div>
            <p className="text-muted-foreground">{issue.message}</p>
          </div>
          <Button
            size="xs"
            variant="outline"
            className="shrink-0"
            disabled={askAgent.opening || !askAgent.canOpen(environmentId, projectId)}
            onClick={() =>
              void askAgent.openDraft({
                environmentId,
                projectId,
                prompt: buildFixNativeConfigPrompt({
                  providerLabel: nativeMcpProviderLabel(issue.provider),
                  filePath: issue.filePath,
                  message: issue.message,
                }),
              })
            }
          >
            <BotIcon className="size-3" />
            Fix with agent
          </Button>
        </div>
      ))}
      {visibleServers.length > 0 ? (
        <div className="hidden items-center justify-between gap-3 px-3 py-2 text-xs text-muted-foreground sm:flex sm:px-4">
          <div className="grid min-w-0 flex-1 grid-cols-[minmax(0,11rem)_minmax(0,1fr)_minmax(0,11rem)] items-center gap-4">
            <span>Server</span>
            <span>Address or command</span>
            <span>From</span>
          </div>
          <span aria-hidden className="w-16 shrink-0" />
        </div>
      ) : null}
      {visibleServers.map((server) => {
        const supported = sessionRows.get(server.name) === server.id;
        const fromSuffix =
          server.scope === "project" ? nativeMcpScopeLabel(server.scope) : undefined;
        const rowCells = (
          <div className="grid min-w-0 flex-1 grid-cols-1 items-center gap-1 sm:grid-cols-[minmax(0,11rem)_minmax(0,1fr)_minmax(0,11rem)] sm:gap-4">
            <span className="flex min-w-0 items-center gap-2 text-sm font-medium">
              <McpServerIcon icon={server.icon} command={server.transportType === "stdio"} />
              <span className="truncate">{server.name}</span>
              {server.disabled === true ? (
                <Badge variant="outline" size="sm">
                  Off in file
                </Badge>
              ) : null}
              {server.unsupported === "sse" ? (
                <Badge variant="warning" size="sm">
                  SSE
                </Badge>
              ) : null}
              {server.addedAs && (
                <Badge variant="outline" size="sm">
                  Added as {server.addedAs}
                </Badge>
              )}
              {server.pluginMatches?.length ? (
                <Badge variant="warning" size="sm">
                  Overlap
                </Badge>
              ) : null}
            </span>
            <span className="truncate font-mono text-xs text-muted-foreground">
              {server.summary}
            </span>
            <span className="min-w-0 text-xs text-muted-foreground">
              <NativeAgentLabel provider={server.provider} suffix={fromSuffix} />
            </span>
          </div>
        );
        return (
          <div
            key={server.id}
            className="relative flex min-w-0 items-center justify-between gap-3 px-3 py-2.5 transition-colors hover:bg-accent/50 sm:px-4"
          >
            <button
              type="button"
              className="flex min-w-0 flex-1 cursor-pointer items-center rounded-sm text-left outline-none after:absolute after:inset-0 after:content-[''] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              onClick={() => onOpen(server, "inspect")}
            >
              {rowCells}
            </button>
            {server.pluginMatches?.map((match) => (
              <Button
                key={JSON.stringify([match.plugin, match.server])}
                className="relative z-10"
                size="xs"
                variant="ghost"
                disabled={!onOpenPlugin}
                onClick={() => onOpenPlugin?.(match.plugin, environmentId)}
              >
                Possible match · {match.plugin}/{match.server}{" "}
                {match.enabledHere === false
                  ? "(off here)"
                  : match.enabledHere
                    ? "(enabled here)"
                    : "(installed)"}
              </Button>
            ))}
            <div className="flex shrink-0 items-center justify-end gap-2 sm:w-16">
              <div className="relative z-10 flex items-center">
                {!supported && supportsSessionSwitch(server.provider, server.name) && (
                  <Tooltip>
                    <TooltipTrigger render={<span className="text-xs text-muted-foreground" />}>
                      Shared
                    </TooltipTrigger>
                    <TooltipPopup>Uses the switch on the first row with this name</TooltipPopup>
                  </Tooltip>
                )}
                {supported && (
                  <FideSessionSwitch environmentId={environmentId} name={server.name} />
                )}
              </div>
              <ChevronRightIcon
                aria-hidden
                className="pointer-events-none size-4 shrink-0 text-muted-foreground"
              />
            </div>
          </div>
        );
      })}
    </SettingsSection>
  );
}

/**
 * Settings → Tools (MCP servers tab): the page for one provider-configured server, found by name
 * in this environment's provider configs. Several providers can configure the same name, so the
 * page lets the user pick which config it shows.
 */
export function FideNativeMcpPage({
  environmentId,
  environment,
  projectId,
  serverName,
  mode,
  onDone,
}: {
  readonly environmentId: EnvironmentId;
  readonly environment?: ToolsDetailEnvironment | undefined;
  readonly projectId: ProjectId | null;
  readonly serverName: string;
  readonly mode: NativeMcpPageMode;
  /** Leaves the page, after a transfer or when the user cancels one. */
  readonly onDone: () => void;
}) {
  const registry = useContext(RegistryContext);
  const listAtom = nativeListAtom(environmentId, projectId);
  const result = useAtomValue(listAtom);
  const actions = useNativeMcpActions(environmentId);
  const runSetEnabled = useAtomCommand(setNativeMcpEnabledCommand, pluginCommandOptions);
  const [toggling, setToggling] = useState<ReadonlySet<string>>(new Set());
  const toggleEnabled = async (server: FideNativeMcpServer, nextEnabled: boolean) => {
    setToggling((current) => new Set(current).add(server.id));
    const outcome = await runSetEnabled({
      environmentId,
      input: { ...nativeMutation(server, projectId), enabled: nextEnabled },
    });
    setToggling((current) => {
      const next = new Set(current);
      next.delete(server.id);
      return next;
    });
    if (outcome._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: `Could not update ${server.name}`,
        description: isUnsupportedPluginRpc(outcome.cause)
          ? UNSUPPORTED_NATIVE_TEXT
          : failureMessage(outcome),
      });
      return;
    }
    registry.refresh(listAtom);
  };

  const [chosenId, setChosenId] = useState<string | null>(null);
  const [activeMode, setActiveMode] = useState<NativeMcpPageMode>(mode);
  const [removing, setRemoving] = useState(false);

  if (AsyncResult.isFailure(result)) {
    return (
      <FideToolsDetailPage title={serverName} environment={environment}>
        <p
          role="alert"
          className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2.5 text-sm text-destructive"
        >
          {isUnsupportedPluginRpc(result.cause)
            ? UNSUPPORTED_NATIVE_TEXT
            : `Could not read provider MCP configs: ${failureMessage({ cause: result.cause })}`}
        </p>
      </FideToolsDetailPage>
    );
  }
  if (!AsyncResult.isSuccess(result)) {
    return (
      <FideToolsDetailPage title={serverName} environment={environment}>
        <p className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
          <Spinner className="size-4" />
          Reading provider MCP configs…
        </p>
      </FideToolsDetailPage>
    );
  }
  const matches = sortNativeMcpServers(
    result.value.servers.filter((server) => server.name === serverName),
  );
  const server = matches.find((candidate) => candidate.id === chosenId) ?? matches[0];
  if (server === undefined) {
    return (
      <FideToolsDetailPage title={serverName} environment={environment}>
        <p className="py-6 text-sm text-muted-foreground">
          No provider config on this environment has a server named {serverName} any more.
        </p>
      </FideToolsDetailPage>
    );
  }
  const picker =
    matches.length > 1 ? (
      <Select
        value={server.id}
        onValueChange={(value) => {
          if (value !== null) setChosenId(value);
        }}
      >
        <SelectTrigger
          aria-label="Provider config"
          size="sm"
          className="w-auto max-w-full self-start"
        >
          <SelectValue>{nativeConfigLabel(server)}</SelectValue>
        </SelectTrigger>
        <SelectPopup>
          {matches.map((candidate) => (
            <SelectItem key={candidate.id} value={candidate.id}>
              {nativeConfigLabel(candidate)}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    ) : null;

  const canAdd = actions.copy && server.unsupported === undefined;
  const manageActions = (
    <>
      {actions.remove && (
        <div>
          {server.scope === "project" && <ProjectFileWarning filePath={server.filePath} />}
          <Button
            size="xs"
            variant="outline"
            disabled={toggling.has(server.id)}
            onClick={() => void toggleEnabled(server, server.disabled === true)}
          >
            {server.disabled ? "Enable" : "Disable"} in provider file
          </Button>
        </div>
      )}
      {canAdd ? (
        <Button size="xs" variant="outline" onClick={() => setActiveMode("transfer")}>
          <FolderInputIcon className="size-3.5" />
          Add to Fide
        </Button>
      ) : null}
      {actions.remove ? (
        <Button size="xs" variant="destructive-outline" onClick={() => setRemoving(true)}>
          <Trash2Icon className="size-3.5" />
          Remove from agent
        </Button>
      ) : null}
    </>
  );

  const removeDialog = removing ? (
    <NativeMcpRemoveDialog
      key={server.id}
      environmentId={environmentId}
      projectId={projectId}
      server={server}
      onClose={() => setRemoving(false)}
      onDone={() => {
        setRemoving(false);
        registry.refresh(listAtom);
        onDone();
      }}
    />
  ) : null;

  if (activeMode === "transfer") {
    if (!canAdd) {
      return (
        <>
          <FideToolsDetailPage
            title={server.name}
            environment={environment}
            subtitle={<NativeConfigSubtitle server={server} />}
            actions={manageActions}
          >
            {picker}
            <p className="py-6 text-sm text-muted-foreground">
              {server.unsupported !== undefined
                ? "Fide can't run this kind of server, so it can't be moved into Fide."
                : "Moving a server into Fide needs permission to change settings and manage providers on this environment."}
            </p>
          </FideToolsDetailPage>
          {removeDialog}
        </>
      );
    }
    return (
      <>
        <NativeMcpTransferPage
          key={server.id}
          environmentId={environmentId}
          environment={environment}
          projectId={projectId}
          server={server}
          canRemoveFromProvider={actions.move}
          picker={picker}
          onCancel={() => (mode === "transfer" ? onDone() : setActiveMode("inspect"))}
          onDone={() => {
            registry.refresh(listAtom);
            onDone();
          }}
        />
        {removeDialog}
      </>
    );
  }
  if (!actions.inspect || server.unsupported !== undefined) {
    return (
      <>
        <FideToolsDetailPage
          title={server.name}
          environment={environment}
          subtitle={<NativeConfigSubtitle server={server} />}
          actions={manageActions}
        >
          {picker}
          <p className="py-6 text-sm text-muted-foreground">
            {server.unsupported !== undefined
              ? "Fide can't inspect this kind of server directly, but you can still remove it from your agent config."
              : "Inspecting needs permission to manage providers on this environment."}
          </p>
        </FideToolsDetailPage>
        {removeDialog}
      </>
    );
  }
  return (
    <>
      <NativeMcpInspectPage
        key={server.id}
        environmentId={environmentId}
        environment={environment}
        projectId={projectId}
        server={server}
        picker={picker}
        extraActions={manageActions}
      />
      {removeDialog}
    </>
  );
}

const nativeConfigLabel = (server: FideNativeMcpServer) =>
  `${nativeMcpProviderLabel(server.provider)} · ${server.filePath}`;

function NativeConfigSubtitle({ server }: { readonly server: FideNativeMcpServer }) {
  return (
    <span className="inline-flex max-w-full flex-wrap items-center gap-x-1.5 gap-y-0.5 font-sans">
      <span>{nativeMcpProviderLabel(server.provider)}</span>
      <span aria-hidden>·</span>
      <FideCopyablePath path={server.filePath} />
    </span>
  );
}

function useCallNativeTool(
  environmentId: EnvironmentId,
  projectId: ProjectId | null,
  server: FideNativeMcpServer,
): CallTool {
  const run = useAtomCommand(callNativeMcpToolCommand, pluginCommandOptions);
  return (toolName, args) =>
    run({
      environmentId,
      input: { ...nativeSource(server, projectId), toolName, arguments: { ...args } },
    }).then((outcome) =>
      outcome._tag === "Failure"
        ? {
            ok: false,
            error: isUnsupportedPluginRpc(outcome.cause)
              ? "This environment's server can't run provider MCP tools. Update Fide there to try them."
              : failureMessage(outcome),
          }
        : { ok: true, result: outcome.value },
    );
}

/** Connects to one provider-configured server to list its tools and the local scripts it runs. */
function NativeMcpInspectPage({
  environmentId,
  environment,
  projectId,
  server,
  picker,
  extraActions,
}: {
  readonly environmentId: EnvironmentId;
  readonly environment?: ToolsDetailEnvironment | undefined;
  readonly projectId: ProjectId | null;
  readonly server: FideNativeMcpServer;
  readonly picker: ReactNode;
  readonly extraActions?: ReactNode;
}) {
  const registry = useContext(RegistryContext);
  const inspectionAtom = nativeMcpInspection({
    environmentId,
    input: nativeSource(server, projectId),
  });
  const inspection = useAtomValue(inspectionAtom);
  const inspect = inspectStateOf(inspection);
  const callTool = useCallNativeTool(environmentId, projectId, server);
  const askAgent = useAskAgent();
  const [tab, setTab] = useState<"tools" | "code">("tools");
  const scriptFiles = inspect.kind === "loaded" ? inspect.result.scriptFiles : [];
  const loading = inspect.kind === "loading";
  const problem = inspectProblem(inspect);

  return (
    <FideToolsDetailPage
      icon={<McpServerIcon icon={undefined} command={server.transportType === "stdio"} />}
      title={server.name}
      environment={environment}
      subtitle={<NativeConfigSubtitle server={server} />}
      actions={
        <div className="flex flex-wrap items-center gap-1.5">
          {extraActions}
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="outline"
                  aria-label="Refresh server"
                  disabled={inspection.waiting}
                  onClick={() => registry.refresh(inspectionAtom)}
                />
              }
            >
              <RefreshIcon refreshing={inspection.waiting} />
            </TooltipTrigger>
            <TooltipPopup side="bottom">Refresh</TooltipPopup>
          </Tooltip>
        </div>
      }
    >
      {picker}
      <div>
        <ToggleGroup
          aria-label="Inspect"
          variant="segmented"
          value={[tab]}
          onValueChange={(next) => {
            const value = next[0];
            if (value === "tools" || value === "code") setTab(value);
          }}
        >
          <Toggle value="tools">
            {inspect.kind === "loaded" ? `Tools · ${inspect.result.tools.length}` : "Tools"}
          </Toggle>
          <Toggle value="code">
            {inspect.kind === "loaded" ? `Scripts · ${scriptFiles.length}` : "Scripts"}
          </Toggle>
        </ToggleGroup>
      </div>

      {problem !== undefined ? (
        <div className="flex flex-wrap items-start gap-2">
          <p
            role="alert"
            className="min-w-0 flex-1 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2.5 text-xs text-destructive"
          >
            {problem}
          </p>
          {/* Opening the draft navigates to its thread, which leaves this page. */}
          <Button
            size="xs"
            variant="outline"
            disabled={askAgent.opening || !askAgent.canOpen(environmentId, projectId)}
            onClick={() =>
              void askAgent.openDraft({
                environmentId,
                projectId,
                prompt: buildFixMcpServerPrompt({
                  kind: "native",
                  name: server.name,
                  filePath: server.filePath,
                  problem,
                }),
              })
            }
          >
            <BotIcon className="size-3" />
            Fix with agent
          </Button>
        </div>
      ) : null}

      {loading ? (
        <p className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
          <Spinner className="size-4" />
          Connecting to server to list tools…
        </p>
      ) : inspect.kind !== "loaded" ? null : tab === "tools" ? (
        inspect.result.tools.length > 0 ? (
          <McpToolDetails tools={inspect.result.tools} onCallTool={callTool} />
        ) : inspect.result.problem === undefined ? (
          <p className="py-6 text-sm text-muted-foreground">Connected, no tools reported.</p>
        ) : null
      ) : scriptFiles.length === 0 ? (
        <p className="py-6 text-sm text-muted-foreground">
          No local script files found in this server's command. Remote servers and installed
          packages have no source to show here.
        </p>
      ) : (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">
            Local files this server's command runs, on this environment.
          </p>
          <ul className="divide-y divide-border/50 overflow-hidden rounded-lg border border-border/60">
            {scriptFiles.map((file) => (
              <li key={file.path}>
                <ScriptPathRow path={file.path} label={file.label} />
              </li>
            ))}
          </ul>
        </div>
      )}
    </FideToolsDetailPage>
  );
}

function ScriptPathRow({ path, label }: { readonly path: string; readonly label: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 px-3 py-2">
      <FideCopyablePath path={path} className="text-foreground" />
      {label !== path ? (
        <span className="block truncate text-2xs text-muted-foreground">{label}</span>
      ) : null}
    </div>
  );
}

function ProjectFileWarning({ filePath }: { readonly filePath: string }) {
  return (
    <p
      role="alert"
      className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/5 px-3 py-2.5 text-xs text-warning-foreground"
    >
      <TriangleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
      <span>
        This edits a project file (<code className="break-all font-mono">{filePath}</code>) that may
        be committed to Git.
      </span>
    </p>
  );
}

function NativeMcpTransferPage({
  environmentId,
  environment,
  projectId,
  server,
  canRemoveFromProvider,
  picker,
  onCancel,
  onDone,
}: {
  readonly environmentId: EnvironmentId;
  readonly environment?: ToolsDetailEnvironment | undefined;
  readonly projectId: ProjectId | null;
  readonly server: FideNativeMcpServer;
  readonly canRemoveFromProvider: boolean;
  readonly picker: ReactNode;
  readonly onCancel: () => void;
  readonly onDone: () => void;
}) {
  const id = useId();
  const run = useAtomCommand(moveNativeMcpToFideCommand, pluginCommandOptions);
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const [name, setName] = useState(() =>
    suggestMcpServerName(
      server.name,
      new Set(
        Object.keys(
          (projectId === null
            ? settings?.mcpServers
            : settings?.projectSettingsOverrides[projectId]?.mcpServers) ?? {},
        ),
      ),
    ),
  );
  const [removeFromProvider, setRemoveFromProvider] = useState(false);
  const provider = nativeMcpProviderLabel(server.provider);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const trimmed = name.trim();
  const action = removeFromProvider ? "Move into Fide" : "Copy to Fide";

  const submit = () => {
    if (trimmed === "" || saving) return;
    setSaving(true);
    setError(null);
    void run({
      environmentId,
      input: {
        ...nativeMutation(server, projectId),
        targetScope: projectId === null ? "environment" : "project",
        ...(trimmed === server.name ? {} : { serverName: trimmed }),
        removeFromProvider,
      },
    }).then((outcome) => {
      setSaving(false);
      if (outcome._tag === "Failure") {
        setError(
          isUnsupportedPluginRpc(outcome.cause) ? UNSUPPORTED_NATIVE_TEXT : failureMessage(outcome),
        );
        return;
      }
      toastManager.add({
        type: "success",
        title: removeFromProvider
          ? `Moved ${outcome.value.savedName} into Fide`
          : `Copied ${outcome.value.savedName} to Fide`,
        ...(outcome.value.removedFrom === undefined
          ? {}
          : { description: `Removed from ${outcome.value.removedFrom}` }),
      });
      onDone();
    });
  };

  return (
    <FideToolsDetailPage
      icon={<McpServerIcon icon={undefined} command={server.transportType === "stdio"} />}
      title={
        canRemoveFromProvider
          ? `Move or copy ${server.name} into Fide`
          : `Copy ${server.name} to Fide`
      }
      environment={environment}
      subtitle={<NativeConfigSubtitle server={server} />}
    >
      {picker}
      <p className="text-sm text-muted-foreground">
        Saves {server.name} from {provider} as a Fide MCP server for{" "}
        {projectId === null ? "this environment" : "this project"}, so every provider can use it.
      </p>
      <form
        className="grid max-w-3xl gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-name`}>Server name</Label>
          <Input
            id={`${id}-name`}
            font="mono"
            value={name}
            onChange={(event) => setName(event.target.value)}
            aria-invalid={trimmed === "" || undefined}
            autoFocus
          />
        </div>
        <div className="grid gap-1 text-xs">
          <p className="text-muted-foreground">Saved to</p>
          <p className="text-foreground">
            {projectId === null ? "This environment" : "This project"}
          </p>
        </div>
        {canRemoveFromProvider ? (
          <label className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={removeFromProvider}
              disabled={saving}
              onCheckedChange={(checked) => setRemoveFromProvider(checked)}
            />
            Remove it from {provider}&apos;s config after saving
          </label>
        ) : null}
        {nativeMcpTransferNotes(server, removeFromProvider).map((note) => (
          <p key={note} className="text-xs text-muted-foreground">
            {note}
          </p>
        ))}
        {removeFromProvider && server.scope === "project" ? (
          <ProjectFileWarning filePath={server.filePath} />
        ) : null}
        {error !== null ? (
          <p role="alert" className="text-xs text-destructive-foreground">
            {error}
          </p>
        ) : null}
        <FideToolsDetailFooter>
          <Button type="button" variant="outline" disabled={saving} onClick={onCancel}>
            Cancel
          </Button>
          <Button type="submit" disabled={trimmed === "" || saving}>
            {saving ? <Spinner className="size-3.5" /> : null}
            {action}
          </Button>
        </FideToolsDetailFooter>
      </form>
    </FideToolsDetailPage>
  );
}

function NativeMcpRemoveDialog({
  environmentId,
  projectId,
  server,
  onClose,
  onDone,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly server: FideNativeMcpServer;
  readonly onClose: () => void;
  readonly onDone: () => void;
}) {
  const run = useAtomCommand(removeNativeMcpCommand, pluginCommandOptions);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const provider = nativeMcpProviderLabel(server.provider);

  const remove = () => {
    setRemoving(true);
    setError(null);
    void run({ environmentId, input: nativeMutation(server, projectId) }).then((outcome) => {
      setRemoving(false);
      if (outcome._tag === "Failure") {
        setError(
          isUnsupportedPluginRpc(outcome.cause) ? UNSUPPORTED_NATIVE_TEXT : failureMessage(outcome),
        );
        return;
      }
      toastManager.add({
        type: "success",
        title: `Removed ${server.name} from ${provider}`,
        description: outcome.value.removedFrom,
      });
      onDone();
    });
  };

  return (
    <AlertDialog
      open
      onOpenChange={(isOpen) => {
        if (!isOpen && !removing) onClose();
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>
            Remove <code className="font-mono">{server.name}</code> from {provider}?
          </AlertDialogTitle>
          <AlertDialogDescription>
            Deletes this entry from <code className="break-all font-mono">{server.filePath}</code>.
            The rest of the file is kept, and a .bak backup of it is saved beside it.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {server.scope === "project" ? (
          <div className="px-6">
            <ProjectFileWarning filePath={server.filePath} />
          </div>
        ) : null}
        {error !== null ? (
          <p role="alert" className="px-6 text-sm text-destructive">
            {error}
          </p>
        ) : null}
        <AlertDialogFooter>
          <AlertDialogClose disabled={removing} render={<Button variant="outline" />}>
            Cancel
          </AlertDialogClose>
          <Button variant="destructive" disabled={removing} onClick={remove}>
            {removing ? <Spinner className="size-3.5" /> : null}
            Remove from {provider}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}

function FideStockAgentServers({
  environmentId,
  projectId,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId | null;
}) {
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const manage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const write = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const policy = useManagedPolicy(environmentId);
  const configs = settings?.mcpServers ?? {};
  const dialog = useMcpServerDialog({ environmentId, names: new Set(Object.keys(configs)) });
  if (!manage || !settings) return null;
  const locked = policy?.lockedSettings.includes("mcpServers") === true;
  return (
    <>
      <AgentMcpServerRows
        environmentId={environmentId}
        configs={configs}
        projectOverrides={settings.projectSettingsOverrides}
        serversOff={settings.disabledAgentMcpServers}
        renderSessionControl={(server) =>
          server.sources.some(({ driver }) => supportsSessionSwitch(driver, server.name)) ? (
            <span className="mr-2">
              <FideSessionSwitch environmentId={environmentId} name={server.name} />
            </span>
          ) : null
        }
        canSwitch={write && !isManagedSettingPath(policy, "disabledAgentMcpServers")}
        canAdd={write && projectId === null && !locked}
        addLockedReason={locked ? `Managed by ${policy?.organization}` : undefined}
        editDisabledReason={
          !write
            ? "Requires settings access."
            : projectId !== null
              ? "Select All projects to import."
              : undefined
        }
        onImport={dialog.importServer}
      />
      {dialog.dialog}
    </>
  );
}
