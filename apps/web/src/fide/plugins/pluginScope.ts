import {
  FIDE_PLUGINS_WS_METHODS,
  type EnvironmentId,
  type EnvironmentMachineKind,
  type FidePluginEntry,
  type FidePluginMcpServerStatus,
  type FidePluginSource,
  type ProjectId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Result from "effect/Result";

import { githubInstallUrl } from "./pluginSource";

// What Settings → Plugins shows for the settings header's environments and project. Plain data in
// and out so the grouping and per-project switches are tested without React or an environment.

export interface ScopeEnvironment {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly machineKind?: EnvironmentMachineKind | undefined;
  readonly fideServer?: boolean | undefined;
  /** Whether plugin requests can run on it now. */
  readonly connected: boolean;
  /** Why it is not connected, in the connection list's words. */
  readonly connectionStatus: string;
}

export type PluginListState =
  | { readonly kind: "loading" }
  | { readonly kind: "loaded"; readonly plugins: readonly FidePluginEntry[] }
  /** The server answered that it has no plugin requests, or does not implement them. */
  | { readonly kind: "unsupported" }
  | { readonly kind: "failed"; readonly message: string };

export type EnvironmentPluginState =
  | { readonly kind: "not-connected"; readonly status: string }
  | PluginListState;

export interface EnvironmentPluginGroup {
  readonly environment: ScopeEnvironment;
  readonly state: EnvironmentPluginState;
}

export const unsupportedPluginsText = ({
  label,
  fideServer,
}: Pick<ScopeEnvironment, "label" | "fideServer">) => {
  if (fideServer === true) return `Update Fide on ${label} to manage plugins.`;
  if (fideServer === false) return "This environment runs T3 Code. Plugins require a Fide server.";
  return `Plugins are unavailable on ${label}.`;
};

/**
 * A failure in words. One with no message names its tag (or error name) instead, so the user and
 * a bug report still see what failed.
 */
export const describeFailure = (error: unknown): string => {
  const fields =
    typeof error === "object" && error !== null
      ? (error as { message?: unknown; _tag?: unknown; name?: unknown })
      : {};
  if (typeof fields.message === "string" && fields.message.trim() !== "") return fields.message;
  const tag = typeof fields._tag === "string" ? fields._tag : fields.name;
  return typeof tag === "string" ? `${tag} (no message)` : String(error);
};

const pluginMethods: ReadonlySet<string> = new Set(Object.values(FIDE_PLUGINS_WS_METHODS));

/**
 * Servers have no capability flags for Fide's RPCs; one that predates a request answers it with a
 * defect naming the unknown tag, which is the only signal there is. The text is Effect's
 * RpcServer's (`Unknown request tag: <tag>`), so the whole defect must match, for one of `methods`.
 */
export const isUnsupportedRpc = (
  cause: Cause.Cause<unknown>,
  methods: ReadonlySet<string>,
): boolean => {
  const defect = Result.getOrUndefined(Cause.findDefect(cause));
  const message = defect instanceof Error ? defect.message : defect;
  const prefix = "Unknown request tag: ";
  return (
    typeof message === "string" &&
    message.startsWith(prefix) &&
    methods.has(message.slice(prefix.length))
  );
};

export const isUnsupportedPluginRpc = (cause: Cause.Cause<unknown>): boolean =>
  isUnsupportedRpc(cause, pluginMethods);

export const listStateFromFailure = (
  cause: Cause.Cause<unknown>,
  message: string,
): PluginListState =>
  isUnsupportedPluginRpc(cause) ? { kind: "unsupported" } : { kind: "failed", message };

const byName = (a: { readonly name: string }, b: { readonly name: string }) =>
  a.name.localeCompare(b.name);

/** One group per environment in scope, in scope order; disconnected ones stay listed. */
export function environmentGroups(
  environments: readonly ScopeEnvironment[],
  lists: ReadonlyMap<EnvironmentId, PluginListState>,
): readonly EnvironmentPluginGroup[] {
  return environments.map((environment): EnvironmentPluginGroup => {
    if (!environment.connected) {
      return {
        environment,
        state: { kind: "not-connected", status: environment.connectionStatus },
      };
    }
    const state = lists.get(environment.environmentId) ?? { kind: "loading" };
    return {
      environment,
      state:
        state.kind === "loaded"
          ? { kind: "loaded", plugins: state.plugins.toSorted(byName) }
          : state,
    };
  });
}

/** Environments a plugin can be installed on: not offline, and not known to predate plugins. */
export const installTargets = (
  groups: readonly EnvironmentPluginGroup[],
): readonly ScopeEnvironment[] =>
  groups.flatMap((group) =>
    group.state.kind === "not-connected" || group.state.kind === "unsupported"
      ? []
      : [group.environment],
  );

/** A project of the picked group on one environment, from the scope's members. */
export interface PluginProjectMember {
  readonly environmentId: EnvironmentId;
  readonly id: ProjectId;
  readonly title: string;
}

/** A new install starts on for the picked project's checkouts on that environment. */
export const defaultProjectIds = (
  members: readonly PluginProjectMember[],
  environmentId: EnvironmentId,
): readonly ProjectId[] =>
  members.filter((member) => member.environmentId === environmentId).map((member) => member.id);

export type ProjectSwitchState = "on" | "off" | "partial";

/** What installing a plugin on an environment that lacks it can reuse from one that has it. */
export type MissingInstall =
  | {
      readonly kind: "github";
      readonly url: string;
      readonly source: FidePluginSource;
      readonly fromLabel: string;
    }
  /** A folder on another machine cannot be copied; it has to be installed from a folder here. */
  | { readonly kind: "folder"; readonly fromLabel: string };

export type ProjectPluginRow = {
  readonly kind: "installed";
  readonly environment: ScopeEnvironment;
  readonly entry: FidePluginEntry;
  /** The picked project's checkouts on this environment; one switch covers them all. */
  readonly members: readonly PluginProjectMember[];
  readonly state: ProjectSwitchState;
};

const switchState = (
  entry: FidePluginEntry,
  members: readonly PluginProjectMember[],
): ProjectSwitchState => {
  const on = members.filter((member) => entry.enabledProjectIds.includes(member.id)).length;
  return on === 0 ? "off" : on === members.length ? "on" : "partial";
};

/** The ids whose enablement must change for one switch to read `enabled`. */
export const switchChanges = (row: ProjectPluginRow, enabled: boolean): readonly ProjectId[] =>
  row.members
    .filter((member) => row.entry.enabledProjectIds.includes(member.id) !== enabled)
    .map((member) => member.id);

export type FailedMcpServer = Extract<FidePluginMcpServerStatus, { readonly status: "failed" }>;
export type NeedsAuthMcpServer = Extract<
  FidePluginMcpServerStatus,
  { readonly status: "needs-auth" }
>;
export type ConnectingMcpServer = Extract<
  FidePluginMcpServerStatus,
  { readonly status: "connecting" }
>;

export interface OAuthMcpServerRow {
  readonly name: string;
  readonly state: "signed-out" | "connected" | "needs-auth";
  readonly hasGrant: boolean;
  readonly problem?: string;
}

export const pluginServerFailures = (entry: FidePluginEntry): readonly FailedMcpServer[] =>
  (entry.runtime?.mcpServers ?? []).filter(
    (server): server is FailedMcpServer => server.status === "failed",
  );

export const pluginNeedsAuthServers = (entry: FidePluginEntry): readonly NeedsAuthMcpServer[] =>
  (entry.runtime?.mcpServers ?? []).filter(
    (server): server is NeedsAuthMcpServer => server.status === "needs-auth",
  );

export const pluginConnectingServers = (entry: FidePluginEntry): readonly ConnectingMcpServer[] =>
  (entry.runtime?.mcpServers ?? []).filter(
    (server): server is ConnectingMcpServer => server.status === "connecting",
  );

/** Remote MCP servers on a plugin that participate in OAuth (signed in, needs auth, or declared auth). */
export const pluginOAuthServers = (entry: FidePluginEntry): readonly OAuthMcpServerRow[] =>
  (entry.runtime?.mcpServers ?? []).flatMap((server): readonly OAuthMcpServerRow[] => {
    if (server.status === "needs-auth") {
      return [
        {
          name: server.name,
          state: "needs-auth",
          hasGrant: server.hasGrant === true,
          problem: server.problem,
        },
      ];
    }
    if (server.oauth === undefined) return [];
    return [
      {
        name: server.name,
        state: server.oauth,
        hasGrant: server.oauth !== "signed-out",
      },
    ];
  });

export const pluginRuntimeProblems = (entry: FidePluginEntry): readonly string[] =>
  entry.runtime?.problems ?? [];

export const pluginHasRuntimeIssues = (entry: FidePluginEntry): boolean =>
  pluginServerFailures(entry).length > 0 || pluginRuntimeProblems(entry).length > 0;

/** Connected environments whose plugin list still has an MCP server connecting. */
export const connectingEnvironmentIds = (
  groups: readonly EnvironmentPluginGroup[],
): readonly EnvironmentId[] =>
  groups.flatMap((group) =>
    group.state.kind === "loaded" &&
    group.state.plugins.some((plugin) => pluginConnectingServers(plugin).length > 0)
      ? [group.environment.environmentId]
      : [],
  );

/** Formats declared MCP servers with live tool counts or connection state when enabled. */
export const formatMcpServerSummary = (entry: FidePluginEntry): string | null => {
  if (entry.definition.status !== "ok" || entry.definition.mcpServers.length === 0) return null;
  const runtimeByName = new Map(
    (entry.runtime?.mcpServers ?? []).map((server) => [server.name, server] as const),
  );
  const formatted = entry.definition.mcpServers.map((server) => {
    const live = runtimeByName.get(server.name);
    if (live === undefined || live.status === "off") return server.name;
    switch (live.status) {
      case "connecting":
        return `${server.name} (connecting…)`;
      case "connected":
        return `${server.name} (${live.toolCount} ${live.toolCount === 1 ? "tool" : "tools"})`;
      case "needs-auth":
        return live.hasGrant
          ? `${server.name} (reconnect required)`
          : `${server.name} (sign in required)`;
      case "failed":
        return `${server.name} (failed)`;
    }
  });
  return `MCP servers: ${formatted.join(", ")}`;
};

export type PluginOverviewStatus =
  | { readonly kind: "failed"; readonly label: string }
  | { readonly kind: "unavailable"; readonly label: string }
  | { readonly kind: "needs-auth"; readonly label: string }
  | { readonly kind: "connecting"; readonly label: string }
  | { readonly kind: "on"; readonly label: string }
  | { readonly kind: "off"; readonly label: string };

export interface PluginOverviewItem {
  readonly name: string;
  readonly entry: FidePluginEntry;
  readonly installedEnvironments: readonly {
    readonly environment: ScopeEnvironment;
    readonly entry: FidePluginEntry;
  }[];
  readonly status: PluginOverviewStatus;
}

export interface PluginOverview {
  readonly items: readonly PluginOverviewItem[];
  readonly loadedEnvironments: readonly ScopeEnvironment[];
  readonly pendingEnvironments: readonly EnvironmentPluginGroup[];
}

export interface PluginDetailInstalledEnvironment {
  readonly environment: ScopeEnvironment;
  readonly entry: FidePluginEntry;
  /** Non-empty when a project/checkout is selected in the scope header. */
  readonly projectRow?: Extract<ProjectPluginRow, { readonly kind: "installed" }>;
}

export interface PluginDetailMissingEnvironment {
  readonly environment: ScopeEnvironment;
  readonly install: MissingInstall;
}

export interface PluginDetailView {
  readonly name: string;
  readonly entry: FidePluginEntry | null;
  readonly installed: readonly PluginDetailInstalledEnvironment[];
  readonly missing: readonly PluginDetailMissingEnvironment[];
  readonly pending: readonly EnvironmentPluginGroup[];
}

const pluralCount = (count: number, singular: string) =>
  `${count} ${count === 1 ? singular : `${singular}s`}`;

const donorInstallFor = (
  installed: readonly { readonly environment: ScopeEnvironment; readonly entry: FidePluginEntry }[],
): MissingInstall | null => {
  const first = installed[0];
  if (first === undefined) return null;
  const donor = installed.find(({ entry }) => entry.source !== undefined) ?? first;
  return donor.entry.source === undefined
    ? { kind: "folder", fromLabel: donor.environment.label }
    : {
        kind: "github",
        url: githubInstallUrl(donor.entry.source),
        source: donor.entry.source,
        fromLabel: donor.environment.label,
      };
};

const summarizeOverviewStatus = (
  installed: readonly { readonly environment: ScopeEnvironment; readonly entry: FidePluginEntry }[],
  members: readonly PluginProjectMember[],
): PluginOverviewStatus => {
  const failureCount = installed.reduce(
    (sum, { entry }) => sum + pluginServerFailures(entry).length,
    0,
  );
  if (failureCount > 0) {
    return {
      kind: "failed",
      label: failureCount === 1 ? "Server failed" : `${failureCount} servers failed`,
    };
  }
  if (installed.some(({ entry }) => entry.definition.status === "unavailable")) {
    return { kind: "unavailable", label: "Unavailable" };
  }
  const needsAuth = installed.flatMap(({ entry }) => pluginNeedsAuthServers(entry));
  if (needsAuth.length > 0) {
    return {
      kind: "needs-auth",
      label: needsAuth.some((server) => server.hasGrant)
        ? "Reconnect required"
        : "Sign in required",
    };
  }
  if (installed.some(({ entry }) => pluginConnectingServers(entry).length > 0)) {
    return { kind: "connecting", label: "Connecting…" };
  }
  if (members.length > 0) {
    const states = installed.map(({ environment, entry }) => {
      const own = members.filter((member) => member.environmentId === environment.environmentId);
      return switchState(entry, own);
    });
    const onCount = states.filter((state) => state === "on").length;
    const partialCount = states.filter((state) => state === "partial").length;
    if (onCount > 0 && onCount === states.length) return { kind: "on", label: "On" };
    if (onCount > 0 || partialCount > 0) return { kind: "on", label: "Partial" };
    return { kind: "off", label: "Off" };
  }
  const enabledProjectCount = installed.reduce(
    (sum, { entry }) => sum + entry.enabledProjectIds.length,
    0,
  );
  return enabledProjectCount > 0
    ? { kind: "on", label: `On in ${pluralCount(enabledProjectCount, "project")}` }
    : { kind: "off", label: "Off" };
};

/**
 * Aggregated plugin list for the Settings → Plugins overview screen ("Choose a plugin to manage…").
 * Respects the active project and environment scope.
 */
export function pluginOverview(
  groups: readonly EnvironmentPluginGroup[],
  members: readonly PluginProjectMember[],
): PluginOverview {
  const scoped =
    members.length > 0
      ? groups.filter((group) =>
          members.some((member) => member.environmentId === group.environment.environmentId),
        )
      : groups;
  const loaded = scoped.flatMap((group) =>
    group.state.kind === "loaded"
      ? [{ environment: group.environment, plugins: group.state.plugins }]
      : [],
  );
  const names = [
    ...new Set(loaded.flatMap(({ plugins }) => plugins.map((plugin) => plugin.name))),
  ].toSorted((a, b) => a.localeCompare(b));
  const items = names.flatMap((name): PluginOverviewItem[] => {
    const installedEnvironments = loaded.flatMap(({ environment, plugins }) => {
      const match = plugins.find((plugin) => plugin.name === name);
      return match === undefined ? [] : [{ environment, entry: match }];
    });
    const first = installedEnvironments[0];
    if (first === undefined) return [];
    return [
      {
        name,
        entry: first.entry,
        installedEnvironments,
        status: summarizeOverviewStatus(installedEnvironments, members),
      },
    ];
  });
  return {
    items,
    loadedEnvironments: loaded.map(({ environment }) => environment),
    pendingEnvironments: scoped.filter((group) => group.state.kind !== "loaded"),
  };
}

/**
 * Detail view data for one selected plugin across the environments in scope.
 * Uses `allGroups` as a donor fallback when the plugin is installed on another environment outside
 * the currently selected scope so the detail page can offer a one-click install.
 */
export function pluginDetailView(
  groups: readonly EnvironmentPluginGroup[],
  name: string,
  members: readonly PluginProjectMember[],
  allGroups: readonly EnvironmentPluginGroup[] = groups,
): PluginDetailView {
  const scoped =
    members.length > 0
      ? groups.filter((group) =>
          members.some((member) => member.environmentId === group.environment.environmentId),
        )
      : groups;
  const loaded = scoped.flatMap((group) =>
    group.state.kind === "loaded"
      ? [{ environment: group.environment, plugins: group.state.plugins }]
      : [],
  );
  const allInstalled = allGroups.flatMap((group) => {
    if (group.state.kind !== "loaded") return [];
    const match = group.state.plugins.find((plugin) => plugin.name === name);
    return match === undefined ? [] : [{ environment: group.environment, entry: match }];
  });
  const installed: PluginDetailInstalledEnvironment[] = [];
  const missingEnvs: ScopeEnvironment[] = [];
  for (const { environment, plugins } of loaded) {
    const match = plugins.find((plugin) => plugin.name === name);
    if (match === undefined) {
      missingEnvs.push(environment);
      continue;
    }
    if (members.length > 0) {
      const own = members.filter((member) => member.environmentId === environment.environmentId);
      installed.push({
        environment,
        entry: match,
        projectRow: {
          kind: "installed",
          environment,
          entry: match,
          members: own,
          state: switchState(match, own),
        },
      });
    } else {
      installed.push({ environment, entry: match });
    }
  }
  const donorInstall = donorInstallFor(installed.length > 0 ? installed : allInstalled);
  const missing: PluginDetailMissingEnvironment[] =
    donorInstall === null
      ? []
      : missingEnvs.map((environment) => ({ environment, install: donorInstall }));
  return {
    name,
    entry: installed[0]?.entry ?? allInstalled[0]?.entry ?? null,
    installed,
    missing,
    pending: scoped.filter((group) => group.state.kind !== "loaded"),
  };
}
