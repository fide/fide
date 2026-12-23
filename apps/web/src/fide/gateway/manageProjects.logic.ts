import { signInsFor } from "./gatewayClients.logic";
import type { GatewayConnectedClient } from "./gatewaySchemas";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import { ConnectionTransientError } from "@t3tools/client-runtime/connection";
import { EnvironmentRpcUnavailableError, isLostTransportCause } from "@t3tools/client-runtime/rpc";
import type { McpServerConfig } from "@t3tools/contracts/agentTools";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { McpGatewayServer } from "@t3tools/contracts/provider";
import type { ServerSettings, ServerSettingsPatch } from "@t3tools/contracts/settings";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";

type Config = Pick<ServerSettings, "mcpServers" | "projectSettingsOverrides">;
export type Assignment = "all" | readonly ProjectId[];

// T3 shares credentials by server name and URL across this environment.
// A null ID distinguishes Full access from every named connection, including one called full.
export function connectionServerName(workspace: string, connection: string | null) {
  const key = new TextEncoder().encode(JSON.stringify([workspace, connection]));
  return "fide-" + bytesToHex(sha256(key).slice(0, 12));
}

export const FULL_ACCESS_NAME = "Full access";

function matchesGateway(transport: McpServerConfig["transport"], url: string) {
  return (
    transport.type === "http" &&
    transport.url === url &&
    !transport.headers.length &&
    !transport.oauth
  );
}

export function matchConnectionServer(
  workspace: string,
  origin: string,
  connections: readonly { id: string; name: string }[],
  name: string,
  config: McpServerConfig,
) {
  if (!matchesGateway(config.transport, origin + "/mcp")) return undefined;
  if (name === connectionServerName(workspace, null)) return { id: null, name: FULL_ACCESS_NAME };
  return connections.find((connection) => name === connectionServerName(workspace, connection.id));
}

export function assignmentStatus(
  assigned: boolean,
  gatewayEnabled: boolean,
  server: McpGatewayServer | undefined,
  checking: boolean,
) {
  if (!assigned) return "Not assigned";
  if (!gatewayEnabled || server?.unavailable === "labs-off") return "Gateway off";
  if (!server) return checking ? "Checking…" : "Status unavailable";
  if (server.unavailable || server.signIn === "unreachable") return "Unavailable";
  if (server.signIn === "signed-in") return "Signed in";
  if (server.signIn === "signed-out") return "Signed out";
  return "Sign-in unavailable";
}

export function readAssignment(settings: Config, name: string, url: string): Assignment | null {
  const result = inspectAssignment(settings, name, url);
  return result === "disabled" ? null : result;
}

export function inspectAssignment(
  settings: Config,
  name: string,
  url: string,
): Assignment | "disabled" | null {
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
  let disabled = 0;
  for (const server of entries) {
    if (!server) continue;
    if (!matchesGateway(server.transport, url)) return null;
    if (!server.enabled) disabled++;
  }
  if (disabled) return disabled === (global ? 1 : projects.length) ? "disabled" : null;
  return global ? "all" : projects;
}

// Capture IDs at deselection. Refreshing the list during a retry could include a new sign-in.
export function removalGrantIds(
  clients: readonly GatewayConnectedClient[],
  environmentId: string,
  connection: string | null,
) {
  return signInsFor(
    clients,
    connection === null ? { kind: "full" } : { kind: "connection", id: connection },
  )
    .filter((client) => client.environment?.id === environmentId)
    .map((client) => client.id);
}

export async function removeProjectAccess(options: {
  name: string;
  url: string;
  before: Assignment;
  current: () => Config | undefined;
  saved: boolean;
  grantIds: readonly string[];
  signOut: () => Promise<void>;
  save: () => Promise<Config>;
  onSaved: () => void;
  revoke: (ids: readonly string[]) => Promise<void>;
}) {
  const { name, url, before, current, saved, grantIds } = options;
  function checkCurrent() {
    const settings = current();
    const assigned = settings && readAssignment(settings, name, url);
    if (!assigned || !sameAssignment(before, assigned)) {
      throw new Error("Assignments changed. Review project access before retrying.");
    }
  }
  checkCurrent();
  if (!saved) {
    await options.signOut();
    checkCurrent();
    const remaining = inspectAssignment(await options.save(), name, url);
    if (!Array.isArray(remaining) || remaining.length !== 0) {
      throw new Error("Project access changed. Review the assignments before removing access.");
    }
    if (grantIds.length) options.onSaved();
  }
  if (grantIds.length) await options.revoke(grantIds);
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

/**
 * One entry per project, with the environments it is assigned on. `isCurrent` marks checkouts in the
 * selected scope, whose projects come first because a row has room to name only one.
 */
export function assignedProjects<
  Group extends {
    projectKey: string;
    displayName: string;
    memberProjects: readonly { id: ProjectId; environmentId: string }[];
  },
>(
  assignments: readonly { environmentId: string; label: string; selection: Assignment }[],
  groups: readonly Group[],
  isCurrent: (environmentId: string, id: ProjectId | "all") => boolean,
) {
  type Member = Group["memberProjects"][number];
  type Entry = {
    key: string;
    name: string;
    project: Member | undefined;
    environments: string[];
    current: boolean;
  };
  const entries = new Map<string, Entry>();
  for (const { environmentId, label, selection } of assignments) {
    for (const id of selection === "all" ? (["all"] as const) : selection) {
      const isMember = (member: Member) =>
        member.environmentId === environmentId && member.id === id;
      const group = groups.find((item) => item.memberProjects.some(isMember));
      const key =
        id === "all" ? "all" : group ? `group:${group.projectKey}` : `${environmentId}:${id}`;
      const entry: Entry = entries.get(key) ?? {
        key,
        name: id === "all" ? "All projects" : (group?.displayName ?? "Unknown project"),
        project: group?.memberProjects.find(isMember),
        environments: [],
        current: false,
      };
      if (!entry.environments.includes(label)) entry.environments.push(label);
      entry.current ||= isCurrent(environmentId, id);
      entries.set(key, entry);
    }
  }
  return [...entries.values()].toSorted(
    (left, right) =>
      Number(right.current) - Number(left.current) ||
      Number(right.key === "all") - Number(left.key === "all") ||
      left.name.localeCompare(right.name),
  );
}

export function filterProjectRows<
  T extends { environmentId: string; selected: boolean; matches: boolean },
>(rows: readonly T[], machine?: string) {
  const visible: T[] = [];
  const outsideSearch: T[] = [];
  const otherEnvironments: T[] = [];
  for (const row of rows) {
    if (machine && row.environmentId !== machine) {
      if (row.selected) otherEnvironments.push(row);
    } else if (row.matches) visible.push(row);
    else if (row.selected) outsideSearch.push(row);
  }
  return { visible, outsideSearch, otherEnvironments };
}

export function setVisibleProjects(
  selection: Assignment,
  visible: readonly ProjectId[],
  projects: ReadonlySet<ProjectId>,
  checked: boolean,
): Assignment {
  if (checked) return selection === "all" ? selection : [...new Set([...selection, ...visible])];
  const removed = new Set(visible);
  return (selection === "all" ? [...projects] : selection).filter((id) => !removed.has(id));
}

export async function saveAssignments<Id>(targets: readonly Id[], save: (id: Id) => Promise<void>) {
  const results = await Promise.allSettled(targets.map(async (id) => save(id)));
  const failed = new Map<Id, string>();
  results.forEach((result, index) => {
    if (result.status === "rejected")
      failed.set(
        targets[index]!,
        result.reason instanceof Error
          ? result.reason.message
          : "Could not save changes. Try again.",
      );
  });
  return failed;
}

const isTransient = Schema.is(
  Schema.Union([EnvironmentRpcUnavailableError, ConnectionTransientError]),
);
export const isSignInInterrupted = (cause: Cause.Cause<unknown>) =>
  isLostTransportCause(cause) || isTransient(Cause.squash(cause));

export async function finishProjectSignIn(options: {
  signal: AbortSignal;
  previouslySaved: boolean;
  check: () => Promise<"signed-in" | "signed-out">;
  authorize: () => Promise<"complete" | "interrupted">;
  onRecovery: () => void;
}) {
  const { signal, check, authorize } = options;
  signal.throwIfAborted();
  if (options.previouslySaved && (await check()) === "signed-in") return;
  // A dropped reply can mean the credential is already stored. Never replay an OAuth callback.
  for (let attempt = 0; attempt < 2; attempt++) {
    signal.throwIfAborted();
    if ((await authorize()) === "complete") return;
    signal.throwIfAborted();
    options.onRecovery();
    if ((await check()) === "signed-in") return;
  }
  throw new Error("T3 lost its connection during sign-in. Retry when the environment is online.");
}
