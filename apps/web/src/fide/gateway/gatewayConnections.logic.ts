import type {
  GatewayConnectionApp,
  GatewayEventScope,
  GatewayMcpConnection,
  GatewayResourceAccount,
  GatewayResourceApp,
  GatewayRunTarget,
  GatewayToolMode,
  GatewayToolScope,
  GatewayToolSummary,
} from "./gatewaySchemas";

export const DEFAULT_TOOL_MODE: GatewayToolMode = "optimized";

interface GatewayToolModeOption {
  readonly value: GatewayToolMode;
  readonly label: string;
  readonly description: string;
}

export const TOOL_MODE_OPTIONS: readonly GatewayToolModeOption[] = [
  {
    value: "optimized",
    label: "Optimized",
    description: "Automatically adapts to your agent.",
  },
  {
    value: "per-app",
    label: "One tool per app",
    description: "Groups tools under each app.",
  },
  {
    value: "all-tools",
    label: "All tools",
    description: "Lists each allowed tool separately.",
  },
  {
    value: "legacy",
    label: "Legacy",
    description: "Uses shared search, call, and execute tools.",
  },
];

interface PersonalAccountChoice {
  readonly id: string;
  readonly label: string;
  readonly providerId: string;
  readonly providerName: string;
  readonly linked: boolean;
}

interface AppRunTargetOptions {
  readonly allowAppTarget: boolean;
  readonly appTargetLabel: string;
  readonly personalAccounts: readonly PersonalAccountChoice[];
  readonly requiresPersonalAccount: boolean;
  readonly missingProviderNames: readonly string[];
}

export interface ConnectionAppDraft {
  readonly appId: string;
  readonly runsAs: readonly GatewayRunTarget[];
  readonly tools: GatewayToolScope;
  readonly events?: GatewayEventScope;
}

export interface ConnectionFormDraft {
  readonly name: string;
  readonly toolMode: GatewayToolMode;
  readonly apps: readonly ConnectionAppDraft[];
}

interface ConnectionValidationResult {
  readonly valid: boolean;
  readonly formError?: string;
  readonly appIssues: ReadonlyMap<string, string>;
}

export function enabledToolNames(items: readonly GatewayToolSummary[], scope: GatewayToolScope) {
  if (scope.kind === "selected") return new Set(scope.names);
  return new Set(
    items.filter((tool) => scope.kind === "all" || tool.readOnly === true).map((tool) => tool.name),
  );
}

export const toolFilters = ["All", "Read", "Write", "Selected"] as const;
export type ToolFilter = (typeof toolFilters)[number];

export function filterConnectionTools(
  items: readonly GatewayToolSummary[],
  enabled: ReadonlySet<string>,
  filter: ToolFilter,
  search: string,
) {
  const query = search.trim().toLowerCase();
  const counts = { All: items.length, Read: 0, Write: 0, Selected: 0 };
  const tools = items.filter((tool) => {
    const kind = tool.readOnly === true ? "Read" : "Write";
    const selected = enabled.has(tool.name);
    counts[kind]++;
    if (selected) counts.Selected++;
    if (filter !== "All" && (filter === "Selected" ? !selected : kind !== filter)) return false;
    return (
      !query ||
      tool.name.toLowerCase().includes(query) ||
      tool.title?.toLowerCase().includes(query) ||
      tool.description.toLowerCase().includes(query)
    );
  });
  return { tools, counts };
}

export function changeToolSelection(
  enabled: ReadonlySet<string>,
  name: string,
  checked: boolean,
): GatewayToolScope {
  const next = new Set(enabled);
  if (checked) next.add(name);
  else next.delete(name);
  return { kind: "selected", names: [...next] };
}

export function formatToolScopeSummary(scope: GatewayToolScope): string {
  switch (scope.kind) {
    case "all":
      return "All tools";
    case "readOnly":
      return "Read-only tools";
    case "selected":
      if (scope.names.length === 0) return "No tools selected";
      return scope.names.length === 1 ? "1 tool" : `${scope.names.length} tools`;
  }
}

export function runTargetKey(target: GatewayRunTarget): string {
  return target.kind === "app" ? "app" : `account:${target.id}`;
}

export function generateConnectionId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
    return `conn_${hex}`;
  }
  const random = Math.random().toString(36).slice(2, 12);
  return `conn_${Date.now().toString(36)}_${random}`;
}

function buildAppTargetLabel(appEntry: GatewayResourceApp): string {
  if (appEntry.appLinks.length > 0) {
    const names = appEntry.appLinks.map((link) => link.label || link.provider).join(", ");
    return names;
  }
  const hasAnyAccountReq =
    Object.keys(appEntry.app.requirements.accounts).length > 0 ||
    (appEntry.app.accounts?.declared.length ?? 0) > 0;
  return hasAnyAccountReq ? "App account" : "No account needed";
}

/**
 * Matches Executor's connection rules: `{ kind: "app" }` is allowed for declared-account apps,
 * apps with no user requirements, or when all user requirements are `"many"` and required shared
 * slots are linked; shared-only accounts are omitted from personal choices.
 */
export function buildAppRunTargetOptions(
  appEntry: GatewayResourceApp,
  accounts: readonly GatewayResourceAccount[],
): AppRunTargetOptions {
  const declared = appEntry.app.accounts?.declared;
  const hasDeclared = declared !== undefined && declared.length > 0;

  const userProviders = new Map<string, string>();
  let runsOnSharedAccounts = false;
  if (hasDeclared) {
    for (const item of declared) {
      if (item.scope === "user") {
        userProviders.set(item.provider, item.definition.name);
      }
    }
  } else {
    const entries = Object.entries(appEntry.app.requirements.accounts);
    const userRequirements = entries.filter(([, requirement]) => requirement.scope === "user");
    for (const [, requirement] of userRequirements) {
      userProviders.set(requirement.provider, requirement.definition.name);
    }
    const sharedSlots = new Set(appEntry.appLinks.map((link) => link.requirement));
    runsOnSharedAccounts =
      userRequirements.length > 0 &&
      userRequirements.every(([, requirement]) => requirement.cardinality === "many") &&
      sharedSlots.size > 0 &&
      entries.every(
        ([slot, requirement]) =>
          requirement.scope === "user" ||
          requirement.cardinality === "many" ||
          sharedSlots.has(slot),
      );
  }

  const linkedSet = new Set(appEntry.linkedAccounts);
  const onlySharedAccountIds = new Set(
    !hasDeclared && runsOnSharedAccounts
      ? appEntry.appLinks.flatMap((link) => (linkedSet.has(link.account) ? [] : [link.account]))
      : [],
  );
  const personalAccounts: PersonalAccountChoice[] = accounts
    .filter(
      (entry) =>
        !onlySharedAccountIds.has(entry.account.id) && userProviders.has(entry.account.provider),
    )
    .map((entry) => ({
      id: entry.account.id,
      label: entry.account.label || entry.provider.definition.name,
      providerId: entry.account.provider,
      providerName: entry.provider.definition.name,
      linked: linkedSet.has(entry.account.id),
    }))
    .toSorted((a, b) => Number(b.linked) - Number(a.linked) || a.label.localeCompare(b.label));

  const allowAppTarget = userProviders.size === 0 || hasDeclared || runsOnSharedAccounts;
  const requiresPersonalAccount = !allowAppTarget;

  const missingProviderNames =
    requiresPersonalAccount && personalAccounts.length === 0 ? [...userProviders.values()] : [];

  return {
    allowAppTarget,
    appTargetLabel: buildAppTargetLabel(appEntry),
    personalAccounts,
    requiresPersonalAccount,
    missingProviderNames,
  };
}

export function connectionAccountLabel(
  options: AppRunTargetOptions,
  targets?: readonly GatewayRunTarget[],
) {
  const choices = new Map<string, string>();
  if (options.allowAppTarget) choices.set("app", options.appTargetLabel);
  for (const account of options.personalAccounts)
    choices.set(`account:${account.id}`, account.label);
  if (!choices.size) return "No connected accounts";
  if (!targets)
    return choices.size === 1 ? [...choices.values()].join("") : `${choices.size} account options`;
  if (!targets.length) return "Choose an account";
  return targets
    .map((target) => choices.get(runTargetKey(target)) ?? "Account unavailable")
    .join(", ");
}

export function createDefaultAppDraft(
  appEntry: GatewayResourceApp,
  accounts: readonly GatewayResourceAccount[],
): ConnectionAppDraft {
  const options = buildAppRunTargetOptions(appEntry, accounts);
  const hasDeclared = (appEntry.app.accounts?.declared.length ?? 0) > 0;
  let runsAs: readonly GatewayRunTarget[];
  if (hasDeclared && options.allowAppTarget) {
    runsAs = [{ kind: "app" }];
  } else if (options.personalAccounts[0]) {
    runsAs = [{ kind: "account", id: options.personalAccounts[0].id }];
  } else if (options.allowAppTarget) {
    runsAs = [{ kind: "app" }];
  } else {
    runsAs = [];
  }

  return {
    appId: appEntry.app.id,
    runsAs,
    tools: { kind: "all" },
  };
}

export function connectionToDraft(connection: GatewayMcpConnection): ConnectionFormDraft {
  return {
    name: connection.name,
    toolMode: connection.toolMode ?? DEFAULT_TOOL_MODE,
    apps: connection.policy.apps.map((item) => ({
      appId: item.app,
      runsAs: [...item.runsAs],
      tools:
        item.tools.kind === "selected"
          ? { kind: "selected", names: [...item.tools.names] }
          : { kind: item.tools.kind },
      ...(item.events === undefined ? {} : { events: item.events }),
    })),
  };
}

export function validateConnectionDraft(
  draft: ConnectionFormDraft,
  usableAppsById: ReadonlyMap<string, GatewayResourceApp>,
  accounts: readonly GatewayResourceAccount[],
): ConnectionValidationResult {
  const trimmedName = draft.name.trim();
  const appIssues = new Map<string, string>();

  for (const appDraft of draft.apps) {
    const appEntry = usableAppsById.get(appDraft.appId);
    if (!appEntry) {
      appIssues.set(appDraft.appId, "This app is no longer accessible. Remove it to save.");
      continue;
    }

    const options = buildAppRunTargetOptions(appEntry, accounts);
    const validAccountIds = new Set(options.personalAccounts.map((account) => account.id));

    if (appDraft.runsAs.length === 0) {
      if (options.missingProviderNames.length > 0) {
        appIssues.set(
          appDraft.appId,
          `Connect a ${options.missingProviderNames.join(" or ")} account in the Accounts tab first.`,
        );
      } else {
        appIssues.set(appDraft.appId, "Choose an account for this app.");
      }
      continue;
    }

    const hasInvalidTarget = appDraft.runsAs.some((target) => {
      if (target.kind === "app") return !options.allowAppTarget;
      return !validAccountIds.has(target.id);
    });
    if (hasInvalidTarget) {
      appIssues.set(
        appDraft.appId,
        "A selected account is no longer available for this app. Choose another.",
      );
      continue;
    }

    if (appDraft.tools.kind === "selected" && appDraft.tools.names.length === 0) {
      appIssues.set(appDraft.appId, "Choose at least one tool.");
    }
  }

  let formError: string | undefined;
  if (trimmedName.length === 0) {
    formError = "Enter a name for this server.";
  } else if (trimmedName.length > 80) {
    formError = "Server name must be 80 characters or fewer.";
  } else if (draft.apps.length === 0) {
    formError = "Select at least one app.";
  }

  return {
    valid: formError === undefined && appIssues.size === 0,
    ...(formError === undefined ? {} : { formError }),
    appIssues,
  };
}

export function buildConnectionAppsPayload(
  apps: readonly ConnectionAppDraft[],
): readonly GatewayConnectionApp[] {
  const result: GatewayConnectionApp[] = [];
  for (const item of apps) {
    const first = item.runsAs[0];
    if (!first) continue;
    const runsAs: [GatewayRunTarget, ...GatewayRunTarget[]] = [first, ...item.runsAs.slice(1)];
    result.push({
      app: item.appId,
      runsAs,
      tools:
        item.tools.kind === "selected"
          ? { kind: "selected", names: [...item.tools.names] }
          : { kind: item.tools.kind },
      ...(item.events === undefined ? {} : { events: item.events }),
    });
  }
  return result;
}

export function summarizeConnectionApps(
  connection: GatewayMcpConnection,
  appsById: ReadonlyMap<string, GatewayResourceApp>,
): string {
  if (connection.policy.apps.length === 0) {
    return "No apps selected";
  }
  return connection.policy.apps
    .map((entry) => {
      const appName = appsById.get(entry.app)?.app.name ?? "Unavailable app";
      const scope = formatToolScopeSummary(entry.tools);
      return `${appName} (${scope})`;
    })
    .join(" · ");
}
