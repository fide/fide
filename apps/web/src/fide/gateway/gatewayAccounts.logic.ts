import { msg, mSource } from "gt-react";
import { extractAppAccountNeeds } from "./gatewayApps.logic";
import type {
  GatewayAccount,
  GatewayAccountHealth,
  GatewayAccountScope,
  GatewayProvider,
  GatewayProviderAuthMethod,
  GatewayResourceApp,
  GatewayResourceDirectory,
} from "./gatewaySchemas";

interface GatewayAccountAppUsage {
  readonly appId: string;
  readonly appName: string;
  readonly requirement?: string;
}

interface GatewayPersonalAccountItem {
  readonly account: GatewayAccount;
  readonly provider: GatewayProvider;
  readonly health: GatewayAccountHealth | undefined;
  readonly usedByApps: readonly GatewayAccountAppUsage[];
}

interface GatewayAppLinkedAccountItem {
  readonly accountId: string;
  readonly providerId: string;
  readonly providerName: string;
  readonly label: string;
  readonly method: string | undefined;
  readonly account: GatewayAccount | undefined;
  readonly health: GatewayAccountHealth | undefined;
  readonly linkedApps: readonly GatewayAccountAppUsage[];
}

interface ClassifiedGatewayAccounts {
  readonly personal: readonly GatewayPersonalAccountItem[];
  readonly appLinked: readonly GatewayAppLinkedAccountItem[];
}

type GatewayAccountStatusTone = "success" | "warning" | "neutral";

export interface GatewayAccountStatus {
  readonly label: string;
  readonly tone: GatewayAccountStatusTone;
  readonly detail?: string;
}

export interface GatewayConnectTarget {
  readonly key: string;
  readonly appId: string;
  readonly appName: string;
  readonly scope: GatewayAccountScope;
  readonly requirement: string;
  readonly providerId: string;
  readonly providerName: string;
  readonly hasOAuth: boolean;
  readonly hasSecrets: boolean;
}

/**
 * A personal (`user`-scoped) account requirement on an app the caller can manage (`canManage`)
 * but cannot use (`!canUse`). Shown in the Connect account dialog so managers understand why
 * they cannot connect their own account yet instead of seeing the app silently vanish.
 */
export interface GatewayBlockedConnectTarget {
  readonly key: string;
  readonly appId: string;
  readonly appName: string;
  readonly requirement: string;
  readonly providerId: string;
  readonly providerName: string;
}

interface GatewaySecretFieldDescriptor {
  readonly name: string;
  readonly label: string;
  readonly description?: string;
  readonly type: "string" | "number" | "integer" | "boolean";
  readonly required: boolean;
  readonly secret: boolean;
  readonly options?: readonly string[];
}

interface GatewaySecretFieldsSchema {
  readonly fields: readonly GatewaySecretFieldDescriptor[];
}

/**
 * Splits Executor's resource directory into personally owned accounts (`user` scope)
 * and accounts bound to an app for shared workspace use (`appLinks`).
 */
export function classifyGatewayAccounts(
  resources: GatewayResourceDirectory,
): ClassifiedGatewayAccounts {
  const resourceAccountById = new Map(
    resources.accounts.map((entry) => [entry.account.id, entry] as const),
  );
  const appLinkedMap = new Map<
    string,
    {
      accountId: string;
      providerId: string;
      providerName: string;
      label: string;
      method: string | undefined;
      account: GatewayAccount | undefined;
      health: GatewayAccountHealth | undefined;
      linkedApps: GatewayAccountAppUsage[];
    }
  >();

  const userAppUsage = new Map<string, GatewayAccountAppUsage[]>();

  for (const entry of resources.apps) {
    for (const linkedAccountId of entry.linkedAccounts) {
      const list = userAppUsage.get(linkedAccountId) ?? [];
      if (!list.some((usage) => usage.appId === entry.app.id)) {
        list.push({ appId: entry.app.id, appName: entry.app.name });
      }
      userAppUsage.set(linkedAccountId, list);
    }

    for (const appLink of entry.appLinks) {
      const resourceAccount = resourceAccountById.get(appLink.account);
      const existing = appLinkedMap.get(appLink.account);
      const usage: GatewayAccountAppUsage = {
        appId: entry.app.id,
        appName: entry.app.name,
        requirement: appLink.requirement,
      };
      if (existing) {
        if (
          !existing.linkedApps.some(
            (candidate) =>
              candidate.appId === usage.appId && candidate.requirement === usage.requirement,
          )
        ) {
          existing.linkedApps.push(usage);
        }
      } else {
        appLinkedMap.set(appLink.account, {
          accountId: appLink.account,
          providerId: resourceAccount?.provider.id ?? appLink.provider,
          providerName: resourceAccount?.provider.definition.name ?? appLink.provider,
          label: resourceAccount?.account.label || appLink.label || appLink.account,
          method: resourceAccount?.account.method,
          account: resourceAccount?.account,
          health: resourceAccount?.health,
          linkedApps: [usage],
        });
      }
    }
  }

  const personal: GatewayPersonalAccountItem[] = resources.accounts
    .filter((entry) => !appLinkedMap.has(entry.account.id))
    .map((entry) => ({
      account: entry.account,
      provider: entry.provider,
      health: entry.health,
      usedByApps: userAppUsage.get(entry.account.id) ?? [],
    }))
    .toSorted(
      (left, right) =>
        left.provider.definition.name.localeCompare(right.provider.definition.name) ||
        left.account.label.localeCompare(right.account.label),
    );

  const appLinked: GatewayAppLinkedAccountItem[] = [...appLinkedMap.values()].toSorted(
    (left, right) =>
      left.providerName.localeCompare(right.providerName) || left.label.localeCompare(right.label),
  );

  return { personal, appLinked };
}

export function deriveAccountStatus(
  health: GatewayAccountHealth | undefined,
  resolve: typeof mSource = mSource,
): GatewayAccountStatus {
  if (!health) {
    return { label: resolve(msg("Connected")), tone: "neutral" };
  }
  let hasHealthyCheck = false;
  for (const appHealth of health.apps) {
    const check = appHealth.check;
    if (!check) continue;
    if (check.status === "credentials_rejected" || check.status === "forbidden") {
      return {
        label: resolve(msg("Needs attention")),
        tone: "warning",
        ...(check.message ? { detail: check.message } : {}),
      };
    }
    if (check.status === "upstream_unavailable" || check.status === "check_failed") {
      return {
        label: resolve(msg("Needs attention")),
        tone: "warning",
        ...(check.message ? { detail: check.message } : {}),
      };
    }
    if (check.status === "healthy") {
      hasHealthyCheck = true;
    }
  }
  if (hasHealthyCheck) {
    return { label: resolve(msg("Healthy")), tone: "success" };
  }
  return { label: resolve(msg("Connected")), tone: "neutral" };
}

export function formatAccountSubtitle(health: GatewayAccountHealth | undefined): string | null {
  const info = health?.info;
  if (!info) return null;
  if (info.username) return `@${info.username}`;
  if (info.email) return info.email;
  if (info.displayName) return info.displayName;
  return null;
}

/**
 * Collects app account requirements the caller can connect, driven directly by Executor's
 * native `access.canManage` (for `app` scope) and `access.canUse` (for `user` scope).
 */
export function collectConnectTargets(
  apps: readonly GatewayResourceApp[],
): readonly GatewayConnectTarget[] {
  const targets: GatewayConnectTarget[] = [];
  for (const entry of apps) {
    for (const req of extractAppAccountNeeds(entry.app)) {
      const allowed = req.scope === "app" ? entry.access.canManage : entry.access.canUse;
      if (!allowed) continue;
      const authMethods = Object.values(req.definition.auth);
      const hasOAuth = authMethods.some((method) => method.type === "oauth2");
      const hasSecrets = authMethods.some((method) => method.type === "secrets");
      if (!hasOAuth && !hasSecrets) continue;
      targets.push({
        key: `${entry.app.id}:${req.scope}:${req.requirement}`,
        appId: entry.app.id,
        appName: entry.app.name,
        scope: req.scope,
        requirement: req.requirement,
        providerId: req.providerId,
        providerName: req.providerName,
        hasOAuth,
        hasSecrets,
      });
    }
  }
  return targets.toSorted(
    (left, right) =>
      left.appName.localeCompare(right.appName) ||
      left.providerName.localeCompare(right.providerName) ||
      left.scope.localeCompare(right.scope),
  );
}

/**
 * Collects personal (`user`-scoped) account requirements on apps the caller can manage but cannot
 * use yet.
 */
export function collectBlockedConnectTargets(
  apps: readonly GatewayResourceApp[],
): readonly GatewayBlockedConnectTarget[] {
  const blocked: GatewayBlockedConnectTarget[] = [];
  for (const entry of apps) {
    if (!entry.access.canManage || entry.access.canUse) continue;
    for (const req of extractAppAccountNeeds(entry.app)) {
      if (req.scope !== "user") continue;
      const authMethods = Object.values(req.definition.auth);
      const hasOAuth = authMethods.some((method) => method.type === "oauth2");
      const hasSecrets = authMethods.some((method) => method.type === "secrets");
      if (!hasOAuth && !hasSecrets) continue;
      blocked.push({
        key: `${entry.app.id}:${req.scope}:${req.requirement}`,
        appId: entry.app.id,
        appName: entry.app.name,
        requirement: req.requirement,
        providerId: req.providerId,
        providerName: req.providerName,
      });
    }
  }
  return blocked.toSorted(
    (left, right) =>
      left.appName.localeCompare(right.appName) ||
      left.providerName.localeCompare(right.providerName),
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readFieldSpec(raw: unknown): {
  readonly type: "string" | "number" | "integer" | "boolean";
  readonly title?: string;
  readonly description?: string;
  readonly options?: readonly string[];
} | null {
  if (!isRecord(raw)) return null;
  const directType = raw.type;
  if (
    directType === "string" ||
    directType === "number" ||
    directType === "integer" ||
    directType === "boolean"
  ) {
    const title = typeof raw.title === "string" && raw.title.trim() ? raw.title.trim() : undefined;
    const description =
      typeof raw.description === "string" && raw.description.trim()
        ? raw.description.trim()
        : undefined;
    const options = Array.isArray(raw.enum)
      ? raw.enum
          .filter(
            (item): item is string | number | boolean =>
              typeof item === "string" || typeof item === "number" || typeof item === "boolean",
          )
          .map(String)
      : undefined;
    return {
      type: directType,
      ...(title === undefined ? {} : { title }),
      ...(description === undefined ? {} : { description }),
      ...(options && options.length > 0 ? { options } : {}),
    };
  }
  if (Array.isArray(raw.anyOf)) {
    for (const branch of raw.anyOf) {
      if (isRecord(branch) && branch.type !== "null") {
        const parsed = readFieldSpec(branch);
        if (parsed) {
          const title =
            typeof raw.title === "string" && raw.title.trim() ? raw.title.trim() : parsed.title;
          const description =
            typeof raw.description === "string" && raw.description.trim()
              ? raw.description.trim()
              : parsed.description;
          return {
            ...parsed,
            ...(title === undefined ? {} : { title }),
            ...(description === undefined ? {} : { description }),
          };
        }
      }
    }
  }
  return null;
}

function humanizeFieldName(name: string): string {
  return name
    .replaceAll(/[_-]+/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/^\w/, (char) => char.toUpperCase());
}

/** Extracts form field descriptors from a `secrets` auth method's JSON schema. */
export function parseSecretFields(
  method: GatewayProviderAuthMethod,
): GatewaySecretFieldsSchema | null {
  if (method.type !== "secrets") return null;
  const raw = method.fields;
  if (!isRecord(raw) || !isRecord(raw.properties)) return null;
  const requiredSet = new Set(
    Array.isArray(raw.required)
      ? raw.required.filter((entry): entry is string => typeof entry === "string")
      : [],
  );
  const plainSet = new Set(
    Array.isArray(raw.plain)
      ? raw.plain.filter((entry): entry is string => typeof entry === "string")
      : [],
  );
  const fields: GatewaySecretFieldDescriptor[] = [];
  for (const [name, prop] of Object.entries(raw.properties)) {
    const spec = readFieldSpec(prop);
    if (!spec) continue;
    fields.push({
      name,
      label: spec.title ?? humanizeFieldName(name),
      ...(spec.description === undefined ? {} : { description: spec.description }),
      type: spec.type,
      required: requiredSet.has(name),
      secret: spec.type === "string" && !plainSet.has(name) && spec.options === undefined,
      ...(spec.options === undefined ? {} : { options: spec.options }),
    });
  }
  return { fields };
}

export function buildSecretSubmissionFields(
  schema: GatewaySecretFieldsSchema,
  values: Readonly<Record<string, string>>,
): Record<string, string | number | boolean> {
  const result: Record<string, string | number | boolean> = {};
  for (const field of schema.fields) {
    const raw = values[field.name] ?? "";
    if (raw === "" && !field.required) continue;
    if (field.type === "boolean") {
      result[field.name] = raw === "true";
    } else if (field.type === "number" || field.type === "integer") {
      result[field.name] = Number(raw);
    } else {
      result[field.name] = raw;
    }
  }
  return result;
}

export function areSecretFieldsComplete(
  schema: GatewaySecretFieldsSchema,
  values: Readonly<Record<string, string>>,
): boolean {
  return schema.fields.every((field) => {
    if (!field.required) return true;
    const raw = values[field.name] ?? "";
    return raw.trim().length > 0;
  });
}
