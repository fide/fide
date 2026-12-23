import { approvalView, toolRun, toolAnswer, type ElicitationResponse } from "./app/tools/contracts";
import {
  sections,
  revision,
  workflowRun,
  schedule,
  hook,
  type SourceEntry,
  skillDocument,
  sourceFile,
  toolDefinition,
  versionSource,
} from "./app/appSchemas";
import { fideOrigin } from "../fideConfig";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import {
  GatewayAccount,
  GatewayAccountHealth,
  GatewayAccountDetail,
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
  GatewayGroupsView,
  GatewayDisconnectedAccount,
  GatewayHostedAccountConnection,
  GatewayMcpConnection,
  type GatewayMcpConnectionInput,
  type GatewayMcpConnectionUpdateInput,
  GatewayOAuthStartResult,
  GatewayRemovedApp,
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

interface GatewayRequestOptions {
  readonly signal?: AbortSignal;
}

interface GatewayClientOptions {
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
    frameworkRelease: (workspace: string) =>
      requestJson(
        workspace,
        "/framework/release",
        Schema.Struct({ version: Schema.NonEmptyString }),
        { method: "GET" },
      ),
    createApp: (workspace: string, name: string, files: readonly SourceEntry[]) =>
      requestJson(workspace, "/apps", GatewayApp, { method: "POST", body: { name, files } }),
    copyApp: (workspace: string, app: string, name: string) =>
      requestJson(workspace, "/apps/copies", GatewayApp, {
        method: "POST",
        body: { name, from: { app } },
      }),
    commitSource: (
      workspace: string,
      app: string,
      expected: string,
      files: readonly SourceEntry[],
      message: string,
    ) =>
      requestJson(workspace, `/apps/${encodeURIComponent(app)}/commits`, revision, {
        method: "POST",
        body: { expected, files, message },
      }),
    deploySource: (workspace: string, app: string, commit: string) =>
      requestJson(
        workspace,
        `/apps/${encodeURIComponent(app)}/deploy`,
        Schema.Struct({ app: GatewayApp }),
        { method: "POST", body: { commit } },
      ),
    installCommunityApp: (
      workspace: string,
      name: string,
      listing: { name: string; commit: string },
    ) =>
      requestJson(workspace, "/apps/copies", GatewayApp, {
        method: "POST",
        body: { name, from: { package: listing.name, commit: listing.commit } },
      }),
    startWorkflow: (
      workspace: string,
      app: string,
      body: { workflow: string; input: Schema.Json; key: string; version: string },
    ) =>
      requestJson(workspace, `/apps/${encodeURIComponent(app)}/workflow-runs`, workflowRun, {
        method: "POST",
        body,
      }),
    stopWorkflow: (workspace: string, app: string, id: string) =>
      requestJson(
        workspace,
        `/apps/${encodeURIComponent(app)}/workflow-runs/${encodeURIComponent(id)}/terminate`,
        workflowRun,
        { method: "POST" },
      ),
    scheduleAction: (
      workspace: string,
      app: string,
      name: string,
      action:
        | { enabled: boolean; approvalMode: "automatic" | "browser"; scope: "user" | "app" }
        | { id: string; operation: "run" | "delete" }
        | { id: string; enabled: boolean; approvalMode: "automatic" | "browser" },
    ) => {
      const base = `/apps/${encodeURIComponent(app)}/schedules/${encodeURIComponent(name)}`;
      if (!("id" in action))
        return requestJson(workspace, base, schedule, { method: "PATCH", body: action });
      const copy = `${base}/copies/${encodeURIComponent(action.id)}`;
      if ("operation" in action)
        return action.operation === "run"
          ? requestJson(workspace, copy + "/run", schedule, { method: "POST" })
          : requestJson(workspace, copy, schedule, { method: "DELETE" });
      return requestJson(workspace, copy, schedule, {
        method: "PATCH",
        body: { enabled: action.enabled, approvalMode: action.approvalMode },
      });
    },
    configureWebhookSource: (
      workspace: string,
      app: string,
      account: string,
      config: Schema.JsonObject,
    ) =>
      requestJson(
        workspace,
        `/apps/${encodeURIComponent(app)}/webhook-sources/${encodeURIComponent(account)}/config`,
        Schema.Struct({ id: Schema.String }),
        { method: "PUT", body: { config } },
      ),
    createWebhook: (
      workspace: string,
      app: string,
      body: { name: string; sourceAccount: string; config: Schema.Json; key: string },
    ) =>
      requestJson(workspace, `/apps/${encodeURIComponent(app)}/webhooks`, hook, {
        method: "POST",
        body,
      }),
    webhookSetup: (workspace: string, app: string, id: string) =>
      requestJson(
        workspace,
        `/apps/${encodeURIComponent(app)}/webhooks/${encodeURIComponent(id)}/setup-link`,
        Schema.Struct({ url: Schema.String }),
        { method: "GET" },
      ),
    webhookAction: (workspace: string, app: string, id: string, action: "reconcile" | "remove") =>
      requestJson(
        workspace,
        `/apps/${encodeURIComponent(app)}/webhooks/${encodeURIComponent(id)}${action === "remove" ? "" : "/reconcile"}`,
        hook,
        { method: action === "remove" ? "DELETE" : "POST" },
      ),
    runAction: (workspace: string, app: string, id: string, action: "cancel" | "rerun") =>
      requestJson(
        workspace,
        `/apps/${encodeURIComponent(app)}/runs/${encodeURIComponent(id)}/${action}`,
        Schema.Struct({ note: Schema.String }),
        { method: "POST" },
      ),
    recordDetails: (
      workspace: string,
      app: string,
      kind: "runs" | "records/traces",
      id: string,
      signal: AbortSignal,
    ) =>
      requestJson(
        workspace,
        `/apps/${encodeURIComponent(app)}/${kind}/${encodeURIComponent(id)}`,
        Schema.Json,
        { method: "GET", signal },
      ),
    appSection: <K extends keyof typeof sections>(
      workspace: string,
      app: string,
      section: K,
      signal: AbortSignal,
      cursor?: string,
    ): Promise<GatewayResult<(typeof sections)[K]["Type"]>> =>
      requestJson(
        workspace,
        `/apps/${encodeURIComponent(app)}/${section}${cursor ? `?${section === "workflow-runs" ? "cursor" : "before"}=${encodeURIComponent(cursor)}` : ""}`,
        sections[section],
        {
          method: "GET",
          signal,
        },
      ),
    appSkill: (
      workspace: string,
      app: string,
      name: string,
      version: string,
      file: string | undefined,
      signal: AbortSignal,
    ) =>
      requestJson(
        workspace,
        withQuery(`/apps/${encodeURIComponent(app)}/skills/${encodeURIComponent(name)}`, {
          version,
          file,
        }),
        skillDocument,
        { method: "GET", signal },
      ),
    runTool: (
      workspace: string,
      app: string,
      body: { tool: string; version: string; kind: "query" | "mutation"; input: Schema.Json },
    ) =>
      requestJson(workspace, `/apps/${encodeURIComponent(app)}/tools/run`, toolRun, {
        method: "POST",
        body,
      }),
    toolApproval: (workspace: string, app: string, id: string, signal: AbortSignal) =>
      requestJson(
        workspace,
        `/apps/${encodeURIComponent(app)}/tools/approvals/${encodeURIComponent(id)}`,
        approvalView,
        { method: "GET", signal },
      ),
    answerToolApproval: (
      workspace: string,
      app: string,
      id: string,
      response: ElicitationResponse,
    ) =>
      requestJson(
        workspace,
        `/apps/${encodeURIComponent(app)}/tools/approvals/${encodeURIComponent(id)}`,
        toolAnswer,
        { method: "POST", body: { response } },
      ),
    appTool: (workspace: string, app: string, name: string, version: string, signal: AbortSignal) =>
      requestJson(
        workspace,
        withQuery(`/apps/${encodeURIComponent(app)}/tools/${encodeURIComponent(name)}`, {
          version,
        }),
        toolDefinition,
        { method: "GET", signal },
      ),
    appSource: (workspace: string, app: string, version: string, signal: AbortSignal) =>
      requestJson(
        workspace,
        withQuery(`/apps/${encodeURIComponent(app)}/source/display`, { version }),
        versionSource,
        { method: "GET", signal },
      ),
    appSourceFile: (
      workspace: string,
      app: string,
      version: string,
      path: string,
      signal: AbortSignal,
    ) =>
      requestJson(
        workspace,
        withQuery(
          `/apps/${encodeURIComponent(app)}/versions/${encodeURIComponent(version)}/display/file`,
          { path },
        ),
        sourceFile,
        { method: "GET", signal },
      ),
    renameApp: (workspace: string, app: string, name: string) =>
      requestJson(workspace, `/apps/${encodeURIComponent(app)}/name`, GatewayApp, {
        method: "PATCH",
        body: { name },
      }),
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

    checkAccount: (workspace: string, id: string) =>
      requestJson(workspace, `/accounts/${encodeURIComponent(id)}/health`, GatewayAccountHealth, {
        method: "POST",
      }),
    updateAccount: (
      workspace: string,
      accountId: string,
      changes: { readonly label?: string; readonly description?: string | null },
    ) =>
      requestJson(workspace, `/accounts/${encodeURIComponent(accountId)}`, GatewayAccount, {
        method: "PATCH",
        body: changes,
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
      },
      options?: GatewayRequestOptions,
    ) =>
      requestJson(
        workspacePublicId,
        `/connections/${encodeURIComponent(connectionId)}/oauth/start`,
        GatewayOAuthStartResult,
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

export function desktopGatewayRequest(origin: string, input: string, init?: RequestInit) {
  const url = new URL(input, origin);
  if (url.origin !== origin || !url.pathname.startsWith(FIDE_GATEWAY_PATH + "/"))
    throw new Error("Invalid gateway destination.");
  const headers = new Headers(init?.headers);
  headers.set("X-Fide-Client", "t3-desktop");
  return new Request(url, { ...init, headers, credentials: "include", redirect: "error" });
}

export const gatewayClient = createGatewayClient({
  fetch: async (input, init) => {
    if (!fideOrigin) throw new Error("Fide is not configured.");
    return fetch(desktopGatewayRequest(fideOrigin, String(input), init));
  },
});

const isApproval = Schema.is(Schema.Struct({ callbackUrl: Schema.NonEmptyString }));

type ProjectApproval = {
  workspace: string;
  access: { connection: string } | { fullAccess: true };
  authorizationUrl: string;
  environmentId: string;
  environmentLabel: string;
};

export function projectApprovalRequest(origin: string, { access, ...request }: ProjectApproval) {
  return desktopGatewayRequest(origin, FIDE_GATEWAY_PATH + "/t3/approve", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...request, ...access }),
  });
}

export async function approveGatewayConnection(request: ProjectApproval) {
  if (!fideOrigin) return 503;
  try {
    const response = await fetch(projectApprovalRequest(fideOrigin, request));
    if (!response.ok) return response.status;
    const result: unknown = await response.json();
    return isApproval(result) ? result.callbackUrl : 502;
  } catch {
    return 502;
  }
}

export async function revokeProjectGrants(
  removal: {
    workspace: string;
    environmentId: string;
    connection: string | null;
    grantIds: readonly string[];
  },
  signal: AbortSignal,
) {
  if (!fideOrigin) throw new Error("Fide is not configured.");
  const response = await fetch(
    desktopGatewayRequest(fideOrigin, FIDE_GATEWAY_PATH + "/t3/revoke", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(removal),
      signal,
    }),
  );
  if (response.status !== 204) {
    throw new Error(
      response.status === 409
        ? "Access changed. Review Authorizations before retrying."
        : "Couldn’t confirm revocation. Retry or review Authorizations.",
    );
  }
}
