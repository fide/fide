import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  AuthFilesystemWriteScope,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  type EnvironmentId,
  type FideNativeMcpServer,
  type FidePluginsInspectMcpServerResult,
  type ProjectId,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import {
  CheckIcon,
  CopyIcon,
  EllipsisIcon,
  FolderInputIcon,
  BotIcon,
  Trash2Icon,
  TriangleAlertIcon,
  WrenchIcon,
} from "lucide-react";
import { useContext, useId, useRef, useState } from "react";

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
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { RefreshIcon } from "~/components/ui/refresh-icon";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "~/components/ui/select";
import { Spinner } from "~/components/ui/spinner";
import { toastManager } from "~/components/ui/toast";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";

import { buildFixMcpServerPrompt, buildFixNativeConfigPrompt } from "./askAgentPrompts";
import { FideCodeViewerDialog } from "./FideCodeViewerDialog";
import { McpToolDetails } from "./McpToolDetails";
import type { CallTool } from "./McpToolRunner";
import {
  nativeMcpActions,
  nativeMcpProviderLabel,
  nativeMcpScopeLabel,
  nativeMcpTransferNotes,
  nativeMcpTransportLabel,
  sortNativeMcpIssues,
  sortNativeMcpServers,
} from "./nativeMcp.logic";
import {
  callNativeMcpToolCommand,
  failureMessage,
  inspectNativeMcpCommand,
  moveNativeMcpToFideCommand,
  nativeMcpList,
  pluginCommandOptions,
  removeNativeMcpCommand,
} from "./pluginCommands";
import { isUnsupportedPluginRpc } from "./pluginScope";
import { useAskAgent } from "./useAskAgent";
import { UNSUPPORTED_INSPECT_TEXT } from "./useReadPluginFile";

const UNSUPPORTED_NATIVE_TEXT =
  "This environment's server can't change provider MCP configs. Update Fide there first.";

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

type Pending =
  | { readonly kind: "move" | "copy" | "remove"; readonly server: FideNativeMcpServer }
  | undefined;

/**
 * Settings → Tools (MCP servers tab): MCP servers configured directly in a provider's own config
 * files on this environment, which agents of that provider load outside Fide.
 */
export function FideNativeMcpSection({
  environmentId,
  projectId,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
}) {
  const registry = useContext(RegistryContext);
  const listAtom = nativeMcpList({
    environmentId,
    input: projectId === null ? {} : { projectId },
  });
  const result = useAtomValue(listAtom);
  const actions = nativeMcpActions({
    providersManage: useEnvironmentScope(environmentId, AuthProvidersManageScope),
    settingsWrite: useEnvironmentScope(environmentId, AuthSettingsWriteScope),
    filesystemWrite: useEnvironmentScope(environmentId, AuthFilesystemWriteScope),
  });
  const inspector = useNativeMcpInspector(environmentId, projectId);
  const [pending, setPending] = useState<Pending>(undefined);
  const [providerFilter, setProviderFilter] = useState<string>("all");
  const askAgent = useAskAgent();

  if (AsyncResult.isFailure(result) && isUnsupportedPluginRpc(result.cause)) return null;
  const refresh = () => registry.refresh(listAtom);
  const refreshButton = (
    <Button size="xs" variant="ghost-muted" disabled={result.waiting} onClick={refresh}>
      <RefreshIcon refreshing={result.waiting} />
      Refresh
    </Button>
  );

  if (AsyncResult.isFailure(result)) {
    return (
      <SettingsSection title="From provider configs" headerAction={refreshButton}>
        <SettingsRow
          title="Could not read provider MCP configs"
          description={failureMessage({ cause: result.cause })}
        />
      </SettingsSection>
    );
  }
  if (!AsyncResult.isSuccess(result)) return null;
  const { servers, issues } = result.value;
  if (servers.length === 0 && issues.length === 0) return null;
  const hasMenu = actions.copy || actions.move || actions.remove;
  const closePending = () => setPending(undefined);

  const providers = [...new Set(servers.map((server) => server.provider))];
  const activeFilter = providers.includes(providerFilter as FideNativeMcpServer["provider"])
    ? providerFilter
    : "all";
  const visibleServers = sortNativeMcpServers(
    activeFilter === "all"
      ? servers
      : servers.filter((server) => server.provider === activeFilter),
  );
  const headerAction = (
    <div className="flex items-center gap-2">
      {providers.length >= 2 ? (
        <Select
          value={activeFilter}
          onValueChange={(value) => {
            if (value !== null) setProviderFilter(value);
          }}
        >
          <SelectTrigger aria-label="Filter by provider" className="min-w-36" size="sm">
            <SelectValue>
              {activeFilter === "all"
                ? "All providers"
                : nativeMcpProviderLabel(activeFilter as FideNativeMcpServer["provider"])}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup>
            <SelectItem value="all">All providers</SelectItem>
            {providers.map((provider) => (
              <SelectItem key={provider} value={provider}>
                {nativeMcpProviderLabel(provider)}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      ) : null}
      {refreshButton}
    </div>
  );

  return (
    <SettingsSection title="From provider configs" headerAction={headerAction}>
      {sortNativeMcpIssues(issues).map((issue) => (
        <div
          key={`${issue.provider}:${issue.filePath}`}
          role="alert"
          className="flex items-start gap-2 px-3 py-2.5 text-xs sm:px-4"
        >
          <TriangleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-warning" />
          <div className="min-w-0 flex-1 space-y-0.5">
            <p className="text-foreground">
              Could not read {nativeMcpProviderLabel(issue.provider)} config{" "}
              <code className="break-all font-mono">{issue.filePath}</code>
            </p>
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
      {visibleServers.map((server) => (
        <SettingsRow
          key={server.id}
          title={
            <span className="flex min-w-0 flex-wrap items-center gap-1.5">
              <McpServerIcon icon={undefined} command={server.transportType === "stdio"} />
              <span className="truncate">{server.name}</span>
              <Badge variant="outline" size="sm">
                {nativeMcpTransportLabel(server.transportType)}
              </Badge>
              <Badge variant="outline" size="sm">
                {nativeMcpProviderLabel(server.provider)}
              </Badge>
              <Badge variant="outline" size="sm">
                {nativeMcpScopeLabel(server.scope)}
              </Badge>
              {server.disabled === true ? (
                <Badge variant="outline" size="sm">
                  Disabled
                </Badge>
              ) : null}
              {server.unsupported === "sse" ? (
                <Badge variant="warning" size="sm">
                  SSE unsupported
                </Badge>
              ) : null}
              {server.overlapsPlugin !== undefined ? (
                <Badge variant="warning" size="sm">
                  Overlaps plugin
                </Badge>
              ) : null}
            </span>
          }
          description={
            <span className="block space-y-0.5">
              <span className="block break-all font-mono">{server.summary}</span>
              <span className="block break-all font-mono text-muted-foreground/80">
                {server.filePath}
              </span>
              {server.overlapsPlugin !== undefined ? (
                <span className="block text-warning-foreground">
                  Same endpoint as {server.overlapsPlugin}
                </span>
              ) : null}
            </span>
          }
          control={
            <div className="flex items-center gap-1">
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label="Inspect tools and code"
                      disabled={!actions.inspect || server.unsupported !== undefined}
                      onClick={() => inspector.open(server)}
                    >
                      <WrenchIcon />
                    </Button>
                  }
                />
                <TooltipPopup>
                  {actions.inspect
                    ? "Inspect tools and code"
                    : "Inspecting needs permission to manage providers"}
                </TooltipPopup>
              </Tooltip>
              {hasMenu ? (
                <Menu>
                  <MenuTrigger
                    render={
                      <Button
                        size="icon-xs"
                        variant="ghost-muted"
                        aria-label={`More actions for ${server.name}`}
                      />
                    }
                  >
                    <EllipsisIcon className="size-3.5" />
                  </MenuTrigger>
                  <MenuPopup align="end">
                    {actions.move && server.unsupported === undefined ? (
                      <MenuItem onClick={() => setPending({ kind: "move", server })}>
                        <FolderInputIcon />
                        Move into Fide
                      </MenuItem>
                    ) : null}
                    {actions.copy && server.unsupported === undefined ? (
                      <MenuItem onClick={() => setPending({ kind: "copy", server })}>
                        <CopyIcon />
                        Copy to Fide
                      </MenuItem>
                    ) : null}
                    {actions.remove ? (
                      <MenuItem
                        variant="destructive"
                        onClick={() => setPending({ kind: "remove", server })}
                      >
                        <Trash2Icon />
                        Remove from provider
                      </MenuItem>
                    ) : null}
                  </MenuPopup>
                </Menu>
              ) : null}
            </div>
          }
        />
      ))}
      {inspector.dialog}
      {pending !== undefined && pending.kind !== "remove" ? (
        <NativeMcpTransferDialog
          key={`${pending.kind}:${pending.server.id}`}
          environmentId={environmentId}
          projectId={projectId}
          server={pending.server}
          removeFromProvider={pending.kind === "move"}
          onClose={closePending}
          onDone={() => {
            closePending();
            refresh();
          }}
        />
      ) : null}
      {pending?.kind === "remove" ? (
        <NativeMcpRemoveDialog
          key={pending.server.id}
          environmentId={environmentId}
          projectId={projectId}
          server={pending.server}
          onClose={closePending}
          onDone={() => {
            closePending();
            refresh();
          }}
        />
      ) : null}
    </SettingsSection>
  );
}

type InspectState =
  | { readonly kind: "loading" }
  | { readonly kind: "loaded"; readonly result: FidePluginsInspectMcpServerResult }
  | { readonly kind: "failed"; readonly message: string };

/** Connects to one provider-configured server to list its tools and the local scripts it runs. */
function useNativeMcpInspector(environmentId: EnvironmentId, projectId: ProjectId | null) {
  const runInspect = useAtomCommand(inspectNativeMcpCommand, pluginCommandOptions);
  const [server, setServer] = useState<FideNativeMcpServer | null>(null);
  const [inspect, setInspect] = useState<InspectState>({ kind: "loading" });
  const latest = useRef(0);

  const probe = (target: FideNativeMcpServer) => {
    latest.current += 1;
    const request = latest.current;
    setInspect({ kind: "loading" });
    void runInspect({ environmentId, input: nativeSource(target, projectId) }).then((outcome) => {
      if (request !== latest.current) return;
      if (outcome._tag === "Failure") {
        setInspect({
          kind: "failed",
          message: isUnsupportedPluginRpc(outcome.cause)
            ? UNSUPPORTED_INSPECT_TEXT
            : failureMessage(outcome),
        });
        return;
      }
      setInspect({ kind: "loaded", result: outcome.value });
    });
  };

  const open = (target: FideNativeMcpServer) => {
    setServer(target);
    probe(target);
  };

  const dialog =
    server === null ? null : (
      <NativeMcpInspectDialog
        key={server.id}
        environmentId={environmentId}
        projectId={projectId}
        server={server}
        inspect={inspect}
        onRefresh={() => probe(server)}
        onClose={() => {
          latest.current += 1;
          setServer(null);
        }}
      />
    );

  return { open, dialog };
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

function NativeMcpInspectDialog({
  environmentId,
  projectId,
  server,
  inspect,
  onRefresh,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly server: FideNativeMcpServer;
  readonly inspect: InspectState;
  readonly onRefresh: () => void;
  readonly onClose: () => void;
}) {
  const callTool = useCallNativeTool(environmentId, projectId, server);
  const askAgent = useAskAgent();
  const [tab, setTab] = useState<"tools" | "code">("tools");
  const scriptFiles = inspect.kind === "loaded" ? inspect.result.scriptFiles : [];
  const loading = inspect.kind === "loading";
  const problem =
    inspect.kind === "failed"
      ? inspect.message
      : inspect.kind === "loaded" && inspect.result.problem !== undefined
        ? `Could not list tools: ${inspect.result.problem}`
        : undefined;

  return (
    <FideCodeViewerDialog
      open
      onOpenChange={(isOpen) => {
        if (!isOpen) onClose();
      }}
      title={server.name}
      subtitle={`${nativeMcpProviderLabel(server.provider)} · ${server.filePath}`}
      state={{ kind: "idle" }}
    >
      <div className="flex min-h-0 flex-1 flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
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
          <Button size="xs" variant="outline" disabled={loading} onClick={onRefresh}>
            <RefreshIcon refreshing={loading} />
            Refresh
          </Button>
        </div>

        {problem !== undefined ? (
          <div className="flex flex-wrap items-start gap-2">
            <p
              role="alert"
              className="min-w-0 flex-1 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2.5 text-xs text-destructive"
            >
              {problem}
            </p>
            <Button
              size="xs"
              variant="outline"
              disabled={askAgent.opening || !askAgent.canOpen(environmentId, projectId)}
              onClick={() =>
                void askAgent
                  .openDraft({
                    environmentId,
                    projectId,
                    prompt: buildFixMcpServerPrompt({
                      kind: "native",
                      name: server.name,
                      filePath: server.filePath,
                      problem,
                    }),
                  })
                  .then((opened) => {
                    if (opened) onClose();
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
          <div className="min-h-0 flex-1 overflow-auto">
            {inspect.result.tools.length > 0 ? (
              <McpToolDetails tools={inspect.result.tools} onCallTool={callTool} />
            ) : inspect.result.problem === undefined ? (
              <p className="py-6 text-sm text-muted-foreground">Connected, no tools reported.</p>
            ) : null}
          </div>
        ) : scriptFiles.length === 0 ? (
          <p className="py-6 text-sm text-muted-foreground">
            No local script files found in this server's command. Remote servers and installed
            packages have no source to show here.
          </p>
        ) : (
          <div className="min-h-0 flex-1 space-y-2 overflow-auto">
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
      </div>
    </FideCodeViewerDialog>
  );
}

function ScriptPathRow({ path, label }: { readonly path: string; readonly label: string }) {
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  return (
    <div className="flex min-w-0 items-center gap-2 px-3 py-2">
      <span className="min-w-0 flex-1">
        <code className="block break-all font-mono text-xs text-foreground">{path}</code>
        {label !== path ? (
          <span className="block truncate text-2xs text-muted-foreground">{label}</span>
        ) : null}
      </span>
      <Button size="xs" variant="ghost-muted" onClick={() => copyToClipboard(path, undefined)}>
        {isCopied ? <CheckIcon className="size-3" /> : <CopyIcon className="size-3" />}
        {isCopied ? "Copied" : "Copy path"}
      </Button>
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

function NativeMcpTransferDialog({
  environmentId,
  projectId,
  server,
  removeFromProvider,
  onClose,
  onDone,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly server: FideNativeMcpServer;
  readonly removeFromProvider: boolean;
  readonly onClose: () => void;
  readonly onDone: () => void;
}) {
  const id = useId();
  const run = useAtomCommand(moveNativeMcpToFideCommand, pluginCommandOptions);
  const [name, setName] = useState(server.name);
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
    <Dialog
      open
      onOpenChange={(isOpen) => {
        if (!isOpen && !saving) onClose();
      }}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{action}</DialogTitle>
          <DialogDescription>
            Saves {server.name} from {nativeMcpProviderLabel(server.provider)} as a Fide MCP server
            for {projectId === null ? "this environment" : "this project"}, so every provider can
            use it.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            className="grid gap-4"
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
          </form>
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button variant="outline" disabled={saving} onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={trimmed === "" || saving} onClick={submit}>
            {saving ? <Spinner className="size-3.5" /> : null}
            {action}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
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
