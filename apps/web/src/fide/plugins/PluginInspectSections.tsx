import { RegistryContext, useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, FidePluginEntry, FidePluginMcpServerStatus } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { FileCode2Icon, RefreshCwIcon, BotIcon } from "lucide-react";
import { useContext, useState } from "react";

import { SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";

import { buildEditPluginFilePrompt, buildFixMcpServerPrompt } from "./askAgentPrompts";
import { FideCodeViewerDialog } from "./FideCodeViewerDialog";
import { McpToolDetails } from "./McpToolDetails";
import type { CallTool } from "./McpToolRunner";
import { formatByteSize, pluginSkillFilePath } from "./mcpToolSchema";
import { failureMessage, pluginFilesList } from "./pluginCommands";
import { PluginOAuthRow } from "./PluginOAuthRow";
import { isUnsupportedPluginRpc, pluginOAuthServers, type OAuthMcpServerRow } from "./pluginScope";
import { useAskAgent } from "./useAskAgent";
import { useCallTool, usePluginToolOverrides, usePluginToolSwitches } from "./usePluginTools";
import { useReadPluginFile } from "./useReadPluginFile";

interface McpServerView {
  readonly name: string;
  readonly transport: "stdio" | "streamable-http" | "sse" | undefined;
  readonly runs: string | undefined;
  readonly live: FidePluginMcpServerStatus | undefined;
  readonly oauth: OAuthMcpServerRow | undefined;
}

/** Declared servers with their live state; a live server the definition no longer names still shows. */
const mcpServerViews = (entry: FidePluginEntry): readonly McpServerView[] => {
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

/**
 * The plugin's skills and readable files, sharing one code viewer whose picker lists every file
 * in the plugin.
 */
export function PluginContentSections({
  environmentId,
  entry,
}: {
  readonly environmentId: EnvironmentId;
  readonly entry: FidePluginEntry;
}) {
  const registry = useContext(RegistryContext);
  const filesAtom = pluginFilesList({ environmentId, input: { name: entry.name } });
  const filesResult = useAtomValue(filesAtom);
  const { state, read } = useReadPluginFile();
  const [viewing, setViewing] = useState<string | null>(null);
  const askAgent = useAskAgent();

  if (entry.definition.status !== "ok") return null;
  const { skills } = entry.definition;
  const unsupported =
    AsyncResult.isFailure(filesResult) && isUnsupportedPluginRpc(filesResult.cause);
  const files = AsyncResult.isSuccess(filesResult) ? filesResult.value.files : [];

  const open = (relativePath: string) => {
    setViewing(relativePath);
    read(environmentId, { kind: "plugin", name: entry.name, relativePath });
  };

  return (
    <>
      {skills.length > 0 ? (
        <SettingsSection title="Skills">
          {skills.map((skill) => {
            const skillFile = pluginSkillFilePath(files, skill.name);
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
                control={
                  skillFile !== undefined ? (
                    <Button size="xs" variant="outline" onClick={() => open(skillFile)}>
                      <FileCode2Icon className="size-3.5" />
                      View SKILL.md
                    </Button>
                  ) : undefined
                }
              />
            );
          })}
        </SettingsSection>
      ) : null}

      {unsupported ? null : (
        <SettingsSection
          title="Files & code"
          headerAction={
            <Button
              size="xs"
              variant="ghost-muted"
              disabled={filesResult.waiting}
              onClick={() => registry.refresh(filesAtom)}
            >
              <RefreshCwIcon className={cn("size-3.5", filesResult.waiting && "animate-spin")} />
              Refresh
            </Button>
          }
        >
          {AsyncResult.isFailure(filesResult) ? (
            <SettingsRow
              title="Could not list files"
              description={failureMessage({ cause: filesResult.cause })}
            />
          ) : !AsyncResult.isSuccess(filesResult) ? (
            <SettingsRow title="Listing files…" />
          ) : files.length === 0 ? (
            <SettingsRow title="No readable files" />
          ) : (
            <ul className="max-h-72 overflow-auto py-1">
              {files.map((file) => (
                <li key={file.path}>
                  <button
                    type="button"
                    className="flex w-full min-w-0 cursor-pointer items-center gap-2 px-3 py-1.5 text-left outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:px-4"
                    onClick={() => open(file.path)}
                  >
                    <FileCode2Icon
                      aria-hidden
                      className="size-3.5 shrink-0 text-muted-foreground"
                    />
                    <span className="min-w-0 flex-1 truncate font-mono text-xs text-foreground">
                      {file.path}
                    </span>
                    <span className="shrink-0 text-2xs text-muted-foreground">
                      {formatByteSize(file.size)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </SettingsSection>
      )}

      {viewing !== null ? (
        <FideCodeViewerDialog
          open
          onOpenChange={(next) => {
            if (!next) setViewing(null);
          }}
          title={entry.name}
          subtitle={AsyncResult.isSuccess(filesResult) ? filesResult.value.root : entry.root}
          state={state}
          files={files}
          selectedPath={viewing}
          onSelectPath={open}
          headerActions={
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
                      filePath: viewing,
                    }),
                  })
                  .then((opened) => {
                    if (opened) setViewing(null);
                  })
              }
            >
              <BotIcon className="size-3" />
              Edit with agent
            </Button>
          }
        />
      ) : null}
    </>
  );
}
