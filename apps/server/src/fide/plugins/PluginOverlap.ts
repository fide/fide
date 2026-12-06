import {
  activeFidePluginInputs,
  type FidePluginOverlap,
  type ProjectId,
  type ServerSettings,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Effect from "effect/Effect";
import type * as Path from "effect/Path";
import * as Result from "effect/Result";

import { resolveRemoteUrl } from "./PluginOAuth.ts";
import type { InstalledPlugin, PluginError, PluginRecord } from "./PluginRecord.ts";

export function httpEndpoint(value: string): string | undefined {
  const url = URL.parse(value);
  if (url === null || (url.protocol !== "http:" && url.protocol !== "https:")) return undefined;
  return `http:${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

// Match the common package-runner forms without guessing which value an unknown flag consumes.
export function stdioEndpoint(
  command: string,
  args: readonly string[],
  path: Path.Path,
  pluginRoot?: string,
): string | undefined {
  const executable = path.basename(command).replace(/\.(?:exe|cmd)$/, "");
  if (executable === "npx" || executable === "uvx" || executable === "bunx") {
    const first = args.find((arg) => arg !== "-y" && arg !== "--yes" && arg !== "--");
    if (first === undefined || !/^(?:@[\w.-]+\/)?[\w][\w.-]*(?:@[\w.+^~*-]+)?$/.test(first)) {
      return undefined;
    }
    return `stdio:${executable}:${first.replace(/(?!^)@[^@]+$/, "")}`;
  }
  if (args.length > 0) return undefined;
  if (path.isAbsolute(command)) return `stdio:${path.normalize(command)}`;
  if (pluginRoot !== undefined && command.startsWith("./")) {
    return `stdio:${path.resolve(pluginRoot, command)}`;
  }
  // Interpreters and general-purpose launchers use their arguments to select the actual server.
  if (path.basename(command) !== command) return undefined;
  return `stdio:${executable}`;
}

export const pluginMcpEndpoints = Effect.fn("PluginOverlap.pluginMcpEndpoints")(function* (input: {
  readonly plugins: readonly InstalledPlugin[];
  readonly record: PluginRecord["Service"];
  readonly stateDir: string;
  readonly path: Path.Path;
}) {
  const { plugins, record, stateDir, path } = input;
  const endpoints: { endpoint: string; plugin: string; pluginServer: string }[] = [];
  for (const plugin of plugins) {
    if (Result.isFailure(plugin.definition)) continue;
    const definition = plugin.definition.success;
    if (definition.mcpServers.length === 0) continue;
    const inputs = definition.mcpServers.some((server) => server.transport !== "stdio")
      ? activeFidePluginInputs(definition.inputs, yield* record.resolveInputs(plugin.name))
      : {};
    const vars = {
      root: definition.root,
      data: path.join(stateDir, "fide", "plugin-data", plugin.name),
      inputs,
    };
    for (const server of definition.mcpServers) {
      let endpoint: string | undefined;
      if (server.transport === "stdio") {
        endpoint = stdioEndpoint(server.command, server.args, path, definition.root);
      } else {
        const url = resolveRemoteUrl(server, definition, vars);
        if (Result.isSuccess(url)) endpoint = httpEndpoint(url.success);
      }
      if (endpoint === undefined) continue;
      endpoints.push({ endpoint, plugin: plugin.name, pluginServer: server.name });
    }
  }
  return endpoints;
});

export const overlapsForProject = Effect.fn("PluginOverlap.forProject")(function* (input: {
  readonly projectId: ProjectId;
  readonly settings: ServerSettings;
  readonly plugins: Effect.Effect<readonly InstalledPlugin[], PluginError>;
  readonly record: PluginRecord["Service"];
  readonly stateDir: string;
  readonly path: Path.Path;
}) {
  const { projectId, settings, plugins, path } = input;
  const standalone = new Map<string, string[]>();
  for (const [name, server] of Object.entries(
    resolveProjectSettings(settings, projectId).settings.mcpServers,
  )) {
    if (!server.enabled) continue;
    const transport = server.transport;
    const endpoint =
      transport.type === "http"
        ? httpEndpoint(transport.url)
        : stdioEndpoint(transport.command, transport.args, path);
    if (endpoint === undefined) continue;
    const names = standalone.get(endpoint) ?? [];
    names.push(name);
    standalone.set(endpoint, names);
  }
  if (standalone.size === 0) return [];

  const overlaps: FidePluginOverlap[] = [];
  const endpoints = yield* pluginMcpEndpoints({
    ...input,
    plugins: (yield* plugins).filter((plugin) => plugin.enabledProjectIds.includes(projectId)),
  });
  for (const { endpoint, plugin, pluginServer } of endpoints) {
    for (const standaloneServer of standalone.get(endpoint) ?? []) {
      overlaps.push({ plugin, pluginServer, standaloneServer });
    }
  }
  return overlaps;
});
