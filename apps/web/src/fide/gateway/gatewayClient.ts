import { isElectron } from "~/env";
import { fideCloudOrigin } from "../cloudConfig";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import {
  GatewayAccount,
  GatewayAccountDetail,
  GatewayAccountHealth,
  type GatewayAccountScope,
  GatewayActivatedApp,
  GatewayApp,
  GatewayAppAccess,
  GatewayAppAccountLink,
  GatewayAppAccountRequirement,
  type GatewayAppAudience,
  GatewayBrowserAccountConnection,
  GatewayCatalogEntry,
  GatewayConnectedClient,
  GatewayGroup,
  type GatewayGroupInput,
  GatewayGroupsView,
  GatewayDisconnectedAccount,
  GatewayHostedAccountConnection,
  GatewayInventory,
  GatewayMcpConnection,
  type GatewayMcpConnectionInput,
  type GatewayMcpConnectionUpdateInput,
  type GatewayOAuthClientSelection,
  GatewayOAuthConnectOptions,
  GatewayOAuthStartResult,
  GatewayRemovedApp,
  GatewayRemovedGroup,
  GatewayResourceDirectory,
  GatewayToolIndex,
  GatewayUnlinkedAccount,
} from "./gatewaySchemas";

/** Same-origin Worker proxy prefix for Fide's workspace tools gateway. */
const FIDE_GATEWAY_PATH = "/fide/gateway";

/** Set by the Worker proxy from its configured gateway origin. */
const GATEWAY_ORIGIN_HEADER = "X-Fide-Gateway-Origin";

/** An `https:` origin, or `http:` on loopback; anything else (paths, credentials) is rejected. */
export function parseGatewayOriginHeader(raw: string | null): string | null {
  if (raw === null) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname);
  const scheme = parsed.protocol === "https:" || (parsed.protocol === "http:" && loopback);
  return scheme && parsed.origin === raw ? parsed.origin : null;
}

export interface GatewayConnectedClients {
  readonly clients: readonly GatewayConnectedClient[];
  /** The gateway's origin, for its bare `/mcp` URL. */
  readonly gatewayOrigin: string;
}

export type GatewayError =
  | {
      readonly kind: "unauthenticated";
      readonly status: 401;
      readonly message: string;
    }
  | {
      readonly kind: "forbidden";
      readonly status: 403;
      readonly message: string;
      readonly tag?: string;
    }
  | {
      readonly kind: "unavailable";
      readonly status?: number;
      readonly message: string;
      readonly cause?: unknown;
    }
  | {
      readonly kind: "api_error";
      readonly status: number;
      readonly message: string;
      readonly tag?: string;
      readonly title?: string;
      readonly description?: string;
      readonly code?: string;
      readonly reason?: string;
    }
  | {
      readonly kind: "drift";
      readonly path: string;
      readonly message: string;
      readonly cause?: unknown;
    };

export type GatewayResult<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: GatewayError };

export interface GatewayRequestOptions {
  readonly signal?: AbortSignal;
}

export interface GatewayClientOptions {
  readonly fetch?: typeof fetch;
  readonly basePath?: string;
}

interface ParsedErrorBody {
  readonly tag?: string;
  readonly message?: string;
  readonly title?: string;
  readonly description?: string;
  readonly code?: string;
  readonly reason?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readOptionalString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

function isHtmlResponse(response: Response): boolean {
  const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
  return contentType.includes("text/html");
}

async function parseErrorBody(response: Response): Promise<ParsedErrorBody> {
  try {
    const text = await response.text();
    if (!text.trim()) return {};
    const parsed: unknown = JSON.parse(text);
    if (!isRecord(parsed)) return {};
    const tag = readOptionalString(parsed, "_tag") ?? readOptionalString(parsed, "tag");
    const message = readOptionalString(parsed, "message");
    const title = readOptionalString(parsed, "title");
    const description = readOptionalString(parsed, "description");
    const code = readOptionalString(parsed, "code");
    const reason = readOptionalString(parsed, "reason");
    return {
      ...(tag === undefined ? {} : { tag }),
      ...(message === undefined ? {} : { message }),
      ...(title === undefined ? {} : { title }),
      ...(description === undefined ? {} : { description }),
      ...(code === undefined ? {} : { code }),
      ...(reason === undefined ? {} : { reason }),
    };
  } catch {
    return {};
  }
}

export function gatewayOrgPath(
  workspacePublicId: string,
  subpath: string,
  basePath = FIDE_GATEWAY_PATH,
): string {
  const normalizedBase = basePath.replace(/\/+$/, "");
  const normalizedSubpath = subpath.startsWith("/") ? subpath : `/${subpath}`;
  return `${normalizedBase}/api/organizations/${encodeURIComponent(workspacePublicId)}${normalizedSubpath}`;
}

function withQuery(path: string, params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) {
      search.set(key, String(value));
    }
  }
  const query = search.toString();
  return query.length > 0 ? `${path}?${query}` : path;
}

const GatewayCatalogList = Schema.Array(GatewayCatalogEntry);
const GatewayAppAccountLinks = Schema.Array(GatewayAppAccountLink);
const GatewayMcpConnections = Schema.Array(GatewayMcpConnection);
const GatewayConnectedClientList = Schema.Array(GatewayConnectedClient);

export function createGatewayClient(clientOptions: GatewayClientOptions = {}) {
  const fetchImpl = clientOptions.fetch ?? globalThis.fetch.bind(globalThis);
  const basePath = clientOptions.basePath ?? FIDE_GATEWAY_PATH;

  async function requestRaw(
    workspacePublicId: string,
    subpath: string,
    init: {
      readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
      readonly desktopKey?: string;
      readonly body?: unknown;
      readonly signal?: AbortSignal;
    },
  ): Promise<
    | { readonly ok: true; readonly response: Response; readonly path: string }
    | { readonly ok: false; readonly error: GatewayError }
  > {
    const trimmedOrg = workspacePublicId.trim();
    if (!trimmedOrg) {
      return {
        ok: false,
        error: {
          kind: "unavailable",
          message: "No active workspace is selected.",
        },
      };
    }

    const path = gatewayOrgPath(trimmedOrg, subpath, basePath);
    const headers: Record<string, string> = { Accept: "application/json" };
    if (init.desktopKey) headers["X-Fide-Desktop-Key"] = init.desktopKey;
    let body: string | undefined;
    if (init.body !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(init.body);
    }

    let response: Response;
    try {
      response = await fetchImpl(path, {
        method: init.method,
        headers,
        credentials: "same-origin",
        cache: "no-store",
        ...(body === undefined ? {} : { body }),
        ...(init.signal === undefined ? {} : { signal: init.signal }),
      });
    } catch (cause) {
      return {
        ok: false,
        error: {
          kind: "unavailable",
          message: "Could not reach the workspace tools gateway.",
          cause,
        },
      };
    }

    if (response.status === 401) {
      const parsed = await parseErrorBody(response);
      return {
        ok: false,
        error: {
          kind: "unauthenticated",
          status: 401,
          message: parsed.message ?? "Sign in to Fide to access workspace tools.",
        },
      };
    }

    if (response.status === 403) {
      const parsed = await parseErrorBody(response);
      return {
        ok: false,
        error: {
          kind: "forbidden",
          status: 403,
          message:
            parsed.message ??
            parsed.description ??
            "Your workspace role does not allow this action.",
          ...(parsed.tag === undefined ? {} : { tag: parsed.tag }),
        },
      };
    }

    if (response.status >= 500) {
      const parsed = await parseErrorBody(response);
      return {
        ok: false,
        error: {
          kind: "unavailable",
          status: response.status,
          message:
            parsed.message ??
            `Workspace tools gateway is temporarily unavailable (HTTP ${response.status}).`,
        },
      };
    }

    if (!response.ok) {
      if (response.status === 404 && isHtmlResponse(response)) {
        return {
          ok: false,
          error: {
            kind: "unavailable",
            status: 404,
            message: "Workspace tools gateway is unavailable on this host.",
          },
        };
      }
      const parsed = await parseErrorBody(response);
      return {
        ok: false,
        error: {
          kind: "api_error",
          status: response.status,
          message:
            parsed.message ??
            parsed.description ??
            parsed.title ??
            `Gateway request failed (HTTP ${response.status}).`,
          ...(parsed.tag === undefined ? {} : { tag: parsed.tag }),
          ...(parsed.title === undefined ? {} : { title: parsed.title }),
          ...(parsed.description === undefined ? {} : { description: parsed.description }),
          ...(parsed.code === undefined ? {} : { code: parsed.code }),
          ...(parsed.reason === undefined ? {} : { reason: parsed.reason }),
        },
      };
    }

    return { ok: true, response, path };
  }

  async function requestJson<S extends Schema.Top & { readonly DecodingServices: never }>(
    workspacePublicId: string,
    subpath: string,
    schema: S,
    init: {
      readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
      readonly desktopKey?: string;
      readonly body?: unknown;
      readonly signal?: AbortSignal;
    },
  ): Promise<GatewayResult<S["Type"]>> {
    const decoded = await requestDecoded(workspacePublicId, subpath, schema, init);
    return decoded.ok ? { ok: true, data: decoded.data.value } : decoded;
  }

  async function requestDecoded<S extends Schema.Top & { readonly DecodingServices: never }>(
    workspacePublicId: string,
    subpath: string,
    schema: S,
    init: {
      readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
      readonly desktopKey?: string;
      readonly body?: unknown;
      readonly signal?: AbortSignal;
    },
  ): Promise<
    GatewayResult<{ readonly value: S["Type"]; readonly response: Response; readonly path: string }>
  > {
    const raw = await requestRaw(workspacePublicId, subpath, init);
    if (!raw.ok) return raw;

    // A local-only Vite server without the Worker proxy serves index.html on unknown routes.
    if (isHtmlResponse(raw.response)) {
      return {
        ok: false,
        error: {
          kind: "unavailable",
          status: raw.response.status,
          message: "Workspace tools gateway is unavailable on this host.",
        },
      };
    }

    let payload: unknown;
    try {
      payload = await raw.response.json();
    } catch (cause) {
      return {
        ok: false,
        error: {
          kind: "drift",
          path: raw.path,
          message: `Gateway returned malformed JSON for ${raw.path}.`,
          cause,
        },
      };
    }

    const decoded = Schema.decodeUnknownResult(schema)(payload);
    if (Result.isFailure(decoded)) {
      return {
        ok: false,
        error: {
          kind: "drift",
          path: raw.path,
          message: `Gateway response for ${raw.path} did not match the expected contract: ${decoded.failure.message}`,
          cause: decoded.failure,
        },
      };
    }

    return { ok: true, data: { value: decoded.success, response: raw.response, path: raw.path } };
  }

  async function requestVoid(
    workspacePublicId: string,
    subpath: string,
    init: {
      readonly method: "POST" | "PUT" | "PATCH" | "DELETE";
      readonly desktopKey?: string;
      readonly body?: unknown;
      readonly signal?: AbortSignal;
    },
  ): Promise<GatewayResult<void>> {
    const raw = await requestRaw(workspacePublicId, subpath, init);
    if (!raw.ok) return raw;
    if (isHtmlResponse(raw.response)) {
      return {
        ok: false,
        error: {
          kind: "unavailable",
          status: raw.response.status,
          message: "Workspace tools gateway is unavailable on this host.",
        },
      };
    }
    return { ok: true, data: undefined };
  }

  return {
    listResources: (
      workspacePublicId: string,
      options?: GatewayRequestOptions & { readonly view?: "available" | "managed" },
    ) =>
      requestJson(
        workspacePublicId,
        withQuery("/resources", { view: options?.view }),
        GatewayResourceDirectory,
        { method: "GET", ...(options?.signal === undefined ? {} : { signal: options.signal }) },
      ),

    getInventory: (workspacePublicId: string, options?: GatewayRequestOptions) =>
      requestJson(workspacePublicId, "/inventory", GatewayInventory, {
        method: "GET",
        ...(options?.signal === undefined ? {} : { signal: options.signal }),
      }),

    getAppAccess: (workspacePublicId: string, appId: string, options?: GatewayRequestOptions) =>
      requestJson(
        workspacePublicId,
        `/apps/${encodeURIComponent(appId)}/access`,
        GatewayAppAccess,
        { method: "GET", ...(options?.signal === undefined ? {} : { signal: options.signal }) },
      ),

    updateAppAccess: (
      workspacePublicId: string,
      appId: string,
      input: { readonly audience: GatewayAppAudience; readonly revision: string },
      options?: GatewayRequestOptions,
    ) =>
      requestJson(
        workspacePublicId,
        `/apps/${encodeURIComponent(appId)}/access`,
        GatewayAppAccess,
        {
          method: "PATCH",
          body: input,
          ...(options?.signal === undefined ? {} : { signal: options.signal }),
        },
      ),

    listCatalog: (
      workspacePublicId: string,
      query?: { readonly search?: string; readonly limit?: number },
      options?: GatewayRequestOptions,
    ) =>
      requestJson(
        workspacePublicId,
        withQuery("/catalog", { search: query?.search, limit: query?.limit }),
        GatewayCatalogList,
        { method: "GET", ...(options?.signal === undefined ? {} : { signal: options.signal }) },
      ),

    getApp: (workspacePublicId: string, appId: string, options?: GatewayRequestOptions) =>
      requestJson(workspacePublicId, `/apps/${encodeURIComponent(appId)}`, GatewayApp, {
        method: "GET",
        ...(options?.signal === undefined ? {} : { signal: options.signal }),
      }),

    installCatalogApp: (
      workspacePublicId: string,
      input: { readonly entry: string; readonly name: string },
      options?: GatewayRequestOptions,
    ) =>
      requestJson(workspacePublicId, "/apps/install", GatewayApp, {
        method: "POST",
        body: input,
        ...(options?.signal === undefined ? {} : { signal: options.signal }),
      }),

    importMcpApp: (
      workspacePublicId: string,
      input: { readonly name: string; readonly url: string },
      options?: GatewayRequestOptions,
    ) =>
      requestJson(workspacePublicId, "/apps/import", GatewayApp, {
        method: "POST",
        body: { source: { kind: "mcp", name: input.name, url: input.url } },
        ...(options?.signal === undefined ? {} : { signal: options.signal }),
      }),

    renameApp: (
      workspacePublicId: string,
      appId: string,
      input: { readonly name: string },
      options?: GatewayRequestOptions,
    ) =>
      requestJson(workspacePublicId, `/apps/${encodeURIComponent(appId)}/name`, GatewayApp, {
        method: "PATCH",
        body: input,
        ...(options?.signal === undefined ? {} : { signal: options.signal }),
      }),

    activateApp: (
      workspacePublicId: string,
      appId: string,
      input: { readonly version: string; readonly expectedVersion: string | null },
      options?: GatewayRequestOptions,
    ) =>
      requestJson(
        workspacePublicId,
        `/apps/${encodeURIComponent(appId)}/activate`,
        GatewayActivatedApp,
        {
          method: "POST",
          body: input,
          ...(options?.signal === undefined ? {} : { signal: options.signal }),
        },
      ),

    removeApp: (workspacePublicId: string, appId: string, options?: GatewayRequestOptions) =>
      requestJson(workspacePublicId, `/apps/${encodeURIComponent(appId)}`, GatewayRemovedApp, {
        method: "DELETE",
        ...(options?.signal === undefined ? {} : { signal: options.signal }),
      }),

    getAccount: (workspacePublicId: string, accountId: string, options?: GatewayRequestOptions) =>
      requestJson(
        workspacePublicId,
        `/accounts/${encodeURIComponent(accountId)}`,
        GatewayAccountDetail,
        { method: "GET", ...(options?.signal === undefined ? {} : { signal: options.signal }) },
      ),

    updateAccount: (
      workspacePublicId: string,
      accountId: string,
      input: { readonly label?: string; readonly description?: string | null },
      options?: GatewayRequestOptions,
    ) =>
      requestJson(workspacePublicId, `/accounts/${encodeURIComponent(accountId)}`, GatewayAccount, {
        method: "PATCH",
        body: input,
        ...(options?.signal === undefined ? {} : { signal: options.signal }),
      }),

    disconnectAccount: (
      workspacePublicId: string,
      accountId: string,
      options?: GatewayRequestOptions,
    ) =>
      requestJson(
        workspacePublicId,
        `/accounts/${encodeURIComponent(accountId)}`,
        GatewayDisconnectedAccount,
        {
          method: "DELETE",
          ...(options?.signal === undefined ? {} : { signal: options.signal }),
        },
      ),

    checkAccountHealth: (
      workspacePublicId: string,
      accountId: string,
      options?: GatewayRequestOptions,
    ) =>
      requestJson(
        workspacePublicId,
        `/accounts/${encodeURIComponent(accountId)}/health`,
        GatewayAccountHealth,
        {
          method: "POST",
          ...(options?.signal === undefined ? {} : { signal: options.signal }),
        },
      ),

    getOAuthSetup: (
      workspacePublicId: string,
      providerId: string,
      method: string,
      options?: GatewayRequestOptions,
    ) =>
      requestJson(
        workspacePublicId,
        `/providers/${encodeURIComponent(providerId)}/oauth/${encodeURIComponent(method)}/setup`,
        GatewayOAuthConnectOptions,
        { method: "GET", ...(options?.signal === undefined ? {} : { signal: options.signal }) },
      ),

    getAccountConnection: (
      workspacePublicId: string,
      connectionId: string,
      options?: GatewayRequestOptions,
    ) =>
      requestJson(
        workspacePublicId,
        `/connections/${encodeURIComponent(connectionId)}`,
        GatewayHostedAccountConnection,
        { method: "GET", ...(options?.signal === undefined ? {} : { signal: options.signal }) },
      ),

    submitAccountConnection: (
      workspacePublicId: string,
      connectionId: string,
      input: {
        readonly method: string;
        readonly label?: string;
        readonly fields: Readonly<Record<string, unknown>>;
      },
      options?: GatewayRequestOptions,
    ) =>
      requestJson(
        workspacePublicId,
        `/connections/${encodeURIComponent(connectionId)}/submit`,
        GatewayAccount,
        {
          method: "POST",
          body: input,
          ...(options?.signal === undefined ? {} : { signal: options.signal }),
        },
      ),

    startAccountConnectionOAuth: (
      workspacePublicId: string,
      connectionId: string,
      input: {
        readonly method: string;
        readonly label?: string;
        readonly client?: GatewayOAuthClientSelection;
        readonly chooseAgain?: true;
      },
      options?: GatewayRequestOptions & { desktopKey?: string },
    ) =>
      requestJson(
        workspacePublicId,
        `/connections/${encodeURIComponent(connectionId)}/oauth/start`,
        GatewayOAuthStartResult,
        {
          method: "POST",
          body: input,
          ...(options?.desktopKey ? { desktopKey: options.desktopKey } : {}),
          ...(options?.signal === undefined ? {} : { signal: options.signal }),
        },
      ),

    completeAccountConnectionOAuth: (
      workspacePublicId: string,
      connectionId: string,
      input: { readonly callbackUrl: string },
      options?: GatewayRequestOptions,
    ) =>
      requestJson(
        workspacePublicId,
        `/connections/${encodeURIComponent(connectionId)}/oauth/complete`,
        GatewayAccount,
        {
          method: "POST",
          body: input,
          ...(options?.signal === undefined ? {} : { signal: options.signal }),
        },
      ),

    listAppAccountLinks: (
      workspacePublicId: string,
      appId: string,
      scope: GatewayAccountScope,
      options?: GatewayRequestOptions,
    ) =>
      requestJson(
        workspacePublicId,
        `/apps/${encodeURIComponent(appId)}/accounts/${scope}`,
        GatewayAppAccountLinks,
        { method: "GET", ...(options?.signal === undefined ? {} : { signal: options.signal }) },
      ),

    getAppAccountRequirement: (
      workspacePublicId: string,
      appId: string,
      scope: GatewayAccountScope,
      requirement: string,
      options?: GatewayRequestOptions,
    ) =>
      requestJson(
        workspacePublicId,
        `/apps/${encodeURIComponent(appId)}/accounts/${scope}/${encodeURIComponent(requirement)}`,
        GatewayAppAccountRequirement,
        { method: "GET", ...(options?.signal === undefined ? {} : { signal: options.signal }) },
      ),

    linkAppAccount: (
      workspacePublicId: string,
      appId: string,
      scope: GatewayAccountScope,
      requirement: string,
      accountId: string,
      options?: GatewayRequestOptions,
    ) =>
      requestJson(
        workspacePublicId,
        `/apps/${encodeURIComponent(appId)}/accounts/${scope}/${encodeURIComponent(requirement)}/${encodeURIComponent(accountId)}`,
        GatewayAppAccountLink,
        { method: "PUT", ...(options?.signal === undefined ? {} : { signal: options.signal }) },
      ),

    unlinkAppAccount: (
      workspacePublicId: string,
      appId: string,
      scope: GatewayAccountScope,
      requirement: string,
      accountId: string,
      options?: GatewayRequestOptions,
    ) =>
      requestJson(
        workspacePublicId,
        `/apps/${encodeURIComponent(appId)}/accounts/${scope}/${encodeURIComponent(requirement)}/${encodeURIComponent(accountId)}`,
        GatewayUnlinkedAccount,
        { method: "DELETE", ...(options?.signal === undefined ? {} : { signal: options.signal }) },
      ),

    startAppAccountConnection: (
      workspacePublicId: string,
      appId: string,
      scope: GatewayAccountScope,
      requirement: string,
      input: { readonly account?: string } = {},
      options?: GatewayRequestOptions,
    ) =>
      requestJson(
        workspacePublicId,
        `/apps/${encodeURIComponent(appId)}/accounts/${scope}/${encodeURIComponent(requirement)}/connections`,
        GatewayBrowserAccountConnection,
        {
          method: "POST",
          body: input,
          ...(options?.signal === undefined ? {} : { signal: options.signal }),
        },
      ),

    listAppTools: (
      workspacePublicId: string,
      appId: string,
      query?: { readonly version?: string },
      options?: GatewayRequestOptions,
    ) =>
      requestJson(
        workspacePublicId,
        withQuery(`/apps/${encodeURIComponent(appId)}/tools/index`, { version: query?.version }),
        GatewayToolIndex,
        { method: "GET", ...(options?.signal === undefined ? {} : { signal: options.signal }) },
      ),

    listMcpConnections: (workspacePublicId: string, options?: GatewayRequestOptions) =>
      requestJson(workspacePublicId, "/mcp-connections", GatewayMcpConnections, {
        method: "GET",
        ...(options?.signal === undefined ? {} : { signal: options.signal }),
      }),

    createMcpConnection: (
      workspacePublicId: string,
      input: GatewayMcpConnectionInput,
      options?: GatewayRequestOptions,
    ) =>
      requestJson(workspacePublicId, "/mcp-connections", GatewayMcpConnection, {
        method: "POST",
        body: input,
        ...(options?.signal === undefined ? {} : { signal: options.signal }),
      }),

    updateMcpConnection: (
      workspacePublicId: string,
      connectionId: string,
      input: GatewayMcpConnectionUpdateInput,
      options?: GatewayRequestOptions,
    ) =>
      requestJson(
        workspacePublicId,
        `/mcp-connections/${encodeURIComponent(connectionId)}`,
        GatewayMcpConnection,
        {
          method: "PUT",
          body: input,
          ...(options?.signal === undefined ? {} : { signal: options.signal }),
        },
      ),

    listConnectedClients: async (
      workspacePublicId: string,
      options?: GatewayRequestOptions,
    ): Promise<GatewayResult<GatewayConnectedClients>> => {
      const decoded = await requestDecoded(
        workspacePublicId,
        "/mcp-agents",
        GatewayConnectedClientList,
        { method: "GET", ...(options?.signal === undefined ? {} : { signal: options.signal }) },
      );
      if (!decoded.ok) return decoded;
      const gatewayOrigin = parseGatewayOriginHeader(
        decoded.data.response.headers.get(GATEWAY_ORIGIN_HEADER),
      );
      if (gatewayOrigin === null) {
        return {
          ok: false,
          error: {
            kind: "drift",
            path: decoded.data.path,
            message: `Gateway proxy response for ${decoded.data.path} has no valid ${GATEWAY_ORIGIN_HEADER} header.`,
          },
        };
      }
      return { ok: true, data: { clients: decoded.data.value, gatewayOrigin } };
    },

    listGroups: (workspacePublicId: string, options?: GatewayRequestOptions) =>
      requestJson(workspacePublicId, "/groups", GatewayGroupsView, {
        method: "GET",
        ...(options?.signal === undefined ? {} : { signal: options.signal }),
      }),

    createGroup: (
      workspacePublicId: string,
      input: GatewayGroupInput,
      options?: GatewayRequestOptions,
    ) =>
      requestJson(workspacePublicId, "/groups", GatewayGroup, {
        method: "POST",
        body: input,
        ...(options?.signal === undefined ? {} : { signal: options.signal }),
      }),

    updateGroup: (
      workspacePublicId: string,
      groupId: string,
      input: GatewayGroupInput & { readonly revision: string },
      options?: GatewayRequestOptions,
    ) =>
      requestJson(workspacePublicId, `/groups/${encodeURIComponent(groupId)}`, GatewayGroup, {
        method: "PATCH",
        body: input,
        ...(options?.signal === undefined ? {} : { signal: options.signal }),
      }),

    deleteGroup: (
      workspacePublicId: string,
      groupId: string,
      revision: string,
      options?: GatewayRequestOptions,
    ) =>
      requestJson(
        workspacePublicId,
        `/groups/${encodeURIComponent(groupId)}`,
        GatewayRemovedGroup,
        {
          method: "DELETE",
          body: { revision },
          ...(options?.signal === undefined ? {} : { signal: options.signal }),
        },
      ),

    revokeConnectedClient: (
      workspacePublicId: string,
      clientGrantId: string,
      options?: GatewayRequestOptions,
    ) =>
      requestVoid(workspacePublicId, `/mcp-agents/${encodeURIComponent(clientGrantId)}/revoke`, {
        method: "POST",
        ...(options?.signal === undefined ? {} : { signal: options.signal }),
      }),

    revokeMcpConnection: (
      workspacePublicId: string,
      connectionId: string,
      options?: GatewayRequestOptions,
    ) =>
      requestVoid(
        workspacePublicId,
        `/mcp-connections/${encodeURIComponent(connectionId)}/revoke`,
        {
          method: "POST",
          ...(options?.signal === undefined ? {} : { signal: options.signal }),
        },
      ),
  };
}

export type GatewayClient = ReturnType<typeof createGatewayClient>;

export function desktopGatewayRequest(
  origin: string,
  auth: object,
  input: string,
  init?: RequestInit,
) {
  const url = new URL(input, origin);
  if (url.origin !== origin || !url.pathname.startsWith("/fide/gateway/"))
    throw new Error("Invalid gateway destination.");
  // Better Auth exposes plugin actions through a get trap, without a has trap.
  const getCookie: unknown = Reflect.get(auth, "getCookie");
  const cookie: unknown = typeof getCookie === "function" && getCookie();
  if (typeof cookie !== "string") throw new Error("Desktop authentication is unavailable.");
  const headers = new Headers(init?.headers);
  headers.set("Better-Auth-Cookie", cookie);
  return new Request(url, { ...init, headers, credentials: "omit", redirect: "error" });
}

export const gatewayClient = createGatewayClient({
  fetch: async (input, init) => {
    if (!isElectron) return fetch(input, init);
    const { fideCloudAuth } = await import("../cloudAuth");
    if (!fideCloudAuth) throw new Error("Desktop authentication is unavailable.");
    return fetch(
      desktopGatewayRequest(fideCloudOrigin(), fideCloudAuth.authClient, String(input), init),
    );
  },
});
