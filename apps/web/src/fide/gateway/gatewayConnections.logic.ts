import { msg, mSource } from "gt-react";
import type {
  GatewayConnectionApp,
  GatewayEventScope,
  GatewayMcpConnection,
  GatewayResourceAccount,
  GatewayResourceApp,
  GatewayRunTarget,
  GatewayToolMode,
  GatewayToolScope,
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
    label: msg("Optimized"),
    description: msg(
      "Adapts tool layout to your agent for automatic discovery and low context use.",
    ),
  },
  {
    value: "per-app",
    label: msg("One tool per app"),
    description: msg("Exposes one top-level tool for each connected app, plus search and execute."),
  },
  {
    value: "all-tools",
    label: msg("All tools"),
    description: msg(
      "Exposes every app tool directly. Best for small, scoped connections or plugin views.",
    ),
  },
  {
    value: "legacy",
    label: msg("Legacy"),
    description: msg("Hides app tools behind generic search, call, and execute tools."),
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

export function formatToolModeLabel(
  mode: GatewayToolMode | undefined,
  resolve: typeof mSource = mSource,
): string {
  const effective = mode ?? DEFAULT_TOOL_MODE;
  return resolve(
    TOOL_MODE_OPTIONS.find((option) => option.value === effective)?.label ?? effective,
  );
}

export function formatToolScopeSummary(
  scope: GatewayToolScope,
  resolve: typeof mSource = mSource,
): string {
  switch (scope.kind) {
    case "all":
      return resolve(msg("All tools"));
    case "readOnly":
      return resolve(msg("Read-only tools"));
    case "selected":
      if (scope.names.length === 0) return resolve(msg("No tools selected"));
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

function buildAppTargetLabel(
  appEntry: GatewayResourceApp,
  resolve: typeof mSource = mSource,
): string {
  if (appEntry.appLinks.length > 0) {
    const names = appEntry.appLinks.map((link) => link.label || link.provider).join(", ");
    return resolve(msg`App account (${{ names }})`);
  }
  const hasAnyAccountReq =
    Object.keys(appEntry.app.requirements.accounts).length > 0 ||
    (appEntry.app.accounts?.declared.length ?? 0) > 0;
  return hasAnyAccountReq
    ? resolve(msg("App account"))
    : resolve(msg("App account (no credentials required)"));
}

/**
 * Derives valid `runsAs` choices for an app matching Executor's server-side validation:
 * - Apps using `accounts.declared` allow `{ kind: "app" }` alongside matching `user`-scoped accounts.
 * - Legacy requirement apps with `scope === "user"` require `{ kind: "account", id }`; otherwise only `{ kind: "app" }`.
 */
export function buildAppRunTargetOptions(
  appEntry: GatewayResourceApp,
  accounts: readonly GatewayResourceAccount[],
  resolve: typeof mSource = mSource,
): AppRunTargetOptions {
  const declared = appEntry.app.accounts?.declared;
  const hasDeclared = declared !== undefined && declared.length > 0;

  const userProviders = new Map<string, string>();
  if (hasDeclared) {
    for (const item of declared) {
      if (item.scope === "user") {
        userProviders.set(item.provider, item.definition.name);
      }
    }
  } else {
    for (const requirement of Object.values(appEntry.app.requirements.accounts)) {
      if (requirement.scope === "user") {
        userProviders.set(requirement.provider, requirement.definition.name);
      }
    }
  }

  const linkedSet = new Set(appEntry.linkedAccounts);
  const personalAccounts: PersonalAccountChoice[] = accounts
    .filter((entry) => userProviders.has(entry.account.provider))
    .map((entry) => ({
      id: entry.account.id,
      label: entry.account.label || entry.provider.definition.name,
      providerId: entry.account.provider,
      providerName: entry.provider.definition.name,
      linked: linkedSet.has(entry.account.id),
    }))
    .toSorted((a, b) => Number(b.linked) - Number(a.linked) || a.label.localeCompare(b.label));

  const hasAppDeclared = hasDeclared && declared.some((item) => item.scope === "app");
  const allowAppTarget = userProviders.size === 0 || (hasDeclared && hasAppDeclared);
  const requiresPersonalAccount = !allowAppTarget;

  const missingProviderNames =
    requiresPersonalAccount && personalAccounts.length === 0 ? [...userProviders.values()] : [];

  return {
    allowAppTarget,
    appTargetLabel: buildAppTargetLabel(appEntry, resolve),
    personalAccounts,
    requiresPersonalAccount,
    missingProviderNames,
  };
}

export function createDefaultAppDraft(
  appEntry: GatewayResourceApp,
  accounts: readonly GatewayResourceAccount[],
): ConnectionAppDraft {
  const options = buildAppRunTargetOptions(appEntry, accounts);
  let runsAs: readonly GatewayRunTarget[];
  if (options.allowAppTarget) {
    runsAs = [{ kind: "app" }];
  } else if (options.personalAccounts[0]) {
    runsAs = [{ kind: "account", id: options.personalAccounts[0].id }];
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
    formError = "Enter a name for this connection.";
  } else if (trimmedName.length > 80) {
    formError = "Connection name must be 80 characters or fewer.";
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
  resolve: typeof mSource = mSource,
): string {
  if (connection.policy.apps.length === 0) {
    return resolve(msg("No apps selected"));
  }
  return connection.policy.apps
    .map((entry) => {
      const appName = appsById.get(entry.app)?.app.name ?? "Unavailable app";
      const scope = formatToolScopeSummary(entry.tools, resolve);
      return `${appName} (${scope})`;
    })
    .join(" · ");
}
