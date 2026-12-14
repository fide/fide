import {
  FidePluginError,
  WS_METHODS,
  type FideConnectionDriftStatus,
  type FideManagedConnection,
  type FidePluginConnectionBinding,
  type FidePluginConnectionDependency,
  type FidePluginsBindConnectionInput,
  type FidePluginsCallToolResult,
  type FidePluginsCheckConnectionDriftInput,
  type FidePluginsUnbindConnectionInput,
  type ProjectId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";

import type * as McpClientOAuth from "../../mcp/McpClientOAuth.ts";
import { checkConnectionDrift, type LiveMcpToolSpec } from "./PluginConnectionDrift.ts";
import type {
  PluginConnections,
  StandaloneConnectionOAuthInfo,
} from "./PluginConnections.ts";
import { callStandaloneMcpTool, inspectStandaloneMcpServer } from "./PluginInspect.ts";
import type { InstalledPlugin, PluginRecord } from "./PluginRecord.ts";
import type { PluginProjectContext } from "./PluginRpc.ts";
import type { PluginToolCatalog } from "./PluginToolCatalog.ts";

const problem = (message: string) => new FidePluginError({ message });

export interface PluginConnectionRuntimeDeps {
  readonly record: PluginRecord["Service"];
  readonly connections?: PluginConnections["Service"] | undefined;
  readonly projectContext: Partial<
    Pick<PluginProjectContext, "settings" | "hostEnv" | "spawner" | "httpClient">
  >;
  readonly catalog?: PluginToolCatalog["Service"] | undefined;
  readonly mcpOAuth?: McpClientOAuth.McpClientOAuth["Service"] | undefined;
}

export const reconcileLiveConnections = Effect.fn("PluginConnectionRpc.reconcileLiveConnections")(
  function* (deps: PluginConnectionRuntimeDeps) {
    if (!deps.connections) return { plugins: [] as ReadonlyArray<InstalledPlugin>, connections: [] as ReadonlyArray<FideManagedConnection> };
    const plugins = yield* deps.record.list().pipe(Effect.mapError((e) => problem(e.message)));
    const settings = deps.projectContext.settings
      ? yield* deps.projectContext.settings.getSettings.pipe(
          Effect.mapError((cause) => problem(`Could not read server settings (${cause.message}).`)),
        )
      : null;
    const standaloneServers = settings?.mcpServers ?? {};
    const standaloneOAuth: Record<string, StandaloneConnectionOAuthInfo> = {};
    if (deps.mcpOAuth) {
      for (const [name, config] of Object.entries(standaloneServers)) {
        if (config.transport.type !== "http") continue;
        const holds = yield* deps.mcpOAuth.holdsToken({ name, transport: config.transport });
        if (holds) {
          standaloneOAuth[name] = { state: "connected" };
        }
      }
    }
    const connections = yield* deps.connections.reconcile({
      standaloneServers,
      plugins,
      standaloneOAuth,
      catalog: deps.catalog,
    });
    return { plugins, connections };
  },
);

const inspectTargetTools = Effect.fn("PluginConnectionRpc.inspectTargetTools")(function* (
  deps: PluginConnectionRuntimeDeps,
  target: FideManagedConnection,
  projectId: ProjectId,
): Effect.fn.Return<ReadonlyArray<LiveMcpToolSpec>, FidePluginError> {
  if (target.ownerKind === "plugin") {
    const ownerPlugin = target.ownerPlugin;
    if (!ownerPlugin) return yield* problem("Bound plugin connection is missing its owner.");
    const plugins = yield* deps.record.list().pipe(Effect.mapError((e) => problem(e.message)));
    const owner = plugins.find((p) => p.name === ownerPlugin);
    if (!owner?.enabledProjectIds.includes(projectId) || Result.isFailure(owner.definition)) {
      return yield* problem(`Enable ${ownerPlugin} for this project in Tools.`);
    }
    const status = deps.catalog?.serverStatus(ownerPlugin, target.serverName);
    if (status?.status === "needs-auth") {
      return yield* problem(`Sign in to ${ownerPlugin}/${target.serverName} in Tools, then retry.`);
    }
    if (status?.status !== "connected") {
      return yield* problem(
        `Check ${ownerPlugin}/${target.serverName} in Tools. It must be connected.`,
      );
    }
    return (status.tools ?? []).map((tool) => ({
      name: tool.name,
      inputSchema: tool.inputSchema,
    }));
  }
  const inspected = yield* inspectStandaloneMcpServer({
    ...deps.projectContext,
    mcpOAuth: deps.mcpOAuth,
    name: target.serverName,
    projectId,
  });
  return inspected.tools.map((tool) => ({
    name: tool.name,
    inputSchema: tool.inputSchema,
  }));
});

export const callBoundConnectionTool = Effect.fn("PluginConnectionRpc.callBoundConnectionTool")(
  function* (
    deps: PluginConnectionRuntimeDeps,
    input: {
      readonly projectId: ProjectId;
      readonly plugin: InstalledPlugin;
      readonly dependency: FidePluginConnectionDependency;
      readonly toolName: string;
      readonly arguments: Readonly<Record<string, unknown>>;
    },
  ): Effect.fn.Return<FidePluginsCallToolResult, FidePluginError> {
    if (!deps.connections) {
      return yield* problem("Connection bindings are unavailable on this environment.");
    }
    const { connections } = yield* reconcileLiveConnections(deps);
    const resolved = yield* deps.connections.resolveBinding({
      projectId: input.projectId,
      plugin: input.plugin.name,
      dependencyId: input.dependency.id,
      liveConnections: connections,
    });
    if (!resolved) {
      return yield* problem(
        `Bind "${input.dependency.id}" for ${input.plugin.name} in Tools (or re-bind if its source changed).`,
      );
    }
    if (!resolved.approvedTools.includes(input.toolName)) {
      return yield* problem(
        `Tool "${input.toolName}" is not approved on binding "${input.dependency.id}".`,
      );
    }
    const liveTools = yield* inspectTargetTools(deps, resolved.connection, input.projectId);
    const drift = checkConnectionDrift(input.dependency, liveTools);
    if (drift.status === "blocked") {
      return yield* problem(`Connection "${input.dependency.id}" drifted: ${drift.summary}`);
    }
    const toolIssue = drift.issues.find((issue) => issue.tool === input.toolName);
    if (toolIssue) {
      return yield* problem(toolIssue.detail);
    }
    if (resolved.connection.ownerKind === "plugin") {
      if (!deps.catalog) return yield* problem("Plugin MCP connections are unavailable.");
      return yield* deps.catalog.callTool(
        resolved.connection.ownerPlugin!,
        input.toolName,
        input.arguments,
        resolved.connection.serverName,
      );
    }
    return yield* callStandaloneMcpTool({
      ...deps.projectContext,
      mcpOAuth: deps.mcpOAuth,
      input: {
        kind: "standalone",
        serverName: resolved.connection.serverName,
        projectId: input.projectId,
        toolName: input.toolName,
        arguments: { ...input.arguments },
      },
    });
  },
);

export function makePluginConnectionRpcHandlers(deps: PluginConnectionRuntimeDeps) {
  return {
    [WS_METHODS.fidePluginsListConnections]: Effect.fn("PluginConnectionRpc.listConnections")(
      function* () {
        if (!deps.connections) {
          return {
            connections: [] as Array<FideManagedConnection>,
            bindings: [] as Array<FidePluginConnectionBinding>,
          };
        }
        const { plugins, connections } = yield* reconcileLiveConnections(deps);
        const liveIds = new Set(connections.map((c) => c.id));
        const bindings = yield* deps.connections.listBindings(plugins, liveIds);
        return { connections: [...connections], bindings: [...bindings] };
      },
    ),
    [WS_METHODS.fidePluginsBindConnection]: Effect.fn("PluginConnectionRpc.bindConnection")(
      function* (input: FidePluginsBindConnectionInput) {
        if (!deps.connections) {
          return yield* problem("Connection bindings are unavailable on this environment.");
        }
        const { plugins, connections } = yield* reconcileLiveConnections(deps);
        const plugin = plugins.find((p) => p.name === input.plugin);
        if (!plugin || Result.isFailure(plugin.definition)) {
          return yield* problem(`Plugin "${input.plugin}" is not available.`);
        }
        const dep = plugin.definition.success.connections?.find(
          (candidate) => candidate.id === input.dependencyId,
        );
        if (!dep) {
          return yield* problem(
            `Plugin "${input.plugin}" does not declare connection dependency "${input.dependencyId}".`,
          );
        }
        if (!connections.some((candidate) => candidate.id === input.connectionId)) {
          return yield* problem(`Connection "${input.connectionId}" was not found.`);
        }
        yield* deps.connections.bind({
          projectId: input.projectId,
          plugin: input.plugin,
          dependencyId: input.dependencyId,
          connectionId: input.connectionId,
          approvedTools: dep.tools.map((tool) => tool.name),
        });
        // Switching accounts or bindings invalidates prior view grants so the user reviews fresh access.
        yield* deps.record.connectionChanged(input.plugin).pipe(Effect.ignore);
        const liveIds = new Set(connections.map((c) => c.id));
        const bindings = yield* deps.connections.listBindings(plugins, liveIds);
        const saved = bindings.find(
          (b) =>
            b.projectId === input.projectId &&
            b.plugin === input.plugin &&
            b.dependencyId === input.dependencyId,
        );
        if (!saved) return yield* problem("Binding could not be read back after saving.");
        return saved;
      },
    ),
    [WS_METHODS.fidePluginsUnbindConnection]: Effect.fn("PluginConnectionRpc.unbindConnection")(
      function* (input: FidePluginsUnbindConnectionInput) {
        if (!deps.connections) {
          return yield* problem("Connection bindings are unavailable on this environment.");
        }
        yield* deps.connections.unbind({
          projectId: input.projectId,
          plugin: input.plugin,
          dependencyId: input.dependencyId,
        });
        yield* deps.record.connectionChanged(input.plugin).pipe(Effect.ignore);
      },
    ),
    [WS_METHODS.fidePluginsCheckConnectionDrift]: Effect.fn(
      "PluginConnectionRpc.checkConnectionDrift",
    )(function* (
      input: FidePluginsCheckConnectionDriftInput,
    ): Effect.fn.Return<FideConnectionDriftStatus, FidePluginError> {
      if (!deps.connections) {
        return {
          status: "unavailable",
          summary: "Connection bindings are unavailable on this environment.",
          issues: [],
        };
      }
      const { plugins, connections } = yield* reconcileLiveConnections(deps);
      const plugin = plugins.find((p) => p.name === input.plugin);
      if (!plugin || Result.isFailure(plugin.definition)) {
        return yield* problem(`Plugin "${input.plugin}" is not available.`);
      }
      const dep = plugin.definition.success.connections?.find(
        (candidate) => candidate.id === input.dependencyId,
      );
      if (!dep) {
        return yield* problem(
          `Plugin "${input.plugin}" does not declare connection dependency "${input.dependencyId}".`,
        );
      }
      const resolved = yield* deps.connections.resolveBinding({
        projectId: input.projectId,
        plugin: input.plugin,
        dependencyId: input.dependencyId,
        liveConnections: connections,
      });
      if (!resolved) {
        return {
          status: "unavailable",
          summary: `Bind "${input.dependencyId}" to a connection in Tools to check tool compatibility.`,
          issues: [],
        };
      }
      const liveTools = yield* inspectTargetTools(deps, resolved.connection, input.projectId).pipe(
        Effect.option,
      );
      if (liveTools._tag === "None") {
        return {
          status: "unavailable",
          summary: `Bound connection "${resolved.connection.serverName}" could not be inspected right now.`,
          issues: [],
        };
      }
      return checkConnectionDrift(dep, liveTools.value);
    }),
  };
}
