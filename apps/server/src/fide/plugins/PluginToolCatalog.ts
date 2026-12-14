import {
  FidePluginError,
  type FidePluginsCallToolResult,
  type FidePluginMcpServerStatus,
  type FidePluginOAuthState,
  type FidePluginRuntime,
  type ProjectId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";

import type { InstalledPlugin } from "./PluginRecord.ts";

type ReadView = (
  plugin: string,
  server: string,
  uri: string,
) => Effect.Effect<string, FidePluginError>;
type CallTool = (
  plugin: string,
  toolName: string,
  args: Readonly<Record<string, unknown>>,
  viewServer?: string,
) => Effect.Effect<FidePluginsCallToolResult, FidePluginError>;

/** A hook's tool call on its plugin's server; the tool need not be among the server's picked tools. */
export interface PluginHookToolCall {
  readonly plugin: string;
  readonly projectId?: ProjectId | undefined;
  readonly server: string;
  readonly tool: string;
  readonly input: Readonly<Record<string, unknown>>;
}

export interface PluginHookToolResult {
  readonly isError: boolean;
  /** The result's text, with the plugin's secrets redacted from an error. */
  readonly text: string;
}

type CallHookTool = (
  call: PluginHookToolCall,
) => Effect.Effect<PluginHookToolResult, FidePluginError>;

export interface PluginToolSummary {
  readonly plugin: string;
  readonly description?: string;
  readonly tools: readonly string[];
}

export interface PluginServerFailure {
  readonly plugin: string;
  readonly server: string;
  readonly problem: string;
}

export interface PluginServerAuthNotice {
  readonly plugin: string;
  readonly server: string;
  readonly problem: string;
  readonly hasGrant: boolean;
}

export interface PluginRuntimeSnapshot {
  readonly servers: ReadonlyMap<string, FidePluginMcpServerStatus>;
  readonly oauthByServer: ReadonlyMap<string, FidePluginOAuthState>;
  readonly problems: ReadonlyMap<string, readonly string[]>;
  readonly failuresByProject: ReadonlyMap<ProjectId, readonly PluginServerFailure[]>;
  readonly authNoticesByProject: ReadonlyMap<ProjectId, readonly PluginServerAuthNotice[]>;
}

const emptyRuntimeSnapshot: PluginRuntimeSnapshot = {
  servers: new Map(),
  oauthByServer: new Map(),
  problems: new Map(),
  failuresByProject: new Map(),
  authNoticesByProject: new Map(),
};

/** Shared in-process plugin tool catalog and MCP runtime state, memoized by layer reference. */
export class PluginToolCatalog extends Context.Service<
  PluginToolCatalog,
  {
    readonly update: (byProject: ReadonlyMap<ProjectId, readonly PluginToolSummary[]>) => void;
    readonly forProject: (projectId: ProjectId) => readonly PluginToolSummary[];
    readonly updateRuntime: (snapshot: PluginRuntimeSnapshot) => void;
    readonly runtimeFor: (plugin: InstalledPlugin) => FidePluginRuntime;
    readonly failuresForProject: (projectId: ProjectId) => readonly PluginServerFailure[];
    readonly authNoticesForProject: (projectId: ProjectId) => readonly PluginServerAuthNotice[];
    readonly setRetryHandler: (handler: (pluginName?: string) => Effect.Effect<void>) => void;
    readonly retry: (pluginName?: string) => Effect.Effect<void>;
    readonly setReadViewHandler: (handler: ReadView | undefined) => void;
    readonly readView: ReadView;
    readonly setCallToolHandler: (handler: CallTool | undefined) => void;
    readonly callTool: CallTool;
    readonly setCallHookToolHandler: (handler: CallHookTool | undefined) => void;
    readonly callHookTool: CallHookTool;
    /** The live status of one declared MCP server; undefined while none is recorded for it. */
    readonly serverStatus: (
      plugin: string,
      server: string,
    ) => FidePluginMcpServerStatus | undefined;
    readonly setSyncHandler: (handler: () => Effect.Effect<void>) => void;
    readonly sync: () => Effect.Effect<void>;
    readonly setDisconnectHandler: (
      handler: (pluginName: string, serverName: string) => Effect.Effect<void>,
    ) => void;
    readonly disconnectServer: (pluginName: string, serverName: string) => Effect.Effect<void>;
  }
>()("t3/fide/plugins/PluginToolCatalog") {
  static readonly layer = Layer.sync(PluginToolCatalog, () => {
    let snapshot: ReadonlyMap<ProjectId, readonly PluginToolSummary[]> = new Map();
    let runtime: PluginRuntimeSnapshot = emptyRuntimeSnapshot;
    let retryHandler: (pluginName?: string) => Effect.Effect<void> = () => Effect.void;
    let readViewHandler: ReadView | undefined;
    let callToolHandler: CallTool | undefined;
    let callHookToolHandler: CallHookTool | undefined;
    let syncHandler: () => Effect.Effect<void> = () => Effect.void;
    let disconnectHandler: (pluginName: string, serverName: string) => Effect.Effect<void> = () =>
      Effect.void;
    return PluginToolCatalog.of({
      update: (byProject) => {
        snapshot = byProject;
      },
      forProject: (projectId) => snapshot.get(projectId) ?? [],
      updateRuntime: (next) => {
        runtime = next;
      },
      runtimeFor: (plugin) => {
        if (Result.isFailure(plugin.definition)) {
          return { mcpServers: [], problems: [] };
        }
        const declared = plugin.definition.success.mcpServers;
        if (plugin.enabledProjectIds.length === 0) {
          return {
            mcpServers: declared.map((server) => {
              const oauth = runtime.oauthByServer.get(`${plugin.name}/${server.name}`);
              return {
                name: server.name,
                status: "off" as const,
                ...(oauth === undefined ? {} : { oauth }),
              };
            }),
            problems: [],
          };
        }
        return {
          mcpServers: declared.map((server) => {
            const key = `${plugin.name}/${server.name}`;
            const existing = runtime.servers.get(key);
            if (existing !== undefined) return existing;
            const oauth = runtime.oauthByServer.get(key);
            return {
              name: server.name,
              status: "connecting" as const,
              ...(oauth === undefined ? {} : { oauth }),
            };
          }),
          problems: runtime.problems.get(plugin.name) ?? [],
        };
      },
      failuresForProject: (projectId) => runtime.failuresByProject.get(projectId) ?? [],
      authNoticesForProject: (projectId) => runtime.authNoticesByProject.get(projectId) ?? [],
      setRetryHandler: (handler) => {
        retryHandler = handler;
      },
      retry: Effect.fn("PluginToolCatalog.retry")(function* (pluginName?: string) {
        return yield* retryHandler(pluginName);
      }),
      setReadViewHandler: (handler) => {
        readViewHandler = handler;
      },
      readView: Effect.fn("PluginToolCatalog.readView")(
        (plugin: string, server: string, uri: string) =>
          readViewHandler
            ? readViewHandler(plugin, server, uri)
            : Effect.fail(
                new FidePluginError({ message: "Plugin MCP connections are unavailable." }),
              ),
      ),
      setCallToolHandler: (handler) => {
        callToolHandler = handler;
      },
      callTool: Effect.fn("PluginToolCatalog.callTool")(
        function* (plugin, toolName, args, viewServer) {
          if (callToolHandler === undefined) {
            return yield* new FidePluginError({
              message: "Plugin MCP connections are unavailable.",
            });
          }
          return yield* callToolHandler(plugin, toolName, args, viewServer);
        },
      ),
      setCallHookToolHandler: (handler) => {
        callHookToolHandler = handler;
      },
      callHookTool: Effect.fn("PluginToolCatalog.callHookTool")(function* (call) {
        if (callHookToolHandler === undefined) {
          return yield* new FidePluginError({ message: "Plugin MCP connections are unavailable." });
        }
        return yield* callHookToolHandler(call);
      }),
      serverStatus: (plugin, server) => runtime.servers.get(`${plugin}/${server}`),
      setSyncHandler: (handler) => {
        syncHandler = handler;
      },
      sync: Effect.fn("PluginToolCatalog.sync")(function* () {
        return yield* syncHandler();
      }),
      setDisconnectHandler: (handler) => {
        disconnectHandler = handler;
      },
      disconnectServer: Effect.fn("PluginToolCatalog.disconnectServer")(function* (
        pluginName: string,
        serverName: string,
      ) {
        return yield* disconnectHandler(pluginName, serverName);
      }),
    });
  });
}
