import type {
  FidePluginEntry,
  FidePluginMcpServerStatus,
  FidePluginOverlap,
  ProjectId,
} from "@t3tools/contracts";

/** Each standalone MCP server that shares a configured endpoint with plugin servers, as `plugin/server`. */
export function overlapsByServer(overlaps: readonly FidePluginOverlap[]): ReadonlyArray<{
  readonly server: string;
  readonly owners: readonly { readonly plugin: string; readonly label: string }[];
}> {
  const byServer = new Map<string, Array<{ readonly plugin: string; readonly label: string }>>();
  for (const { standaloneServer, plugin, pluginServer } of overlaps) {
    const owners = byServer.get(standaloneServer) ?? [];
    owners.push({ plugin, label: `${plugin}/${pluginServer}` });
    byServer.set(standaloneServer, owners);
  }
  return [...byServer]
    .map(([server, owners]) => ({ server, owners }))
    .toSorted((left, right) => left.server.localeCompare(right.server));
}

export interface PluginProvidedSkill {
  readonly plugin: string;
  readonly name: string;
  readonly description: string;
  readonly enabledProjectCount: number;
}

export interface PluginProvidedMcpServer {
  readonly plugin: string;
  readonly name: string;
  readonly transport: "stdio" | "streamable-http" | "sse";
  readonly runs: string | undefined;
  readonly status: FidePluginMcpServerStatus | undefined;
  /** The plugin's raw MCP tool names turned off, across all its servers. */
  readonly disabledTools: readonly string[] | undefined;
  readonly enabledProjectCount: number;
}

const matchingPlugins = (plugins: readonly FidePluginEntry[], projectId: ProjectId | null) =>
  plugins.filter(
    (entry) =>
      entry.definition.status === "ok" &&
      (projectId === null || entry.enabledProjectIds.includes(projectId)),
  );

/** Read-only list of skills supplied by installed (or project-enabled) plugins. */
export function pluginProvidedSkills(
  plugins: readonly FidePluginEntry[],
  projectId: ProjectId | null,
  query = "",
): ReadonlyArray<PluginProvidedSkill> {
  const needle = query.trim().toLowerCase();
  const rows: PluginProvidedSkill[] = [];
  for (const entry of matchingPlugins(plugins, projectId)) {
    if (entry.definition.status !== "ok") continue;
    for (const skill of entry.definition.skills) {
      if (
        needle.length > 0 &&
        !skill.name.toLowerCase().includes(needle) &&
        !skill.description.toLowerCase().includes(needle) &&
        !entry.name.toLowerCase().includes(needle)
      ) {
        continue;
      }
      rows.push({
        plugin: entry.name,
        name: skill.name,
        description: skill.description,
        enabledProjectCount: entry.enabledProjectIds.length,
      });
    }
  }
  return rows.toSorted(
    (left, right) => left.name.localeCompare(right.name) || left.plugin.localeCompare(right.plugin),
  );
}

/** Read-only list of MCP servers supplied by installed (or project-enabled) plugins. */
export function pluginProvidedMcpServers(
  plugins: readonly FidePluginEntry[],
  projectId: ProjectId | null,
): ReadonlyArray<PluginProvidedMcpServer> {
  const rows: PluginProvidedMcpServer[] = [];
  for (const entry of matchingPlugins(plugins, projectId)) {
    if (entry.definition.status !== "ok") continue;
    for (const server of entry.definition.mcpServers) {
      rows.push({
        plugin: entry.name,
        name: server.name,
        transport: server.transport,
        runs: server.runs,
        status: entry.runtime?.mcpServers.find((candidate) => candidate.name === server.name),
        disabledTools: entry.disabledTools,
        enabledProjectCount: entry.enabledProjectIds.length,
      });
    }
  }
  return rows.toSorted(
    (left, right) => left.name.localeCompare(right.name) || left.plugin.localeCompare(right.plugin),
  );
}
