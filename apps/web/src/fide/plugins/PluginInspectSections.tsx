import { RegistryContext, useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentId,
  FidePluginEntry,
  FidePluginMcpServerStatus,
  FidePluginsListFilesResult,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { BotIcon, ChevronRightIcon, RefreshCwIcon } from "lucide-react";
import { useContext } from "react";

import { SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";

import { FideCopyablePath } from "../FideCopyablePath";
import { buildEditPluginFilePrompt, buildFixMcpServerPrompt } from "./askAgentPrompts";
import { FideCodePane, type CodeViewerState } from "./FideCodeViewerDialog";
import { McpToolDetails } from "./McpToolDetails";
import type { CallTool } from "./McpToolRunner";
import { pluginSkillFilePath } from "./mcpToolSchema";
import { failureMessage, pluginFilesList } from "./pluginCommands";
import { PluginOAuthRow } from "./PluginOAuthRow";
import { isUnsupportedPluginRpc, pluginOAuthServers, type OAuthMcpServerRow } from "./pluginScope";
import { useAskAgent } from "./useAskAgent";
import { useCallTool, usePluginToolOverrides, usePluginToolSwitches } from "./usePluginTools";

interface McpServerView {
  readonly name: string;
  readonly transport: "stdio" | "streamable-http" | "sse" | undefined;
  readonly runs: string | undefined;
  readonly live: FidePluginMcpServerStatus | undefined;
  readonly oauth: OAuthMcpServerRow | undefined;
}

/** Declared servers with their live state; a live server the definition no longer names still shows. */
export const mcpServerViews = (entry: FidePluginEntry): readonly McpServerView[] => {
  const declared = entry.definition.status === "ok" ? entry.definition.mcpServers : [];
  const live = entry.runtime?.mcpServers ?? [];
  const oauth = pluginOAuthServers(entry);
  const names = [
    ...declared.map((server) => server.name),
    ...live.map((server) => server.name).filter((name) => !declared.some((d) => d.name === name)),
  ];
  return names.map((name) => {
    const definition = declared.find((server) => server.name === name);
    return {
      name,
      transport: definition?.transport,
      runs: definition?.runs,
      live: live.find((server) => server.name === name),
      oauth: oauth.find((server) => server.name === name),
    };
  });
};

const countLabel = (count: number, singular: string) =>
  `${count} ${count === 1 ? singular : `${singular}s`}`;

export function ServerStatusBadge({
  live,
}: {
  readonly live: FidePluginMcpServerStatus | undefined;
}) {
  switch (live?.status) {
    case "connected":
      return (
        <Badge size="sm" variant="success">
          {live.tools !== undefined && live.toolCount < live.tools.length
            ? `Connected · ${live.toolCount} of ${live.tools.length} tools`
            : `Connected · ${countLabel(live.toolCount, "tool")}`}
        </Badge>
      );
    case "connecting":
      return (
        <Badge size="sm" variant="outline">
          Connecting…
        </Badge>
      );
    case "needs-auth":
      return (
        <Badge size="sm" variant="warning">
          {live.hasGrant ? "Reconnect required" : "Needs sign-in"}
        </Badge>
      );
    case "failed":
      return (
        <Badge size="sm" variant="error">
          Failed
        </Badge>
      );
    case "off":
    case undefined:
      return (
        <Badge size="sm" variant="outline">
          Off
        </Badge>
      );
  }
}

/** Each MCP server the plugin runs: what it runs, its live state, sign-in, and its tools. */
export function PluginMcpServersSection({
  environmentId,
  entry,
  busy,
  onRetry,
  onOAuthChanged,
}: {
  readonly environmentId: EnvironmentId;
  readonly entry: FidePluginEntry;
  readonly busy: boolean;
  readonly onRetry: () => void;
  readonly onOAuthChanged: () => void;
}) {
  const servers = mcpServerViews(entry);
  const switches = usePluginToolSwitches(environmentId, entry.name, entry.disabledTools);
  const overrides = usePluginToolOverrides(environmentId, entry.name);
  const callTool = useCallTool(environmentId, { kind: "plugin", plugin: entry.name });
  const askAgent = useAskAgent();
  if (servers.length === 0) return null;
  return (
    <SettingsSection title="MCP servers">
      {servers.map((server) => (
        <div key={server.name} className="space-y-2.5 px-3 py-3 sm:px-4">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <span className="truncate text-sm font-medium text-foreground">{server.name}</span>
            {server.transport !== undefined ? (
              <Badge size="sm" variant="outline">
                {server.transport === "stdio" ? "Command" : "URL"}
              </Badge>
            ) : null}
            <ServerStatusBadge live={server.live} />
          </div>
          {server.runs ? (
            <p className="break-all font-mono text-2xs text-muted-foreground">{server.runs}</p>
          ) : null}
          {server.oauth !== undefined ? (
            <PluginOAuthRow
              environmentId={environmentId}
              pluginName={entry.name}
              server={server.oauth}
              disabled={busy}
              onChanged={onOAuthChanged}
            />
          ) : null}
          <ServerBody
            live={server.live}
            busy={busy}
            onRetry={onRetry}
            fixWithAgent={{
              disabled: askAgent.opening || !askAgent.canOpen(environmentId, null),
              open: (problem) =>
                void askAgent.openDraft({
                  environmentId,
                  projectId: null,
                  prompt: buildFixMcpServerPrompt({
                    kind: "plugin",
                    pluginName: entry.name,
                    name: server.name,
                    transportSummary: server.runs,
                    problem,
                  }),
                }),
            }}
            switches={switches}
            overrides={overrides}
            callTool={callTool}
          />
        </div>
      ))}
    </SettingsSection>
  );
}

function ServerBody({
  live,
  busy,
  onRetry,
  fixWithAgent,
  switches,
  overrides,
  callTool,
}: {
  readonly live: FidePluginMcpServerStatus | undefined;
  readonly busy: boolean;
  readonly onRetry: () => void;
  readonly fixWithAgent: { readonly disabled: boolean; readonly open: (problem: string) => void };
  readonly switches: ReturnType<typeof usePluginToolSwitches>;
  readonly overrides: ReturnType<typeof usePluginToolOverrides>;
  readonly callTool: CallTool;
}) {
  switch (live?.status) {
    case "connected":
      // `tools` is absent from servers that predate it; the count is all they report.
      if (live.tools === undefined) return null;
      return live.tools.length > 0 ? (
        <div className="space-y-1.5">
          <McpToolDetails
            tools={live.tools}
            disabledTools={switches.disabledTools}
            togglingTools={switches.togglingTools}
            onToggleTool={switches.onToggleTool}
            onCallTool={callTool}
            savingDescriptions={overrides.savingTools}
            onSaveDescription={overrides.saveDescription}
          />
          {switches.error !== null ? (
            <p role="alert" className="text-xs text-destructive">
              {switches.error}
            </p>
          ) : null}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">Connected, no tools reported.</p>
      );
    case "connecting":
      return <p className="text-xs text-muted-foreground">Connecting to list tools…</p>;
    case "failed":
      return (
        <div className="flex flex-wrap items-start justify-between gap-2">
          <p role="alert" className="min-w-0 flex-1 text-xs text-destructive">
            {live.problem}
          </p>
          <div className="flex items-center gap-1.5">
            <Button
              size="xs"
              variant="outline"
              disabled={fixWithAgent.disabled}
              onClick={() => fixWithAgent.open(live.problem)}
            >
              <BotIcon className="size-3" />
              Fix with agent
            </Button>
            <Button size="xs" variant="outline" disabled={busy} onClick={onRetry}>
              <RefreshCwIcon className={cn("size-3", busy && "animate-spin")} />
              Retry
            </Button>
          </div>
        </div>
      );
    case "needs-auth":
      return null;
    case "off":
    case undefined:
      return (
        <p className="text-xs text-muted-foreground">
          Turn this plugin on for a project to connect and inspect live tools.
        </p>
      );
  }
}

/** The plugin's skills; clicking one opens its SKILL.md inside the Files tab. */
export function PluginSkillsTab({
  entry,
  files,
  onOpenFile,
}: {
  readonly entry: FidePluginEntry;
  readonly files: FidePluginsListFilesResult["files"];
  readonly onOpenFile: (relativePath: string) => void;
}) {
  if (entry.definition.status !== "ok") return null;
  const { skills } = entry.definition;
  if (skills.length === 0) return null;

  return (
    <SettingsSection title="Skills">
      {skills.map((skill) => {
        const skillFile = pluginSkillFilePath(files, skill.name);
        if (skillFile === undefined) {
          return (
            <SettingsRow
              key={skill.name}
              title={
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate">{skill.name}</span>
                  <code className="truncate font-mono text-2xs text-muted-foreground">
                    /{entry.name}:{skill.name}
                  </code>
                </span>
              }
              description={skill.description || undefined}
            />
          );
        }
        return (
          <button
            key={skill.name}
            type="button"
            className="flex w-full min-w-0 cursor-pointer items-center justify-between gap-3 px-3 py-2.5 text-left transition-colors outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:px-4"
            onClick={() => onOpenFile(skillFile)}
          >
            <span className="min-w-0 flex-1 space-y-0.5">
              <span className="flex min-w-0 items-center gap-1.5">
                <span className="truncate text-sm font-medium text-foreground">{skill.name}</span>
                <code className="truncate font-mono text-2xs text-muted-foreground">
                  /{entry.name}:{skill.name}
                </code>
              </span>
              {skill.description ? (
                <span className="block truncate text-xs text-muted-foreground">
                  {skill.description}
                </span>
              ) : null}
            </span>
            <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          </button>
        );
      })}
    </SettingsSection>
  );
}

/** Inline file browser and code viewer for the plugin's Files tab (no nested dialog). */
export function PluginFilesTab({
  environmentId,
  entry,
  selectedPath,
  codeState,
  onSelectPath,
  onEditedWithAgent,
}: {
  readonly environmentId: EnvironmentId;
  readonly entry: FidePluginEntry;
  readonly selectedPath: string | undefined;
  readonly codeState: CodeViewerState;
  readonly onSelectPath: (relativePath: string) => void;
  readonly onEditedWithAgent: () => void;
}) {
  const registry = useContext(RegistryContext);
  const filesAtom = pluginFilesList({ environmentId, input: { name: entry.name } });
  const filesResult = useAtomValue(filesAtom);
  const askAgent = useAskAgent();

  const unsupported =
    AsyncResult.isFailure(filesResult) && isUnsupportedPluginRpc(filesResult.cause);
  if (unsupported) {
    return (
      <p className="py-6 text-sm text-muted-foreground">
        This environment's Fide server doesn't support browsing plugin files yet.
      </p>
    );
  }

  const files = AsyncResult.isSuccess(filesResult) ? filesResult.value.files : undefined;
  const rootPath = AsyncResult.isSuccess(filesResult) ? filesResult.value.root : entry.root;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2.5">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
        <FideCopyablePath path={rootPath} truncate className="min-w-0" />
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label="Refresh files"
                disabled={filesResult.waiting}
                onClick={() => registry.refresh(filesAtom)}
              />
            }
          >
            <RefreshCwIcon className={cn("size-3.5", filesResult.waiting && "animate-spin")} />
          </TooltipTrigger>
          <TooltipPopup side="top">Refresh</TooltipPopup>
        </Tooltip>
      </div>
      {AsyncResult.isFailure(filesResult) ? (
        <p role="alert" className="text-xs text-destructive">
          Could not list files: {failureMessage({ cause: filesResult.cause })}
        </p>
      ) : filesResult.waiting && files === undefined ? (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Spinner className="size-3.5" />
          Listing files…
        </p>
      ) : null}
      <FideCodePane
        state={codeState}
        files={files}
        rootPath={rootPath}
        selectedPath={selectedPath}
        onSelectPath={onSelectPath}
        headerActions={
          selectedPath !== undefined ? (
            <Button
              size="xs"
              variant="ghost"
              disabled={askAgent.opening || !askAgent.canOpen(environmentId, null)}
              onClick={() =>
                void askAgent
                  .openDraft({
                    environmentId,
                    projectId: null,
                    prompt: buildEditPluginFilePrompt({
                      pluginName: entry.name,
                      root: entry.root,
                      filePath: selectedPath,
                    }),
                  })
                  .then((opened) => {
                    if (opened) onEditedWithAgent();
                  })
              }
            >
              <BotIcon className="size-3" />
              Edit with agent
            </Button>
          ) : undefined
        }
      />
    </div>
  );
}
