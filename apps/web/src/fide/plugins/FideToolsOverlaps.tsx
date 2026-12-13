import { confirmViewEnablement } from "./PluginViewPermissions";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  AuthSettingsWriteScope,
  type EnvironmentId,
  type FidePluginMcpServerStatus,
  type ProjectId,
} from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { AsyncResult } from "effect/reactivity";
import { useMessages } from "gt-react";
import { ChevronRightIcon, PlugIcon } from "lucide-react";
import { useContext, useState } from "react";

import { McpServerIcon } from "~/components/McpServerIcon";
import { SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import { Switch } from "~/components/ui/switch";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { useProjects } from "~/state/entities";
import { formatEnvironmentQueryError } from "~/state/query";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";

import { FideCodePane, FideCodeViewerDialog } from "./FideCodeViewerDialog";
import { FideNativeMcpSection, type NativeMcpPageMode } from "./FideNativeMcpSection";
import type { ToolsDetailEnvironment } from "./FideToolsDetailPage";
import { McpToolDetails } from "./McpToolDetails";
import type { CallTool } from "./McpToolRunner";
import {
  failureMessage,
  pluginCommandOptions,
  pluginFilesList,
  pluginList,
  pluginOverlaps,
  setProjectEnabledCommand,
  setToolEnabledCommand,
} from "./pluginCommands";
import { ServerStatusBadge } from "./PluginInspectSections";
import { isUnsupportedPluginRpc } from "./pluginScope";
import {
  overlapsByServer,
  pluginProvidedMcpServers,
  pluginProvidedSkills,
  type PluginProvidedMcpServer,
} from "./projectTools";
import { useCallTool, usePluginToolOverrides, usePluginToolSwitches } from "./usePluginTools";
import { UNSUPPORTED_INSPECT_TEXT, useReadPluginFile } from "./useReadPluginFile";

const projectCountLabel = (count: number) =>
  count === 0
    ? "Off in all projects"
    : count === 1
      ? "Enabled in 1 project"
      : `Enabled in ${count} projects`;

function openPluginLink(
  environmentId: EnvironmentId,
  plugin: string,
  onOpenPlugin?: (plugin: string, environmentId: EnvironmentId) => void,
) {
  if (onOpenPlugin !== undefined) {
    return (
      <Button size="xs" variant="outline" onClick={() => onOpenPlugin(plugin, environmentId)}>
        <PlugIcon aria-hidden className="size-3" />
        Plugin: {plugin}
      </Button>
    );
  }
  return (
    <Button
      size="xs"
      variant="outline"
      render={
        <Link to="/settings/tools" search={{ tab: undefined, plugin, machine: environmentId }} />
      }
    >
      <PlugIcon aria-hidden className="size-3" />
      Plugin: {plugin}
    </Button>
  );
}

type PluginFileReader = ReturnType<typeof useReadPluginFile>;

/** The plugin's readable files beside the open one; the listing is the same one the plugin page uses. */
function PluginFilesPane({
  environmentId,
  plugin,
  fallbackRoot,
  code,
  selectedPath,
  onSelectPath,
}: {
  readonly environmentId: EnvironmentId;
  readonly plugin: string;
  readonly fallbackRoot?: string | undefined;
  readonly code: PluginFileReader;
  readonly selectedPath: string | undefined;
  readonly onSelectPath: (path: string) => void;
}) {
  const filesResult = useAtomValue(pluginFilesList({ environmentId, input: { name: plugin } }));
  const files = AsyncResult.isSuccess(filesResult) ? filesResult.value.files : undefined;
  const rootPath = AsyncResult.isSuccess(filesResult) ? filesResult.value.root : fallbackRoot;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      {AsyncResult.isFailure(filesResult) ? (
        <p role="alert" className="text-xs text-destructive">
          {isUnsupportedPluginRpc(filesResult.cause)
            ? UNSUPPORTED_INSPECT_TEXT
            : `Could not list files: ${failureMessage({ cause: filesResult.cause })}`}
        </p>
      ) : filesResult.waiting && files === undefined ? (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Spinner className="size-3.5" />
          Listing files…
        </p>
      ) : null}
      <FideCodePane
        state={code.state}
        files={files}
        rootPath={rootPath}
        selectedPath={selectedPath}
        onSelectPath={onSelectPath}
      />
    </div>
  );
}

/** What a plugin's MCP server reports live; the tools only exist while a project has the plugin on. */
function PluginServerTools({
  status,
  switches,
  overrides,
  callTool,
}: {
  readonly status: FidePluginMcpServerStatus | undefined;
  readonly switches: ReturnType<typeof usePluginToolSwitches>;
  readonly overrides: ReturnType<typeof usePluginToolOverrides>;
  readonly callTool: CallTool;
}) {
  switch (status?.status) {
    case "connected":
      // `tools` is absent from servers that predate it; the count is all they report.
      if (status.tools === undefined) {
        return (
          <p className="py-6 text-sm text-muted-foreground">
            Connected with {status.toolCount} {status.toolCount === 1 ? "tool" : "tools"}. This
            environment's server doesn't report their details; update Fide there to see them.
          </p>
        );
      }
      return status.tools.length > 0 ? (
        <div className="min-h-0 flex-1 space-y-1.5 overflow-auto">
          {switches.error !== null ? (
            <p role="alert" className="text-xs text-destructive">
              {switches.error}
            </p>
          ) : null}
          <McpToolDetails
            tools={status.tools}
            disabledTools={switches.disabledTools}
            togglingTools={switches.togglingTools}
            onToggleTool={switches.onToggleTool}
            onCallTool={callTool}
            savingDescriptions={overrides.savingTools}
            onSaveDescription={overrides.saveDescription}
          />
        </div>
      ) : (
        <p className="py-6 text-sm text-muted-foreground">Connected, no tools reported.</p>
      );
    case "connecting":
      return <p className="py-6 text-sm text-muted-foreground">Connecting to list tools…</p>;
    case "failed":
      return (
        <p
          role="alert"
          className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2.5 text-xs text-destructive"
        >
          {status.problem}
        </p>
      );
    case "needs-auth":
      return (
        <p className="py-6 text-sm text-muted-foreground">
          {status.problem} Sign in from the plugin's page to list its tools.
        </p>
      );
    case "off":
    case undefined:
      return (
        <p className="py-6 text-sm text-muted-foreground">
          Turn this plugin on for a project to connect and inspect live tools.
        </p>
      );
  }
}

function PluginServerInspectDialog({
  environmentId,
  environment,
  pluginRoot,
  server,
  code,
  onOpenPlugin,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly environment?: ToolsDetailEnvironment | undefined;
  readonly pluginRoot?: string | undefined;
  readonly server: PluginProvidedMcpServer;
  readonly code: PluginFileReader;
  readonly onOpenPlugin?: ((plugin: string, environmentId: EnvironmentId) => void) | undefined;
  readonly onClose: () => void;
}) {
  const [tab, setTab] = useState<"tools" | "files">("tools");
  const [selectedPath, setSelectedPath] = useState<string | undefined>(undefined);
  const status = server.status;
  const switches = usePluginToolSwitches(environmentId, server.plugin, server.disabledTools);
  const overrides = usePluginToolOverrides(environmentId, server.plugin);
  const callTool = useCallTool(environmentId, { kind: "plugin", plugin: server.plugin });
  return (
    <FideCodeViewerDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      state={code.state}
      title={
        <span className="inline-flex min-w-0 items-center gap-2">
          <McpServerIcon icon={undefined} command={server.transport === "stdio"} />
          <span className="truncate">{server.name}</span>
        </span>
      }
      environment={environment}
      subtitle={server.runs ?? `MCP server from ${server.plugin} plugin`}
      titleActions={
        <>
          <ServerStatusBadge live={status} />
          {openPluginLink(
            environmentId,
            server.plugin,
            onOpenPlugin === undefined
              ? undefined
              : (plugin, targetEnvironmentId) => {
                  onClose();
                  onOpenPlugin(plugin, targetEnvironmentId);
                },
          )}
        </>
      }
    >
      <div className="flex min-h-0 flex-1 flex-col gap-3">
        <div>
          <ToggleGroup
            aria-label="Inspect"
            variant="segmented"
            value={[tab]}
            onValueChange={(next) => {
              const value = next[0];
              if (value === "tools" || value === "files") setTab(value);
            }}
          >
            <Toggle value="tools">
              {status?.status === "connected" ? `Tools · ${status.toolCount}` : "Tools"}
            </Toggle>
            <Toggle value="files">Files & code</Toggle>
          </ToggleGroup>
        </div>
        {tab === "tools" ? (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <PluginServerTools
              status={status}
              switches={switches}
              overrides={overrides}
              callTool={callTool}
            />
          </div>
        ) : (
          <PluginFilesPane
            environmentId={environmentId}
            plugin={server.plugin}
            fallbackRoot={pluginRoot}
            code={code}
            selectedPath={selectedPath}
            onSelectPath={(path) => {
              setSelectedPath(path);
              code.read(environmentId, { kind: "plugin", name: server.plugin, relativePath: path });
            }}
          />
        )}
      </div>
    </FideCodeViewerDialog>
  );
}

/**
 * Settings → Tools (Skills tab): read-only list of skills supplied by Fide plugins on this
 * environment (or enabled on this project), each linking straight to its owning plugin.
 */
export function FideToolsPluginSkills({
  environmentId,
  environment,
  projectId,
  query,
  onOpenPlugin,
}: {
  readonly environmentId: EnvironmentId;
  readonly environment?: ToolsDetailEnvironment | undefined;
  readonly projectId: ProjectId | null;
  readonly query: string;
  readonly onOpenPlugin?: ((plugin: string, environmentId: EnvironmentId) => void) | undefined;
}) {
  const registry = useContext(RegistryContext);
  const listAtom = pluginList({ environmentId, input: {} });
  const result = useAtomValue(listAtom);
  const allProjects = useProjects();
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const runSetProjectEnabled = useAtomCommand(setProjectEnabledCommand, pluginCommandOptions);
  const [toggling, setToggling] = useState<ReadonlySet<string>>(new Set());
  const code = useReadPluginFile();
  const [inspecting, setInspecting] = useState<
    { readonly plugin: string; readonly skill: string; readonly path: string } | undefined
  >(undefined);
  if (!AsyncResult.isSuccess(result)) return null;
  const pluginsByName = new Map(result.value.plugins.map((plugin) => [plugin.name, plugin]));
  const rows = pluginProvidedSkills(result.value.plugins, projectId, query);
  if (rows.length === 0) return null;
  const environmentProjectIds = allProjects
    .filter((project) => project.environmentId === environmentId && project.isScratch !== true)
    .map((project) => project.id);

  const togglePlugin = async (pluginName: string, nextEnabled: boolean) => {
    const entry = pluginsByName.get(pluginName);
    const targetProjectIds =
      projectId !== null
        ? [projectId]
        : nextEnabled
          ? environmentProjectIds
          : (entry?.enabledProjectIds ?? []);
    if (targetProjectIds.length === 0) return;
    if (nextEnabled && !(await confirmViewEnablement(entry, targetProjectIds.length))) return;
    setToggling((current) => new Set(current).add(pluginName));
    for (const targetProjectId of targetProjectIds) {
      const outcome = await runSetProjectEnabled({
        environmentId,
        input: {
          name: pluginName,
          projectId: targetProjectId,
          enabled: nextEnabled,
          ...(nextEnabled && entry?.viewFingerprint
            ? { viewFingerprint: entry.viewFingerprint }
            : {}),
        },
      });
      if (outcome._tag === "Failure") break;
    }
    setToggling((current) => {
      const next = new Set(current);
      next.delete(pluginName);
      return next;
    });
    registry.refresh(listAtom);
  };

  const openFile = (plugin: string, skill: string, path: string) => {
    setInspecting({ plugin, skill, path });
    code.read(environmentId, { kind: "plugin", name: plugin, relativePath: path });
  };
  return (
    <SettingsSection title="Skills from plugins">
      <div className="hidden items-center justify-between gap-3 px-3 py-2 text-xs text-muted-foreground sm:flex sm:px-4">
        <div className="grid min-w-0 flex-1 grid-cols-[minmax(0,12rem)_minmax(0,1fr)_minmax(0,9rem)] items-center gap-4">
          <span>Skill</span>
          <span>Description</span>
          <span>From</span>
        </div>
        <span aria-hidden className="w-16 shrink-0" />
      </div>
      {rows.map((skill) => {
        const meta =
          projectId === null
            ? [skill.description, projectCountLabel(skill.enabledProjectCount)]
                .filter(Boolean)
                .join(" · ")
            : skill.description;
        const checked = projectId !== null ? true : skill.enabledProjectCount > 0;
        const canToggle =
          canWriteSettings &&
          !toggling.has(skill.plugin) &&
          (projectId !== null || checked || environmentProjectIds.length > 0);
        return (
          <div
            key={`${skill.plugin}:${skill.name}`}
            className="relative flex min-w-0 items-center justify-between gap-3 px-3 py-2.5 transition-colors hover:bg-accent/50 sm:px-4"
          >
            <button
              type="button"
              className="flex min-w-0 flex-1 cursor-pointer items-center rounded-sm text-left outline-none after:absolute after:inset-0 after:content-[''] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              onClick={() => openFile(skill.plugin, skill.name, `skills/${skill.name}/SKILL.md`)}
            >
              <div className="grid min-w-0 flex-1 grid-cols-1 items-center gap-1 sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)_minmax(0,9rem)] sm:gap-4">
                <span className="truncate text-sm font-medium">{skill.name}</span>
                <span className="truncate text-xs text-muted-foreground">
                  {meta || "No description yet."}
                </span>
                <span className="inline-flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                  <PlugIcon aria-hidden className="size-3.5 shrink-0" />
                  <span className="truncate">{skill.plugin}</span>
                </span>
              </div>
            </button>
            <div className="flex shrink-0 items-center justify-end gap-2 sm:w-16">
              <div className="relative z-10 flex items-center">
                <Switch
                  aria-label={`${skill.name} plugin skill`}
                  checked={checked}
                  disabled={!canToggle}
                  onCheckedChange={(next) => void togglePlugin(skill.plugin, next)}
                />
              </div>
              <ChevronRightIcon
                aria-hidden
                className="pointer-events-none size-4 shrink-0 text-muted-foreground"
              />
            </div>
          </div>
        );
      })}
      {inspecting !== undefined ? (
        <FideCodeViewerDialog
          open
          onOpenChange={(open) => {
            if (!open) {
              code.reset();
              setInspecting(undefined);
            }
          }}
          state={code.state}
          title={inspecting.skill}
          environment={environment}
          subtitle={`from ${inspecting.plugin}`}
          titleActions={openPluginLink(
            environmentId,
            inspecting.plugin,
            onOpenPlugin === undefined
              ? undefined
              : (plugin, targetEnvironmentId) => {
                  code.reset();
                  setInspecting(undefined);
                  onOpenPlugin(plugin, targetEnvironmentId);
                },
          )}
        >
          <PluginFilesPane
            environmentId={environmentId}
            plugin={inspecting.plugin}
            fallbackRoot={pluginsByName.get(inspecting.plugin)?.root}
            code={code}
            selectedPath={inspecting.path}
            onSelectPath={(path) => openFile(inspecting.plugin, inspecting.skill, path)}
          />
        </FideCodeViewerDialog>
      ) : null}
    </SettingsSection>
  );
}

/** Settings → Tools (MCP servers tab): plugin-provided MCP servers and project overlap warnings. */
export function FideToolsOverlaps({
  environmentId,
  environment,
  projectId,
  onOpenNativeServer,
  onOpenPlugin,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly environment?: ToolsDetailEnvironment | undefined;
  readonly projectId: ProjectId | null;
  readonly onOpenNativeServer: (name: string, mode: NativeMcpPageMode) => void;
  readonly onOpenPlugin?: ((plugin: string, environmentId: EnvironmentId) => void) | undefined;
}) {
  if (environmentId === null) return null;
  return (
    <>
      <PluginProvidedServers
        environmentId={environmentId}
        environment={environment}
        projectId={projectId}
        onOpenPlugin={onOpenPlugin}
      />
      <FideNativeMcpSection
        environmentId={environmentId}
        projectId={projectId}
        onOpen={(server, mode) => onOpenNativeServer(server.name, mode)}
      />
      {projectId !== null ? (
        <ProjectOverlaps
          environmentId={environmentId}
          projectId={projectId}
          onOpenPlugin={onOpenPlugin}
        />
      ) : null}
    </>
  );
}

function PluginProvidedServers({
  environmentId,
  environment,
  projectId,
  onOpenPlugin,
}: {
  readonly environmentId: EnvironmentId;
  readonly environment?: ToolsDetailEnvironment | undefined;
  readonly projectId: ProjectId | null;
  readonly onOpenPlugin?: ((plugin: string, environmentId: EnvironmentId) => void) | undefined;
}) {
  const registry = useContext(RegistryContext);
  const listAtom = pluginList({ environmentId, input: {} });
  const result = useAtomValue(listAtom);
  const allProjects = useProjects();
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const runSetProjectEnabled = useAtomCommand(setProjectEnabledCommand, pluginCommandOptions);
  const runSetToolEnabled = useAtomCommand(setToolEnabledCommand, pluginCommandOptions);
  const [toggling, setToggling] = useState<ReadonlySet<string>>(new Set());
  const code = useReadPluginFile();
  const [inspecting, setInspecting] = useState<
    { readonly plugin: string; readonly name: string } | undefined
  >(undefined);
  if (!AsyncResult.isSuccess(result)) return null;
  const pluginsByName = new Map(result.value.plugins.map((plugin) => [plugin.name, plugin]));
  const servers = pluginProvidedMcpServers(result.value.plugins, projectId);
  if (servers.length === 0) return null;
  // Looked up on every render so the dialog follows the server's live status.
  const inspected = servers.find(
    (server) => server.plugin === inspecting?.plugin && server.name === inspecting.name,
  );
  const environmentProjectIds = allProjects
    .filter((project) => project.environmentId === environmentId && project.isScratch !== true)
    .map((project) => project.id);

  const toggleServer = async (server: PluginProvidedMcpServer, nextEnabled: boolean) => {
    const serverKey = `${server.plugin}/${server.name}`;
    const connectedTools =
      server.status?.status === "connected" && server.status.tools !== undefined
        ? server.status.tools
        : undefined;

    if (connectedTools !== undefined && connectedTools.length > 0) {
      const disabled = new Set(server.disabledTools ?? []);
      const targets = connectedTools.filter((tool) =>
        nextEnabled ? disabled.has(tool.name) : !disabled.has(tool.name),
      );
      if (targets.length === 0) return;
      setToggling((current) => new Set(current).add(serverKey));
      for (const tool of targets) {
        const outcome = await runSetToolEnabled({
          environmentId,
          input: { name: server.plugin, toolName: tool.name, enabled: nextEnabled },
        });
        if (outcome._tag === "Failure") break;
      }
      setToggling((current) => {
        const next = new Set(current);
        next.delete(serverKey);
        return next;
      });
      registry.refresh(listAtom);
      return;
    }

    const entry = pluginsByName.get(server.plugin);
    const targetProjectIds =
      projectId !== null
        ? [projectId]
        : nextEnabled
          ? environmentProjectIds
          : (entry?.enabledProjectIds ?? []);
    if (targetProjectIds.length === 0) return;
    if (nextEnabled && !(await confirmViewEnablement(entry, targetProjectIds.length))) return;
    setToggling((current) => new Set(current).add(serverKey));
    for (const targetProjectId of targetProjectIds) {
      const outcome = await runSetProjectEnabled({
        environmentId,
        input: {
          name: server.plugin,
          projectId: targetProjectId,
          enabled: nextEnabled,
          ...(nextEnabled && entry?.viewFingerprint
            ? { viewFingerprint: entry.viewFingerprint }
            : {}),
        },
      });
      if (outcome._tag === "Failure") break;
    }
    setToggling((current) => {
      const next = new Set(current);
      next.delete(serverKey);
      return next;
    });
    registry.refresh(listAtom);
  };

  return (
    <SettingsSection title="MCP servers from plugins">
      <div className="hidden items-center justify-between gap-3 px-3 py-2 text-xs text-muted-foreground sm:flex sm:px-4">
        <div className="grid min-w-0 flex-1 grid-cols-[minmax(0,16rem)_minmax(0,1fr)_minmax(0,9rem)] items-center gap-4">
          <span>Server</span>
          <span>Address or command</span>
          <span>Plugin</span>
        </div>
        <span aria-hidden className="w-16 shrink-0" />
      </div>
      {servers.map((server) => {
        const serverKey = `${server.plugin}/${server.name}`;
        const details = [
          server.runs,
          projectId === null ? projectCountLabel(server.enabledProjectCount) : undefined,
        ]
          .filter(Boolean)
          .join(" · ");
        const hasConnectedTools =
          server.status?.status === "connected" &&
          server.status.tools !== undefined &&
          server.status.tools.length > 0;
        const checked = hasConnectedTools
          ? server.status.toolCount > 0
          : projectId !== null
            ? true
            : server.enabledProjectCount > 0;
        const canToggle =
          canWriteSettings &&
          !toggling.has(serverKey) &&
          (hasConnectedTools || projectId !== null || checked || environmentProjectIds.length > 0);
        return (
          <div
            key={serverKey}
            className="relative flex min-w-0 items-center justify-between gap-3 px-3 py-2.5 transition-colors hover:bg-accent/50 sm:px-4"
          >
            <button
              type="button"
              className="flex min-w-0 flex-1 cursor-pointer items-center rounded-sm text-left outline-none after:absolute after:inset-0 after:content-[''] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              onClick={() => setInspecting({ plugin: server.plugin, name: server.name })}
            >
              <div className="grid min-w-0 flex-1 grid-cols-1 items-center gap-1 sm:grid-cols-[minmax(0,16rem)_minmax(0,1fr)_minmax(0,9rem)] sm:gap-4">
                <span className="flex min-w-0 flex-wrap items-center gap-2 text-sm font-medium">
                  <McpServerIcon icon={undefined} command={server.transport === "stdio"} />
                  <span className="truncate">{server.name}</span>
                  {server.status !== undefined ? <ServerStatusBadge live={server.status} /> : null}
                </span>
                <span className="truncate font-mono text-xs text-muted-foreground">
                  {details || "-"}
                </span>
                <span className="inline-flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                  <PlugIcon aria-hidden className="size-3.5 shrink-0" />
                  <span className="truncate">{server.plugin}</span>
                </span>
              </div>
            </button>
            <div className="flex shrink-0 items-center justify-end gap-2 sm:w-16">
              <div className="relative z-10 flex items-center">
                <Switch
                  aria-label={`${server.name} plugin server`}
                  checked={checked}
                  disabled={!canToggle}
                  onCheckedChange={(next) => void toggleServer(server, next)}
                />
              </div>
              <ChevronRightIcon
                aria-hidden
                className="pointer-events-none size-4 shrink-0 text-muted-foreground"
              />
            </div>
          </div>
        );
      })}
      {inspected !== undefined ? (
        <PluginServerInspectDialog
          key={`${inspected.plugin}/${inspected.name}`}
          environmentId={environmentId}
          environment={environment}
          pluginRoot={pluginsByName.get(inspected.plugin)?.root}
          server={inspected}
          code={code}
          onOpenPlugin={onOpenPlugin}
          onClose={() => {
            code.reset();
            setInspecting(undefined);
          }}
        />
      ) : null}
    </SettingsSection>
  );
}

function ProjectOverlaps({
  environmentId,
  projectId,
  onOpenPlugin,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly onOpenPlugin?: ((plugin: string, environmentId: EnvironmentId) => void) | undefined;
}) {
  const registry = useContext(RegistryContext);
  const messages = useMessages();
  const overlapsAtom = pluginOverlaps({ environmentId, input: { projectId } });
  const result = useAtomValue(overlapsAtom);
  if (AsyncResult.isFailure(result)) {
    // Stock T3 Code servers have no plugins, so nothing can overlap.
    if (isUnsupportedPluginRpc(result.cause)) return null;
    return (
      <SettingsSection title="Plugin overlaps">
        <SettingsRow
          title="Could not check plugin overlaps"
          description={formatEnvironmentQueryError(result.cause, messages)}
          control={
            <Button size="xs" variant="outline" onClick={() => registry.refresh(overlapsAtom)}>
              Retry
            </Button>
          }
        />
      </SettingsSection>
    );
  }
  if (!AsyncResult.isSuccess(result)) return null;
  const servers = overlapsByServer(result.value.overlaps);
  if (servers.length === 0) return null;
  return (
    <SettingsSection title="Plugin overlaps">
      {servers.map(({ server, owners }) => (
        <SettingsRow
          key={server}
          title={server}
          description={
            <span className="text-warning-foreground">
              Same configured endpoint as {owners.map((owner) => owner.label).join(", ")}
            </span>
          }
          control={
            owners[0] ? (
              onOpenPlugin !== undefined ? (
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => onOpenPlugin(owners[0]!.plugin, environmentId)}
                >
                  Open plugin
                </Button>
              ) : (
                <Button
                  size="xs"
                  variant="ghost"
                  render={
                    <Link
                      to="/settings/tools"
                      search={{ tab: undefined, plugin: owners[0].plugin, machine: environmentId }}
                    />
                  }
                >
                  Open plugin
                </Button>
              )
            ) : undefined
          }
        />
      ))}
    </SettingsSection>
  );
}
