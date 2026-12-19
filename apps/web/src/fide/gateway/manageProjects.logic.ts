import { ProjectId, type ServerSettings, type ServerSettingsPatch } from "@t3tools/contracts";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";

type Config = Pick<ServerSettings, "mcpServers" | "projectSettingsOverrides">;
export type Assignment = "all" | readonly ProjectId[];

// T3 shares credentials by server name and URL across this environment.
// The connection's editable display name cannot identify an assignment.
export function connectionServerName(workspace: string, connection: string) {
  const key = new TextEncoder().encode(JSON.stringify([workspace, connection]));
  return "fide-" + bytesToHex(sha256(key).slice(0, 12));
}

export function readAssignment(settings: Config, name: string, url: string): Assignment | null {
  const global = settings.mcpServers[name];
  const projects: ProjectId[] = [];
  const entries = [global];
  for (const [id, entry] of Object.entries(settings.projectSettingsOverrides)) {
    const server = entry.mcpServers?.[name];
    if (!server) continue;
    if (!server.transport) return null;
    entries.push({ enabled: server.enabled, transport: server.transport });
    projects.push(ProjectId.make(id));
  }
  // Leave disabled, customized or mixed configurations to T3's own editor.
  if (global && projects.length) return null;
  for (const server of entries) {
    if (!server) continue;
    const { transport } = server;
    if (
      !server.enabled ||
      transport.type !== "http" ||
      transport.url !== url ||
      transport.headers.length ||
      transport.oauth
    )
      return null;
  }
  return global ? "all" : projects;
}

export function sameAssignment(a: Assignment, b: Assignment) {
  if (a === "all" || b === "all") return a === b;
  return a.length === b.length && a.every((id) => b.includes(id));
}

export function assignmentPatch(
  settings: Config,
  name: string,
  url: string,
  before: Assignment,
  after: Assignment,
): ServerSettingsPatch {
  const server = { enabled: true, transport: { type: "http" as const, url, headers: [] } };
  const oldIds = before === "all" ? [] : before;
  const newIds = after === "all" ? [] : after;
  const changes: NonNullable<ServerSettingsPatch["projectSettingsOverrides"]> = Object.fromEntries(
    [...new Set([...oldIds, ...newIds])]
      .filter((id) => oldIds.includes(id) !== newIds.includes(id))
      .map((id) => {
        const { mcpServers, ...rest } = settings.projectSettingsOverrides[id] ?? {};
        const servers = { ...mcpServers };
        if (newIds.includes(id)) servers[name] = server;
        else delete servers[name];
        const entry = Object.keys(servers).length ? { ...rest, mcpServers: servers } : rest;
        return [id, Object.keys(entry).length ? entry : null];
      }),
  );
  return {
    ...(before !== after && (before === "all" || after === "all")
      ? { mcpServers: { [name]: after === "all" ? server : null } }
      : {}),
    ...(Object.keys(changes).length ? { projectSettingsOverrides: changes } : {}),
  };
}
