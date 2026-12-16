import type { GatewayError } from "./gatewayClient";
import type {
  GatewayAccountScope,
  GatewayApp,
  GatewayAppAccess,
  GatewayAppAudience,
  GatewayCatalogEntry,
  GatewayProviderDefinition,
  GatewayResourceApp,
  GatewayResourceDirectory,
} from "./gatewaySchemas";

export interface GatewayAppAudienceDisplay {
  readonly kind: GatewayAppAudience["kind"];
  readonly label: "Only me" | "Everyone" | "Shared with groups";
  readonly editable: boolean;
}

export type GatewayAppStatusTone = "success" | "warning" | "neutral";

export interface GatewayAppStatus {
  readonly label: "Active" | "Inactive" | "Not active";
  readonly tone: GatewayAppStatusTone;
  readonly active: boolean;
  readonly activatableVersion: string | null;
}

export interface GatewayAppRequirementItem {
  readonly requirement: string;
  readonly scope: GatewayAccountScope;
  readonly providerId: string;
  readonly providerName: string;
  readonly cardinality: "one" | "many";
}

export interface GatewayAppAccountNeed extends GatewayAppRequirementItem {
  readonly definition: GatewayProviderDefinition;
}

export type McpImportValidationResult =
  | { readonly ok: true; readonly name: string; readonly url: string }
  | { readonly ok: false; readonly field: "name" | "url"; readonly message: string };

export function formatGatewayErrorSummary(error: GatewayError): string {
  if (error.kind === "api_error" && error.description) {
    return error.title ? `${error.title}: ${error.description}` : error.description;
  }
  return error.message;
}

/**
 * Maps Executor's native app audience to UI copy. `groups` audiences are always read-only
 * here so the `Only me` / `Everyone` control cannot silently overwrite group sharing.
 */
export function describeAppAudience(audience: GatewayAppAudience): GatewayAppAudienceDisplay {
  switch (audience.kind) {
    case "private":
      return { kind: "private", label: "Only me", editable: true };
    case "everyone":
      return { kind: "everyone", label: "Everyone", editable: true };
    case "groups":
      return { kind: "groups", label: "Shared with groups", editable: false };
  }
}

export function canToggleAppAudience(access: GatewayAppAccess): boolean {
  return access.canManage && access.audience.kind !== "groups";
}

export function parseSimpleAudienceValue(
  value: string,
): { readonly kind: "private" | "everyone" } | null {
  if (value === "private") return { kind: "private" };
  if (value === "everyone") return { kind: "everyone" };
  return null;
}

export function deriveAppStatus(app: GatewayApp): GatewayAppStatus {
  if (app.activeVersion !== null) {
    return {
      label: "Active",
      tone: "success",
      active: true,
      activatableVersion: null,
    };
  }
  if (app.hostDeployment && app.hostDeployment.trim().length > 0) {
    return {
      label: "Inactive",
      tone: "warning",
      active: false,
      activatableVersion: app.hostDeployment,
    };
  }
  return {
    label: "Not active",
    tone: "neutral",
    active: false,
    activatableVersion: null,
  };
}

/**
 * Extracts account requirements across both Executor app formats:
 * `accounts.declared` for `apps 2+` apps, and `requirements.accounts` for legacy apps.
 */
export function extractAppAccountNeeds(app: GatewayApp): readonly GatewayAppAccountNeed[] {
  const needs: GatewayAppAccountNeed[] =
    app.accounts !== undefined
      ? app.accounts.declared.map((declared) => ({
          requirement: declared.name,
          scope: declared.scope,
          providerId: declared.provider,
          providerName: declared.definition.name,
          cardinality: "one" as const,
          definition: declared.definition,
        }))
      : Object.entries(app.requirements.accounts).map(([requirement, req]) => ({
          requirement,
          scope: (req.scope ?? "user") as GatewayAccountScope,
          providerId: req.provider,
          providerName: req.definition.name,
          cardinality: req.cardinality,
          definition: req.definition,
        }));

  return needs.toSorted(
    (left, right) =>
      left.scope.localeCompare(right.scope) ||
      left.providerName.localeCompare(right.providerName) ||
      left.requirement.localeCompare(right.requirement),
  );
}

export function listAppAccountRequirements(app: GatewayApp): readonly GatewayAppRequirementItem[] {
  return extractAppAccountNeeds(app).map(
    ({ requirement, scope, providerId, providerName, cardinality }) => ({
      requirement,
      scope,
      providerId,
      providerName,
      cardinality,
    }),
  );
}

export function describeAppSource(app: GatewayApp): string | null {
  if (app.copiedFrom) {
    return app.copiedFrom.name !== app.name
      ? `Catalog · ${app.copiedFrom.name}`
      : "Catalog";
  }
  const providers = [
    ...new Set(listAppAccountRequirements(app).map((req) => req.providerName)),
  ];
  if (providers.length > 0) {
    return providers.join(", ");
  }
  if (app.repository) {
    return "Custom app";
  }
  return null;
}

/** Merges `available` (`canUse`) and `managed` (`canManage`) resource directory views without duplicates. */
export function mergeResourceDirectories(
  available: GatewayResourceDirectory,
  managed: GatewayResourceDirectory,
): GatewayResourceDirectory {
  const appIds = new Set(available.apps.map((entry) => entry.app.id));
  const apps = [...available.apps];
  for (const entry of managed.apps) {
    if (!appIds.has(entry.app.id)) {
      appIds.add(entry.app.id);
      apps.push(entry);
    }
  }

  const accountIds = new Set(available.accounts.map((entry) => entry.account.id));
  const accounts = [...available.accounts];
  for (const entry of managed.accounts) {
    if (!accountIds.has(entry.account.id)) {
      accountIds.add(entry.account.id);
      accounts.push(entry);
    }
  }

  return {
    pendingApp: available.pendingApp || managed.pendingApp,
    apps,
    accounts,
  };
}

export function summarizeBoundAccounts(entry: GatewayResourceApp): {
  readonly summary: string | null;
  readonly hasAppScopeControls: boolean;
  readonly missingAppRequirements: number;
} {
  const requirements = listAppAccountRequirements(entry.app);
  const appReqs = requirements.filter((req) => req.scope === "app");
  const linkedReqNames = new Set(entry.appLinks.map((link) => link.requirement));
  const missingAppRequirements = appReqs.filter(
    (req) => !linkedReqNames.has(req.requirement),
  ).length;

  const parts: string[] = [];
  if (entry.appLinks.length > 0) {
    const labels = entry.appLinks.map((link) => {
      const display = link.label || link.provider;
      return link.requirement ? `${display} (${link.requirement})` : display;
    });
    parts.push(`Bound: ${labels.join(", ")}`);
  } else if (appReqs.length > 0) {
    parts.push("No shared account bound");
  }

  if (entry.linkedAccounts.length > 0) {
    parts.push(
      entry.linkedAccounts.length === 1
        ? "1 personal account linked"
        : `${entry.linkedAccounts.length} personal accounts linked`,
    );
  }

  return {
    summary: parts.length > 0 ? parts.join(" · ") : null,
    hasAppScopeControls: appReqs.length > 0 || entry.appLinks.length > 0,
    missingAppRequirements,
  };
}

export function sortGatewayApps(
  apps: readonly GatewayResourceApp[],
): readonly GatewayResourceApp[] {
  return [...apps].toSorted(
    (left, right) =>
      left.app.name.localeCompare(right.app.name) || left.app.id.localeCompare(right.app.id),
  );
}

export function filterCatalogEntries(
  entries: readonly GatewayCatalogEntry[],
  query: string,
): readonly GatewayCatalogEntry[] {
  const needle = query.trim().toLowerCase();
  const filtered = needle
    ? entries.filter((entry) => {
        const haystack = [
          entry.name,
          entry.description,
          entry.category ?? "",
          entry.package,
          entry.id,
        ]
          .join(" ")
          .toLowerCase();
        return haystack.includes(needle);
      })
    : entries;

  return [...filtered].toSorted((left, right) => left.name.localeCompare(right.name));
}

export function validateMcpImportInput(input: {
  readonly name: string;
  readonly url: string;
}): McpImportValidationResult {
  const name = input.name.trim();
  if (!name) {
    return { ok: false, field: "name", message: "Enter a name for this app." };
  }

  const url = input.url.trim();
  if (!url) {
    return { ok: false, field: "url", message: "Enter a remote MCP server URL." };
  }

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return {
      ok: false,
      field: "url",
      message: "Enter a valid URL starting with https:// or http://.",
    };
  }

  if ((parsed.protocol !== "https:" && parsed.protocol !== "http:") || !parsed.hostname) {
    return {
      ok: false,
      field: "url",
      message: "MCP server URL must use https:// or http://.",
    };
  }

  return { ok: true, name, url: parsed.toString() };
}
