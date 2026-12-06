import { RegistryContext, useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, FidePluginMcpServerStatus, ProjectId } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { AsyncResult } from "effect/reactivity";
import { useMessages } from "gt-react";
import { FileCode2Icon, WrenchIcon } from "lucide-react";
import { useContext, useState, type ReactNode } from "react";

import { SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { formatEnvironmentQueryError } from "~/state/query";

import { FideCodePane, FideCodeViewerDialog } from "./FideCodeViewerDialog";
import { FideNativeMcpSection } from "./FideNativeMcpSection";
import { McpToolDetails } from "./McpToolDetails";
import type { CallTool } from "./McpToolRunner";
import { failureMessage, pluginFilesList, pluginList, pluginOverlaps } from "./pluginCommands";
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

function manageLink(environmentId: EnvironmentId, plugin: string) {
  return (
    <Button
      size="xs"
      variant="ghost"
      render={
        <Link to="/settings/tools" search={{ tab: undefined, plugin, machine: environmentId }} />
      }
    >
      Manage
    </Button>
  );
}

function InspectButton({
  label,
  onClick,
  children,
}: {
  readonly label: string;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button size="icon-xs" variant="ghost" aria-label={label} onClick={onClick}>
            {children}
          </Button>
        }
      />
      <TooltipPopup>{label}</TooltipPopup>
    </Tooltip>
  );
}

type PluginFileReader = ReturnType<typeof useReadPluginFile>;

/** The plugin's readable files beside the open one; the listing is the same one the plugin page uses. */
function PluginFilesPane({
  environmentId,
  plugin,
  code,
  selectedPath,
  onSelectPath,
}: {
  readonly environmentId: EnvironmentId;
  readonly plugin: string;
  readonly code: PluginFileReader;
  readonly selectedPath: string | undefined;
  readonly onSelectPath: (path: string) => void;
}) {
  const filesResult = useAtomValue(pluginFilesList({ environmentId, input: { name: plugin } }));
  const files = AsyncResult.isSuccess(filesResult) ? filesResult.value.files : undefined;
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
  server,
  code,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly server: PluginProvidedMcpServer;
  readonly code: PluginFileReader;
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
      onOpenChange={(isOpen) => {
        if (!isOpen) onClose();
      }}
      title={server.name}
      subtitle={`from ${server.plugin}`}
      state={code.state}
    >
      <div className="flex min-h-0 flex-1 flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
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
          <div className="flex items-center gap-2">
            <ServerStatusBadge live={status} />
            {manageLink(environmentId, server.plugin)}
          </div>
        </div>
        {tab === "tools" ? (
          <PluginServerTools
            status={status}
            switches={switches}
            overrides={overrides}
            callTool={callTool}
          />
        ) : (
          <PluginFilesPane
            environmentId={environmentId}
            plugin={server.plugin}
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
  projectId,
  query,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly query: string;
}) {
  const result = useAtomValue(pluginList({ environmentId, input: {} }));
  const code = useReadPluginFile();
  const [inspecting, setInspecting] = useState<
    { readonly plugin: string; readonly skill: string; readonly path: string } | undefined
  >(undefined);
  if (!AsyncResult.isSuccess(result)) return null;
  const rows = pluginProvidedSkills(result.value.plugins, projectId, query);
  if (rows.length === 0) return null;
  const openFile = (plugin: string, skill: string, path: string) => {
    setInspecting({ plugin, skill, path });
    code.read(environmentId, { kind: "plugin", name: plugin, relativePath: path });
  };
  return (
    <SettingsSection title="From plugins">
      {rows.map((skill) => {
        const meta =
          projectId === null
            ? [skill.description, projectCountLabel(skill.enabledProjectCount)]
                .filter(Boolean)
                .join(" · ")
            : skill.description;
        return (
          <SettingsRow
            key={`${skill.plugin}:${skill.name}`}
            title={
              <span className="flex min-w-0 items-center gap-1.5">
                <span className="truncate">{skill.name}</span>
                <Badge variant="outline" size="sm">
                  from {skill.plugin}
                </Badge>
              </span>
            }
            description={meta || undefined}
            control={
              <div className="flex items-center gap-1">
                <InspectButton
                  label="Inspect skill files"
                  // Plugin skills live in `skills/<name>/SKILL.md`; the file picker covers any other layout.
                  onClick={() =>
                    openFile(skill.plugin, skill.name, `skills/${skill.name}/SKILL.md`)
                  }
                >
                  <FileCode2Icon />
                </InspectButton>
                {manageLink(environmentId, skill.plugin)}
              </div>
            }
          />
        );
      })}
      {inspecting !== undefined ? (
        <FideCodeViewerDialog
          open
          onOpenChange={(isOpen) => {
            if (isOpen) return;
            code.reset();
            setInspecting(undefined);
          }}
          title={inspecting.skill}
          subtitle={`from ${inspecting.plugin}`}
          state={code.state}
        >
          <PluginFilesPane
            environmentId={environmentId}
            plugin={inspecting.plugin}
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
  projectId,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly projectId: ProjectId | null;
}) {
  if (environmentId === null) return null;
  return (
    <>
      <PluginProvidedServers environmentId={environmentId} projectId={projectId} />
      <FideNativeMcpSection environmentId={environmentId} projectId={projectId} />
      {projectId !== null ? (
        <ProjectOverlaps environmentId={environmentId} projectId={projectId} />
      ) : null}
    </>
  );
}

function PluginProvidedServers({
  environmentId,
  projectId,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
}) {
  const result = useAtomValue(pluginList({ environmentId, input: {} }));
  const code = useReadPluginFile();
  const [inspecting, setInspecting] = useState<
    { readonly plugin: string; readonly name: string } | undefined
  >(undefined);
  if (!AsyncResult.isSuccess(result)) return null;
  const servers = pluginProvidedMcpServers(result.value.plugins, projectId);
  if (servers.length === 0) return null;
  // Looked up on every render so the dialog follows the server's live status.
  const inspected = servers.find(
    (server) => server.plugin === inspecting?.plugin && server.name === inspecting.name,
  );
  return (
    <SettingsSection title="From plugins">
      {servers.map((server) => {
        const details = [
          server.runs,
          projectId === null ? projectCountLabel(server.enabledProjectCount) : undefined,
        ]
          .filter(Boolean)
          .join(" · ");
        return (
          <SettingsRow
            key={`${server.plugin}/${server.name}`}
            title={
              <span className="flex min-w-0 items-center gap-1.5">
                <span className="truncate">{server.name}</span>
                <Badge variant="outline" size="sm">
                  {server.transport === "stdio" ? "Command" : "URL"}
                </Badge>
                <Badge variant="outline" size="sm">
                  from {server.plugin}
                </Badge>
                {server.status !== undefined ? <ServerStatusBadge live={server.status} /> : null}
              </span>
            }
            description={
              details ? <span className="break-all font-mono">{details}</span> : undefined
            }
            control={
              <div className="flex items-center gap-1">
                <InspectButton
                  label="Inspect tools and code"
                  onClick={() => setInspecting({ plugin: server.plugin, name: server.name })}
                >
                  <WrenchIcon />
                </InspectButton>
                {manageLink(environmentId, server.plugin)}
              </div>
            }
          />
        );
      })}
      {inspected !== undefined ? (
        <PluginServerInspectDialog
          key={`${inspected.plugin}/${inspected.name}`}
          environmentId={environmentId}
          server={inspected}
          code={code}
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
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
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
            ) : undefined
          }
        />
      ))}
    </SettingsSection>
  );
}
