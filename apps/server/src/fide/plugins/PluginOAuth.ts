// @effect-diagnostics-next-line nodeBuiltinImport:off -- Cryptographic PKCE, state, and SHA-256 helpers.
import * as NodeCrypto from "node:crypto";
import * as NodeCryptoLayer from "@effect/platform-node/NodeCrypto";
import {
  activeFidePluginInputs,
  type FidePluginOAuthServerStatus,
  type FidePluginOAuthState,
  type FidePluginsOAuthStartResult,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import {
  HttpClient,
  type HttpClientError,
  HttpClientRequest,
  HttpClientResponse,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import type { PluginDefinition, PluginMcpServer, PluginServerAuth } from "./PluginManifest.ts";
import { PluginRecord, pluginOAuthSecretKey, type InputValues } from "./PluginRecord.ts";
import { PluginToolCatalog } from "./PluginToolCatalog.ts";

/** Where OAuth providers redirect the user's browser back on this environment's HTTP origin. */
export const PLUGIN_OAUTH_CALLBACK_PATH = "/oauth/fide-plugin/callback";

const DEFAULT_LOOPBACK_REDIRECT_URI = `http://127.0.0.1${PLUGIN_OAUTH_CALLBACK_PATH}`;
const REFRESH_AHEAD_MS = 30_000;
const PENDING_FLOW_TTL_MS = 10 * 60_000;
const HTTP_TIMEOUT = Duration.seconds(15);
const REVOKING_OAUTH_ERRORS = new Set(["invalid_grant", "invalid_client", "unauthorized_client"]);

const PAGE_HEADERS = {
  "cache-control": "no-store",
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'",
  "referrer-policy": "no-referrer",
} as const;

const secretEncoder = new TextEncoder();
const secretDecoder = new TextDecoder();

export class PluginOAuthError extends Schema.TaggedError<PluginOAuthError>()("PluginOAuthError", {
  problem: Schema.String,
  issuerMismatch: Schema.optional(Schema.Literal(true)),
}) {
  override get message(): string {
    return this.problem;
  }
}

export interface ResolvedPluginServerAuth {
  readonly clientId?: string;
  readonly clientSecret?: string;
  readonly scopes?: readonly string[];
  readonly authServerMetadataUrl?: string;
}

export interface PluginOAuthTarget {
  readonly plugin: string;
  readonly server: string;
  readonly url: string;
  readonly auth?: ResolvedPluginServerAuth;
}

export interface PluginOAuthNeedsAuthInfo {
  readonly problem: string;
  readonly hasGrant: boolean;
}

export interface WwwAuthenticateChallenge {
  readonly resourceMetadata?: string;
  readonly scope?: string;
  readonly error?: string;
  readonly errorDescription?: string;
}

const StoredClientSchema = Schema.Struct({
  client_id: Schema.String,
  client_secret: Schema.optionalKey(Schema.String),
  redirect_uris: Schema.optionalKey(Schema.Array(Schema.String)),
  token_endpoint_auth_method: Schema.optionalKey(Schema.String),
});
type StoredClient = typeof StoredClientSchema.Type;

const StoredTokensSchema = Schema.Struct({
  access_token: Schema.String,
  token_type: Schema.String,
  refresh_token: Schema.optionalKey(Schema.String),
  expires_in: Schema.optionalKey(Schema.Number),
  scope: Schema.optionalKey(Schema.String),
});

const StoredGrantSchema = Schema.Struct({
  server: Schema.String,
  url: Schema.String,
  authorizationServer: Schema.String,
  resource: Schema.String,
  issuer: Schema.String,
  tokenEndpoint: Schema.String,
  client: StoredClientSchema,
  clientsByRedirect: Schema.optionalKey(Schema.Record(Schema.String, StoredClientSchema)),
  scope: Schema.optionalKey(Schema.String),
  grantId: Schema.String,
  tokens: Schema.optionalKey(StoredTokensSchema),
  expiresAt: Schema.optionalKey(Schema.Number),
  needsAuth: Schema.optionalKey(Schema.Boolean),
  needsAuthProblem: Schema.optionalKey(Schema.String),
  requiredScope: Schema.optionalKey(Schema.String),
});
type StoredGrant = typeof StoredGrantSchema.Type;

const StoredPluginOAuthSchema = Schema.Struct({
  version: Schema.Literal(1),
  grants: Schema.Record(Schema.String, StoredGrantSchema),
});
type StoredPluginOAuth = typeof StoredPluginOAuthSchema.Type;

const decodeStoredOAuth = Schema.decodeUnknownEffect(
  Schema.fromJsonString(StoredPluginOAuthSchema),
);
const encodeStoredOAuth = Schema.encodeSync(Schema.fromJsonString(StoredPluginOAuthSchema));
const encodeJsonUnknown = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const isPluginOAuthError = Schema.is(PluginOAuthError);

const ProtectedResourceMetadataSchema = Schema.Struct({
  resource: Schema.optionalKey(Schema.String),
  authorization_servers: Schema.optionalKey(Schema.Array(Schema.String)),
  scopes_supported: Schema.optionalKey(Schema.Array(Schema.String)),
});

const AuthorizationServerMetadataSchema = Schema.Struct({
  issuer: Schema.String,
  authorization_endpoint: Schema.String,
  token_endpoint: Schema.String,
  registration_endpoint: Schema.optionalKey(Schema.String),
  scopes_supported: Schema.optionalKey(Schema.Array(Schema.String)),
  code_challenge_methods_supported: Schema.optionalKey(Schema.Array(Schema.String)),
});
type AuthorizationServerMetadata = typeof AuthorizationServerMetadataSchema.Type;

const TokenResponseSchema = Schema.Struct({
  access_token: Schema.String.check(Schema.isMinLength(1)),
  token_type: Schema.String.check(Schema.isMinLength(1)),
  refresh_token: Schema.optionalKey(Schema.String),
  expires_in: Schema.optionalKey(Schema.Number),
  scope: Schema.optionalKey(Schema.String),
});

const OAuthErrorBodySchema = Schema.Struct({
  error: Schema.String,
  error_description: Schema.optionalKey(Schema.String),
});

const DcrResponseSchema = Schema.Struct({
  client_id: Schema.String.check(Schema.isMinLength(1)),
  client_secret: Schema.optionalKey(Schema.String),
  redirect_uris: Schema.optionalKey(Schema.Array(Schema.String)),
  token_endpoint_auth_method: Schema.optionalKey(Schema.String),
});

const decodeProtectedResourceMetadata = Schema.decodeUnknownOption(ProtectedResourceMetadataSchema);
const decodeAuthorizationServerMetadata = Schema.decodeUnknownOption(
  AuthorizationServerMetadataSchema,
);
const decodeTokenResponse = Schema.decodeUnknownOption(TokenResponseSchema);
const decodeOAuthErrorBody = Schema.decodeUnknownOption(OAuthErrorBodySchema);
const decodeDcrResponse = Schema.decodeUnknownOption(DcrResponseSchema);

const grantKey = (server: string, url: string) => `${server}\0${url}`;
const targetKey = (plugin: string, server: string, url: string) => `${plugin}\0${server}\0${url}`;

const randomBase64Url = (bytes: number) => NodeCrypto.randomBytes(bytes).toString("base64url");
const sha256Base64Url = (value: string) =>
  NodeCrypto.createHash("sha256").update(value).digest("base64url");

const isLoopbackHost = (hostname: string) =>
  hostname === "localhost" || hostname === "[::1]" || /^127(?:\.\d{1,3}){3}$/.test(hostname);

export const isAllowedOAuthUrl = (raw: string): boolean => {
  if (!URL.canParse(raw)) return false;
  const parsed = new URL(raw);
  return (
    parsed.protocol === "https:" || (parsed.protocol === "http:" && isLoopbackHost(parsed.hostname))
  );
};

const normalizeServerUrl = (raw: string): string => {
  const url = new URL(raw);
  url.hash = "";
  return url.toString();
};

const issuersMatch = (expected: string, received: string): boolean =>
  expected.replace(/\/$/, "") === received.replace(/\/$/, "");

const isResourceAllowed = (serverUrl: URL, resource: string): boolean => {
  if (!URL.canParse(resource)) return false;
  const candidate = new URL(resource);
  if (candidate.origin !== serverUrl.origin) return false;
  const candidatePath = candidate.pathname.replace(/\/$/, "");
  const serverPath = serverUrl.pathname.replace(/\/$/, "");
  if (candidatePath === "") return true;
  return serverPath === candidatePath || serverPath.startsWith(`${candidatePath}/`);
};

/** Parses the Bearer challenge from an HTTP `WWW-Authenticate` header (RFC 6750 / RFC 9728). */
export const parseWwwAuthenticate = (
  header: string | undefined,
): WwwAuthenticateChallenge | undefined => {
  if (!header) return undefined;
  const bearerIndex = header.search(/(?:^|,\s*)bearer(?:\s+|$)/i);
  if (bearerIndex === -1) return undefined;
  let rest = header.slice(bearerIndex);
  rest = rest.replace(/^,\s*/, "").replace(/^bearer\b\s*/i, "");
  const params: Record<string, string> = {};
  const paramPattern = /([A-Za-z0-9_-]+)\s*=\s*(?:"((?:\\.|[^"\\])*)"|([^\s,]+))/g;
  for (const match of rest.matchAll(paramPattern)) {
    const key = match[1]?.toLowerCase();
    const rawValue = match[2] !== undefined ? match[2].replace(/\\(.)/g, "$1") : match[3];
    if (key !== undefined && rawValue !== undefined && !(key in params)) {
      params[key] = rawValue;
    }
  }
  return {
    ...(params.resource_metadata === undefined
      ? {}
      : { resourceMetadata: params.resource_metadata }),
    ...(params.scope === undefined ? {} : { scope: params.scope }),
    ...(params.error === undefined ? {} : { error: params.error }),
    ...(params.error_description === undefined
      ? {}
      : { errorDescription: params.error_description }),
  };
};

const placeholder = /\$\{(PLUGIN_ROOT|PLUGIN_DATA|inputs\.([^}]+))\}/g;

const expandInputValue = (
  value: string,
  vars: { readonly root: string; readonly data: string; readonly inputs: InputValues },
): Result.Result<string, string> => {
  let missing: string | undefined;
  const filled = value.replace(placeholder, (_whole, key: string, input: string | undefined) => {
    if (key === "PLUGIN_ROOT") return vars.root;
    if (key === "PLUGIN_DATA") return vars.data;
    const given = input === undefined ? undefined : vars.inputs[input];
    if (given === undefined) {
      missing = input;
      return "";
    }
    return String(given);
  });
  return missing === undefined
    ? Result.succeed(filled)
    : Result.fail(`input "${missing}" has no value; set it in Settings → Plugins`);
};

/**
 * The URL a remote server connects to and keys OAuth grants by: the `work.fide` override when the
 * manifest sets one, otherwise the `mcp.json` URL, with placeholders filled. Every caller that
 * needs the server's address goes through this so they cannot disagree.
 */
export const resolveRemoteUrl = (
  server: Extract<PluginMcpServer, { readonly transport: "streamable-http" | "sse" }>,
  definition: PluginDefinition,
  vars: { readonly root: string; readonly data: string; readonly inputs: InputValues },
): Result.Result<string, string> => {
  const template = definition.serverUrls[server.name] ?? server.url;
  const expanded = expandInputValue(template, vars);
  if (Result.isFailure(expanded) || isAllowedOAuthUrl(expanded.success)) return expanded;
  const keys = [
    ...new Set([...template.matchAll(/\$\{inputs\.([^}]+)\}/g)].map((match) => match[1]!)),
  ];
  return Result.fail(
    `url must resolve to an absolute https URL (http only for localhost)${
      keys.length === 0
        ? ""
        : `, but the value built from input${keys.length === 1 ? "" : "s"} ${keys.map((key) => `"${key}"`).join(", ")} is not one; fix ${keys.length === 1 ? "it" : "them"} in Settings → Plugins`
    }`,
  );
};

/** Expands `${inputs.*}` placeholders inside optional server OAuth metadata. */
export const expandServerAuth = (
  auth: PluginServerAuth | undefined,
  vars: { readonly root: string; readonly data: string; readonly inputs: InputValues },
): Result.Result<ResolvedPluginServerAuth | undefined, string> => {
  if (auth === undefined) return Result.succeed(undefined);
  const clientId =
    auth.clientId === undefined ? Result.succeed(undefined) : expandInputValue(auth.clientId, vars);
  if (Result.isFailure(clientId)) return Result.fail(clientId.failure);
  const clientSecret =
    auth.clientSecret === undefined
      ? Result.succeed(undefined)
      : expandInputValue(auth.clientSecret, vars);
  if (Result.isFailure(clientSecret)) return Result.fail(clientSecret.failure);
  const metadataUrl =
    auth.authServerMetadataUrl === undefined
      ? Result.succeed(undefined)
      : expandInputValue(auth.authServerMetadataUrl, vars);
  if (Result.isFailure(metadataUrl)) return Result.fail(metadataUrl.failure);
  if (metadataUrl.success !== undefined && !isAllowedOAuthUrl(metadataUrl.success)) {
    return Result.fail(
      `authServerMetadataUrl "${metadataUrl.success}" must be an absolute https URL (http only for localhost)`,
    );
  }
  return Result.succeed({
    ...(clientId.success === undefined ? {} : { clientId: clientId.success }),
    ...(clientSecret.success === undefined ? {} : { clientSecret: clientSecret.success }),
    ...(auth.scopes === undefined ? {} : { scopes: auth.scopes }),
    ...(metadataUrl.success === undefined ? {} : { authServerMetadataUrl: metadataUrl.success }),
  });
};

export const hasExplicitAuthorizationHeader = (
  headers: Readonly<Record<string, string>>,
): boolean => Object.keys(headers).some((key) => key.toLowerCase() === "authorization");

const resolveRedirectUri = (callbackOrigin: string | undefined): string => {
  if (callbackOrigin === undefined) return DEFAULT_LOOPBACK_REDIRECT_URI;
  if (!URL.canParse(callbackOrigin)) return DEFAULT_LOOPBACK_REDIRECT_URI;
  const parsed = new URL(callbackOrigin);
  if (
    parsed.protocol === "https:" ||
    (parsed.protocol === "http:" && isLoopbackHost(parsed.hostname))
  ) {
    return `${parsed.origin}${PLUGIN_OAUTH_CALLBACK_PATH}`;
  }
  return DEFAULT_LOOPBACK_REDIRECT_URI;
};

const escapeHtml = (value: string) =>
  value.replace(
    /[&<>"']/gu,
    (character) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!,
  );

const CALLBACK_PAGE_STYLES = `
  :root { color-scheme: light dark; font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 32px 16px; background: #f6f7f9; color: #17191f; }
  main { width: min(100%, 440px); }
  h1 { margin: 0 0 8px; font-size: 20px; }
  p { margin: 0 0 12px; line-height: 1.5; color: #4b5060; }
  @media (prefers-color-scheme: dark) {
    body { background: #0f1115; color: #e6e8ee; }
    p { color: #a0a6b4; }
  }
`;

const renderCallbackPage = (title: string, detail: string) => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="light dark" />
    <title>${escapeHtml(title)}</title>
    <style>${CALLBACK_PAGE_STYLES}</style>
  </head>
  <body>
    <main>
      <h1>${escapeHtml(title)}</h1>
      <p>${escapeHtml(detail)}</p>
      <p>You can close this tab and return to Fide.</p>
    </main>
  </body>
</html>`;

interface DiscoveryResult {
  readonly authorizationServerUrl: string;
  readonly issuer: string;
  readonly resource: string;
  readonly metadata: AuthorizationServerMetadata;
  readonly scopesSupported?: readonly string[];
}

interface PendingFlow {
  readonly flowId: string;
  readonly state: string;
  readonly plugin: string;
  readonly server: string;
  readonly url: string;
  readonly redirectUri: string;
  readonly codeVerifier: string;
  readonly discovery: DiscoveryResult;
  readonly client: StoredClient;
  readonly scope: string | undefined;
  readonly expiresAt: number;
  readonly deferred: Deferred.Deferred<
    { readonly plugin: string; readonly server: string },
    PluginOAuthError
  >;
}

interface ChallengeHint {
  readonly resourceMetadataUrl?: string;
  readonly scope?: string;
  readonly updatedAt: number;
}

type RefreshOutcome =
  | { readonly kind: "ok"; readonly accessToken: string }
  | { readonly kind: "needs-auth"; readonly problem: string; readonly hasGrant: boolean }
  | { readonly kind: "transient"; readonly problem: string };

export class PluginOAuth extends Context.Service<
  PluginOAuth,
  {
    readonly statusForPlugin: (
      pluginName: string,
      serverName?: string,
    ) => Effect.Effect<ReadonlyArray<FidePluginOAuthServerStatus>, PluginOAuthError>;
    readonly oauthStateForServer: (target: PluginOAuthTarget) => Effect.Effect<{
      readonly state: FidePluginOAuthState | undefined;
      readonly problem?: string;
      readonly hasGrant?: boolean;
    }>;
    readonly startSignIn: (input: {
      readonly plugin: string;
      readonly server: string;
      readonly callbackOrigin?: string;
    }) => Effect.Effect<FidePluginsOAuthStartResult, PluginOAuthError>;
    readonly completeFromCallback: (
      query: URLSearchParams,
    ) => Effect.Effect<{ readonly plugin: string; readonly server: string }, PluginOAuthError>;
    readonly completeFromRedirectUrl: (input: {
      readonly flowId: string;
      readonly redirectUrl: string;
    }) => Effect.Effect<{ readonly plugin: string; readonly server: string }, PluginOAuthError>;
    readonly waitForFlow: (
      flowId: string,
    ) => Effect.Effect<{ readonly plugin: string; readonly server: string }, PluginOAuthError>;
    readonly signOut: (input: {
      readonly plugin: string;
      readonly server: string;
    }) => Effect.Effect<void, PluginOAuthError>;
    readonly httpClientFor: (
      target: PluginOAuthTarget,
      baseClient: HttpClient.HttpClient,
      hooks?: {
        readonly onNeedsAuth?: (info: PluginOAuthNeedsAuthInfo) => Effect.Effect<void>;
      },
    ) => HttpClient.HttpClient;
  }
>()("t3/fide/plugins/PluginOAuth") {
  static readonly layer = Layer.effect(
    PluginOAuth,
    Effect.gen(function* () {
      const record = yield* PluginRecord;
      const catalog = yield* PluginToolCatalog;
      const secrets = yield* ServerSecretStore.ServerSecretStore;
      const httpClient = yield* HttpClient.HttpClient;
      const config = yield* ServerConfig.ServerConfig;
      const path = yield* Path.Path;

      const COMPLETED_FLOW_TTL_MS = 60_000;
      const storeLock = yield* Semaphore.make(1);
      const refreshLocks = new Map<string, Semaphore.Semaphore>();
      const pendingByFlowId = new Map<string, PendingFlow>();
      const pendingByState = new Map<string, PendingFlow>();
      const inFlightByState = new Map<string, PendingFlow>();
      const completedFlows = new Map<
        string,
        {
          readonly outcome: Result.Result<
            { readonly plugin: string; readonly server: string },
            PluginOAuthError
          >;
          readonly expiresAt: number;
        }
      >();
      // Keeps recent successful callback states so a duplicate browser hit (prefetch/reload)
      // renders the same success page instead of a misleading "already used" error.
      const completedByState = new Map<
        string,
        {
          readonly result: { readonly plugin: string; readonly server: string };
          readonly expiresAt: number;
        }
      >();
      const challengeHints = new Map<string, ChallengeHint>();

      const fail = (problem: string) => new PluginOAuthError({ problem });

      const getRefreshLock = (key: string) => {
        let lock = refreshLocks.get(key);
        if (lock === undefined) {
          lock = Semaphore.makeUnsafe(1);
          refreshLocks.set(key, lock);
        }
        return lock;
      };

      const readStore = (plugin: string): Effect.Effect<StoredPluginOAuth, PluginOAuthError> =>
        secrets.get(pluginOAuthSecretKey(plugin)).pipe(
          Effect.mapError(() =>
            fail(
              `Plugin "${plugin}": stored OAuth tokens could not be read from the secret store.`,
            ),
          ),
          Effect.flatMap(
            Option.match({
              onNone: () => Effect.succeed<StoredPluginOAuth>({ version: 1, grants: {} }),
              onSome: (bytes) =>
                decodeStoredOAuth(secretDecoder.decode(bytes)).pipe(
                  Effect.orElseSucceed((): StoredPluginOAuth => ({ version: 1, grants: {} })),
                ),
            }),
          ),
        );

      const writeStore = (
        plugin: string,
        store: StoredPluginOAuth,
      ): Effect.Effect<void, PluginOAuthError> =>
        Object.keys(store.grants).length === 0
          ? secrets
              .remove(pluginOAuthSecretKey(plugin))
              .pipe(
                Effect.mapError(() =>
                  fail(
                    `Plugin "${plugin}": stored OAuth tokens could not be removed from the secret store.`,
                  ),
                ),
              )
          : secrets
              .set(pluginOAuthSecretKey(plugin), secretEncoder.encode(encodeStoredOAuth(store)))
              .pipe(
                Effect.mapError(() =>
                  fail(`Plugin "${plugin}": OAuth tokens could not be saved to the secret store.`),
                ),
              );

      const updateGrant = (
        plugin: string,
        key: string,
        fn: (current: StoredGrant | undefined) => StoredGrant | undefined,
      ) =>
        storeLock.withPermits(1)(
          Effect.gen(function* () {
            const store = yield* readStore(plugin);
            const nextGrants = { ...store.grants };
            const updated = fn(nextGrants[key]);
            if (updated === undefined) delete nextGrants[key];
            else nextGrants[key] = updated;
            yield* writeStore(plugin, { version: 1, grants: nextGrants });
            return updated;
          }),
        );

      const fetchJson = Effect.fn("PluginOAuth.fetchJson")(function* (
        url: string,
        options?: {
          readonly method?: "GET" | "POST";
          readonly headers?: Readonly<Record<string, string>>;
          readonly body?: string;
          readonly contentType?: string;
        },
      ) {
        if (!isAllowedOAuthUrl(url)) {
          return yield* fail(`Refused non-HTTPS OAuth URL: ${url}`);
        }
        const base =
          options?.method === "POST" ? HttpClientRequest.post(url) : HttpClientRequest.get(url);
        const withHeaders = HttpClientRequest.setHeaders(base, {
          accept: "application/json",
          ...options?.headers,
        });
        const request =
          options?.body === undefined
            ? withHeaders
            : HttpClientRequest.bodyText(
                withHeaders,
                options.body,
                options.contentType ?? "application/json",
              );
        return yield* httpClient.execute(request).pipe(
          Effect.flatMap((response) =>
            response.text.pipe(
              Effect.map((text) => ({
                status: response.status,
                headers: response.headers,
                text,
              })),
            ),
          ),
          Effect.scoped,
          Effect.timeoutOrElse({
            duration: HTTP_TIMEOUT,
            orElse: () => Effect.fail(fail(`OAuth request to ${new URL(url).origin} timed out.`)),
          }),
          Effect.mapError((error) =>
            isPluginOAuthError(error)
              ? error
              : fail(`OAuth request to ${new URL(url).origin} failed (${error.message}).`),
          ),
        );
      });

      const parseJson = (text: string): unknown => {
        try {
          return JSON.parse(text) as unknown;
        } catch {
          return undefined;
        }
      };

      const discoverAuthorizationServerMetadata = Effect.fn(
        "PluginOAuth.discoverAuthorizationServerMetadata",
      )(function* (authorizationServerUrl: string, configuredMetadataUrl?: string) {
        const candidates: Array<string> = [];
        if (configuredMetadataUrl !== undefined) {
          candidates.push(configuredMetadataUrl);
        } else {
          if (!isAllowedOAuthUrl(authorizationServerUrl)) {
            return yield* fail(
              `Authorization server URL "${authorizationServerUrl}" must be HTTPS (or localhost HTTP).`,
            );
          }
          const parsed = new URL(authorizationServerUrl);
          const trimmedPath = parsed.pathname.replace(/\/$/, "");
          if (trimmedPath !== "") {
            candidates.push(
              `${parsed.origin}/.well-known/oauth-authorization-server${trimmedPath}`,
            );
            candidates.push(`${parsed.origin}/.well-known/openid-configuration${trimmedPath}`);
            candidates.push(`${parsed.origin}${trimmedPath}/.well-known/openid-configuration`);
          } else {
            candidates.push(`${parsed.origin}/.well-known/oauth-authorization-server`);
            candidates.push(`${parsed.origin}/.well-known/openid-configuration`);
          }
        }

        let lastProblem = `Could not discover OAuth authorization server metadata for ${authorizationServerUrl}.`;
        for (const candidate of candidates) {
          const response = yield* Effect.result(fetchJson(candidate));
          if (Result.isFailure(response)) {
            lastProblem = response.failure.problem;
            continue;
          }
          if (response.success.status < 200 || response.success.status >= 300) {
            lastProblem = `OAuth metadata endpoint returned HTTP ${response.success.status}.`;
            continue;
          }
          const decoded = decodeAuthorizationServerMetadata(parseJson(response.success.text));
          if (Option.isNone(decoded)) {
            lastProblem = `OAuth metadata from ${candidate} is missing required fields.`;
            continue;
          }
          const metadata = decoded.value;
          if (
            configuredMetadataUrl === undefined &&
            !issuersMatch(authorizationServerUrl, metadata.issuer)
          ) {
            return yield* new PluginOAuthError({
              problem: `Authorization server issuer "${metadata.issuer}" does not match "${authorizationServerUrl}".`,
              issuerMismatch: true,
            });
          }
          if (
            !isAllowedOAuthUrl(metadata.authorization_endpoint) ||
            !isAllowedOAuthUrl(metadata.token_endpoint) ||
            (metadata.registration_endpoint !== undefined &&
              !isAllowedOAuthUrl(metadata.registration_endpoint))
          ) {
            return yield* fail(
              `Authorization server "${metadata.issuer}" advertised a non-HTTPS OAuth endpoint.`,
            );
          }
          if (
            metadata.code_challenge_methods_supported !== undefined &&
            !metadata.code_challenge_methods_supported.includes("S256")
          ) {
            return yield* fail(
              `Authorization server "${metadata.issuer}" does not support PKCE S256.`,
            );
          }
          return metadata;
        }
        return yield* fail(lastProblem);
      });

      const discoverOAuth = Effect.fn("PluginOAuth.discoverOAuth")(function* (input: {
        readonly serverUrl: string;
        readonly auth?: ResolvedPluginServerAuth;
        readonly resourceMetadataUrl?: string;
      }): Effect.fn.Return<DiscoveryResult, PluginOAuthError> {
        const parsedServerUrl = new URL(normalizeServerUrl(input.serverUrl));
        if (input.auth?.authServerMetadataUrl !== undefined) {
          const metadata = yield* discoverAuthorizationServerMetadata(
            input.auth.authServerMetadataUrl,
            input.auth.authServerMetadataUrl,
          );
          return {
            authorizationServerUrl: metadata.issuer,
            issuer: metadata.issuer,
            resource: parsedServerUrl.toString(),
            metadata,
            ...(metadata.scopes_supported === undefined
              ? {}
              : { scopesSupported: metadata.scopes_supported }),
          };
        }

        const prmCandidates: Array<string> = [];
        if (input.resourceMetadataUrl !== undefined) {
          prmCandidates.push(input.resourceMetadataUrl);
        } else {
          const trimmedPath = parsedServerUrl.pathname.replace(/\/$/, "");
          if (trimmedPath !== "") {
            prmCandidates.push(
              `${parsedServerUrl.origin}/.well-known/oauth-protected-resource${trimmedPath}`,
            );
          }
          prmCandidates.push(`${parsedServerUrl.origin}/.well-known/oauth-protected-resource`);
        }

        let resourceMetadata: typeof ProtectedResourceMetadataSchema.Type | undefined;
        for (const candidate of prmCandidates) {
          const response = yield* Effect.result(fetchJson(candidate));
          if (Result.isFailure(response)) continue;
          if (response.success.status < 200 || response.success.status >= 300) continue;
          const decoded = decodeProtectedResourceMetadata(parseJson(response.success.text));
          if (Option.isSome(decoded)) {
            resourceMetadata = decoded.value;
            break;
          }
        }

        let resource = parsedServerUrl.toString();
        if (resourceMetadata?.resource !== undefined) {
          if (!isResourceAllowed(parsedServerUrl, resourceMetadata.resource)) {
            return yield* fail(
              `Protected resource "${resourceMetadata.resource}" does not cover "${parsedServerUrl.toString()}".`,
            );
          }
          resource = resourceMetadata.resource;
        }

        const authorizationServerUrl =
          resourceMetadata?.authorization_servers?.[0] ?? parsedServerUrl.origin;
        const metadata = yield* discoverAuthorizationServerMetadata(authorizationServerUrl);
        const scopesSupported = resourceMetadata?.scopes_supported ?? metadata.scopes_supported;
        return {
          authorizationServerUrl,
          issuer: metadata.issuer,
          resource,
          metadata,
          ...(scopesSupported === undefined ? {} : { scopesSupported }),
        };
      });

      const resolveInstalledTarget = Effect.fn("PluginOAuth.resolveInstalledTarget")(function* (
        pluginName: string,
        serverName: string,
      ) {
        const plugins = yield* record.list().pipe(Effect.mapError((error) => fail(error.message)));
        const plugin = plugins.find((entry) => entry.name === pluginName);
        if (plugin === undefined) {
          return yield* fail(`Plugin "${pluginName}" is not installed.`);
        }
        if (Result.isFailure(plugin.definition)) {
          return yield* fail(plugin.definition.failure.message);
        }
        const definition = plugin.definition.success;
        const mcpServer = definition.mcpServers.find((entry) => entry.name === serverName);
        if (mcpServer === undefined) {
          return yield* fail(`Plugin "${pluginName}" has no MCP server named "${serverName}".`);
        }
        if (mcpServer.transport !== "streamable-http") {
          return yield* fail(
            `MCP server "${serverName}" uses ${mcpServer.transport}, which does not support OAuth sign-in.`,
          );
        }
        const inputs = activeFidePluginInputs(
          definition.inputs,
          yield* record
            .resolveInputs(pluginName)
            .pipe(Effect.mapError((error) => fail(error.message))),
        );
        const data = path.join(config.stateDir, "fide", "plugin-data", plugin.name);
        const vars = { root: definition.root, data, inputs };
        const expandedUrl = resolveRemoteUrl(mcpServer, definition, vars);
        if (Result.isFailure(expandedUrl)) {
          return yield* fail(
            `Plugin "${pluginName}" MCP server "${serverName}": ${expandedUrl.failure}`,
          );
        }
        const headers: Record<string, string> = {};
        for (const [key, value] of Object.entries({
          ...mcpServer.headers,
          ...definition.serverHeaders[mcpServer.name],
        })) {
          const filled = expandInputValue(value, vars);
          if (Result.isFailure(filled)) return yield* fail(filled.failure);
          headers[key] = filled.success;
        }
        if (hasExplicitAuthorizationHeader(headers)) {
          return yield* fail(
            `MCP server "${serverName}" has an explicit Authorization header configured, so OAuth sign-in is disabled.`,
          );
        }
        const expandedAuth = expandServerAuth(definition.serverAuth[mcpServer.name], vars);
        if (Result.isFailure(expandedAuth)) return yield* fail(expandedAuth.failure);
        return {
          plugin: pluginName,
          server: serverName,
          url: normalizeServerUrl(expandedUrl.success),
          ...(expandedAuth.success === undefined ? {} : { auth: expandedAuth.success }),
        } satisfies PluginOAuthTarget;
      });

      const pruneExpiredFlows = (now: number) => {
        for (const flow of pendingByFlowId.values()) {
          if (flow.expiresAt <= now) {
            pendingByFlowId.delete(flow.flowId);
            pendingByState.delete(flow.state);
          }
        }
        for (const [flowId, completed] of completedFlows) {
          if (completed.expiresAt <= now) {
            completedFlows.delete(flowId);
          }
        }
        for (const [state, completed] of completedByState) {
          if (completed.expiresAt <= now) {
            completedByState.delete(state);
          }
        }
      };

      const probeWwwAuthenticate = Effect.fn("PluginOAuth.probeWwwAuthenticate")(function* (
        serverUrl: string,
      ) {
        const request = HttpClientRequest.post(serverUrl).pipe(
          HttpClientRequest.setHeaders({
            accept: "application/json, text/event-stream",
            "mcp-protocol-version": "2025-11-25",
          }),
          HttpClientRequest.bodyText(
            encodeJsonUnknown({
              jsonrpc: "2.0",
              id: 1,
              method: "initialize",
              params: {
                protocolVersion: "2025-11-25",
                capabilities: {},
                clientInfo: { name: "Fide", version: "0.0.0" },
              },
            }),
            "application/json",
          ),
        );
        return yield* httpClient.execute(request).pipe(
          Effect.map((response) =>
            response.status === 401
              ? parseWwwAuthenticate(response.headers["www-authenticate"])
              : undefined,
          ),
          Effect.scoped,
          Effect.timeoutOrElse({
            duration: HTTP_TIMEOUT,
            orElse: () => Effect.undefined,
          }),
          Effect.orElseSucceed(() => undefined),
        );
      });

      const dropPendingForServer = (plugin: string, server: string) => {
        for (const flow of pendingByFlowId.values()) {
          if (flow.plugin === plugin && flow.server === server) {
            pendingByFlowId.delete(flow.flowId);
            pendingByState.delete(flow.state);
          }
        }
      };

      const exchangeAuthorizationCode = Effect.fn("PluginOAuth.exchangeAuthorizationCode")(
        function* (flow: PendingFlow, code: string) {
          const form = new URLSearchParams({
            grant_type: "authorization_code",
            code,
            redirect_uri: flow.redirectUri,
            code_verifier: flow.codeVerifier,
            client_id: flow.client.client_id,
            resource: flow.discovery.resource,
          });
          if (flow.client.client_secret !== undefined) {
            form.set("client_secret", flow.client.client_secret);
          }
          const response = yield* fetchJson(flow.discovery.metadata.token_endpoint, {
            method: "POST",
            contentType: "application/x-www-form-urlencoded",
            body: form.toString(),
          });
          const body = parseJson(response.text);
          if (response.status < 200 || response.status >= 300) {
            const oauthErr = decodeOAuthErrorBody(body);
            const detail = Option.isSome(oauthErr)
              ? oauthErr.value.error_description
                ? `${oauthErr.value.error}: ${oauthErr.value.error_description}`
                : oauthErr.value.error
              : `HTTP ${response.status}`;
            return yield* fail(`OAuth token exchange failed (${detail}).`);
          }
          const parsed = decodeTokenResponse(body);
          if (Option.isNone(parsed) || parsed.value.token_type.toLowerCase() !== "bearer") {
            return yield* fail("OAuth server returned an invalid bearer token response.");
          }
          const tokens = parsed.value;
          const now = yield* Clock.currentTimeMillis;
          const expiresAt =
            tokens.expires_in !== undefined && tokens.expires_in > 0
              ? now + tokens.expires_in * 1000
              : undefined;
          const scope = tokens.scope ?? flow.scope;
          const key = grantKey(flow.server, flow.url);
          // A new sign-in can select another account. Token refreshes keep the same grant.
          yield* record
            .connectionChanged(flow.plugin)
            .pipe(Effect.mapError((e) => fail(e.message)));
          yield* updateGrant(flow.plugin, key, (existing) => ({
            server: flow.server,
            url: flow.url,
            authorizationServer: flow.discovery.authorizationServerUrl,
            resource: flow.discovery.resource,
            issuer: flow.discovery.issuer,
            tokenEndpoint: flow.discovery.metadata.token_endpoint,
            client: flow.client,
            clientsByRedirect: {
              ...existing?.clientsByRedirect,
              [flow.redirectUri]: flow.client,
            },
            ...(scope === undefined ? {} : { scope }),
            grantId: randomBase64Url(12),
            tokens: {
              access_token: tokens.access_token,
              token_type: tokens.token_type,
              ...(tokens.refresh_token === undefined
                ? {}
                : { refresh_token: tokens.refresh_token }),
              ...(tokens.expires_in === undefined ? {} : { expires_in: tokens.expires_in }),
              ...(tokens.scope === undefined ? {} : { scope: tokens.scope }),
            },
            ...(expiresAt === undefined ? {} : { expiresAt }),
            needsAuth: false,
          }));
          challengeHints.delete(targetKey(flow.plugin, flow.server, flow.url));
          yield* catalog.sync();
          return { plugin: flow.plugin, server: flow.server };
        },
      );

      const finishFlowWithParams = Effect.fn("PluginOAuth.finishFlowWithParams")(function* (
        flow: PendingFlow,
        params: URLSearchParams,
      ) {
        pendingByFlowId.delete(flow.flowId);
        pendingByState.delete(flow.state);
        inFlightByState.set(flow.state, flow);
        return yield* Effect.gen(function* () {
          const recordCompleted = (
            outcome: Result.Result<
              { readonly plugin: string; readonly server: string },
              PluginOAuthError
            >,
          ) =>
            Clock.currentTimeMillis.pipe(
              Effect.tap((now) =>
                Effect.sync(() => {
                  const expiresAt = now + COMPLETED_FLOW_TTL_MS;
                  completedFlows.set(flow.flowId, {
                    outcome,
                    expiresAt,
                  });
                  if (Result.isSuccess(outcome)) {
                    completedByState.set(flow.state, {
                      result: outcome.success,
                      expiresAt,
                    });
                  }
                }),
              ),
            );

        const oauthError = params.get("error");
        if (oauthError !== null && oauthError !== "") {
          const description = params.get("error_description");
          const error = fail(
            description
              ? `Sign-in failed (${oauthError}: ${description}).`
              : `Sign-in failed (${oauthError}).`,
          );
          yield* recordCompleted(Result.fail(error));
          yield* Deferred.fail(flow.deferred, error);
          return yield* error;
        }
        const state = params.get("state");
        if (state !== flow.state) {
          const error = fail("Sign-in state did not match. Start sign-in again.");
          yield* recordCompleted(Result.fail(error));
          yield* Deferred.fail(flow.deferred, error);
          return yield* error;
        }
        const code = params.get("code");
        if (code === null || code.trim() === "") {
          const error = fail("Redirect URL did not include an authorization code.");
          yield* recordCompleted(Result.fail(error));
          yield* Deferred.fail(flow.deferred, error);
          return yield* error;
        }
        const result = yield* Effect.result(exchangeAuthorizationCode(flow, code.trim()));
        if (Result.isFailure(result)) {
          yield* recordCompleted(Result.fail(result.failure));
          yield* Deferred.fail(flow.deferred, result.failure);
          return yield* result.failure;
        }
        yield* recordCompleted(Result.succeed(result.success));
        yield* Deferred.succeed(flow.deferred, result.success);
        return result.success;
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              inFlightByState.delete(flow.state);
            }),
          ),
        );
      });

      const refreshGrant = Effect.fn("PluginOAuth.refreshGrant")(function* (
        target: PluginOAuthTarget,
        options: {
          readonly rejectedAccessToken?: string;
          readonly resourceMetadataUrl?: string;
        },
      ): Effect.fn.Return<RefreshOutcome> {
        const key = grantKey(target.server, target.url);
        const lock = getRefreshLock(targetKey(target.plugin, target.server, target.url));
        return yield* lock.withPermits(1)(
          Effect.gen(function* () {
            const storeResult = yield* Effect.result(readStore(target.plugin));
            if (Result.isFailure(storeResult)) {
              return { kind: "transient", problem: storeResult.failure.problem } as const;
            }
            const stored = storeResult.success.grants[key];
            if (stored === undefined || stored.tokens === undefined) {
              return {
                kind: "needs-auth",
                problem: "Sign in required in Settings → Plugins.",
                hasGrant: stored !== undefined,
              } as const;
            }
            // Another concurrent request already rotated the rejected token.
            if (
              options.rejectedAccessToken !== undefined &&
              stored.tokens.access_token !== options.rejectedAccessToken &&
              stored.needsAuth !== true
            ) {
              return { kind: "ok", accessToken: stored.tokens.access_token } as const;
            }
            if (!stored.tokens.refresh_token) {
              yield* updateGrant(target.plugin, key, (current) =>
                current === undefined
                  ? undefined
                  : {
                      ...current,
                      needsAuth: true,
                      needsAuthProblem: "Sign-in expired; reconnect in Settings → Plugins.",
                    },
              ).pipe(Effect.ignore);
              return {
                kind: "needs-auth",
                problem: "Sign-in expired; reconnect in Settings → Plugins.",
                hasGrant: true,
              } as const;
            }

            // Re-verify issuer before sending a refresh token so tokens are never sent to a new AS.
            const discoveryCheck = yield* Effect.result(
              target.auth?.authServerMetadataUrl !== undefined ||
                options.resourceMetadataUrl !== undefined
                ? discoverOAuth({
                    serverUrl: target.url,
                    ...(target.auth === undefined ? {} : { auth: target.auth }),
                    ...(options.resourceMetadataUrl === undefined
                      ? {}
                      : { resourceMetadataUrl: options.resourceMetadataUrl }),
                  }).pipe(
                    Effect.map((d) => ({
                      issuer: d.issuer,
                      tokenEndpoint: d.metadata.token_endpoint,
                    })),
                  )
                : discoverAuthorizationServerMetadata(stored.authorizationServer).pipe(
                    Effect.map((m) => ({
                      issuer: m.issuer,
                      tokenEndpoint: m.token_endpoint,
                    })),
                  ),
            );

            let tokenEndpoint = stored.tokenEndpoint;
            if (Result.isSuccess(discoveryCheck)) {
              if (!issuersMatch(stored.issuer, discoveryCheck.success.issuer)) {
                const problem =
                  "The server's OAuth authorization server changed; reconnect in Settings → Plugins.";
                yield* updateGrant(target.plugin, key, (current) =>
                  current === undefined
                    ? undefined
                    : { ...current, needsAuth: true, needsAuthProblem: problem },
                ).pipe(Effect.ignore);
                return { kind: "needs-auth", problem, hasGrant: true } as const;
              }
              tokenEndpoint = discoveryCheck.success.tokenEndpoint;
            } else if (discoveryCheck.failure.issuerMismatch === true) {
              const problem =
                "The server's OAuth authorization server changed; reconnect in Settings → Plugins.";
              yield* updateGrant(target.plugin, key, (current) =>
                current === undefined
                  ? undefined
                  : { ...current, needsAuth: true, needsAuthProblem: problem },
              ).pipe(Effect.ignore);
              return { kind: "needs-auth", problem, hasGrant: true } as const;
            } else if (options.resourceMetadataUrl !== undefined) {
              return { kind: "transient", problem: discoveryCheck.failure.problem } as const;
            }

            const clientId = target.auth?.clientId ?? stored.client.client_id;
            const clientSecret =
              target.auth?.clientId !== undefined
                ? target.auth.clientSecret
                : stored.client.client_secret;
            const form = new URLSearchParams({
              grant_type: "refresh_token",
              refresh_token: stored.tokens.refresh_token,
              client_id: clientId,
              resource: stored.resource,
            });
            if (clientSecret !== undefined) form.set("client_secret", clientSecret);
            if (stored.scope !== undefined) form.set("scope", stored.scope);

            const response = yield* Effect.result(
              fetchJson(tokenEndpoint, {
                method: "POST",
                contentType: "application/x-www-form-urlencoded",
                body: form.toString(),
              }),
            );
            if (Result.isFailure(response)) {
              return { kind: "transient", problem: response.failure.problem } as const;
            }
            if (response.success.status === 429 || response.success.status >= 500) {
              return {
                kind: "transient",
                problem: `OAuth token refresh returned HTTP ${response.success.status}.`,
              } as const;
            }
            const body = parseJson(response.success.text);
            if (response.success.status < 200 || response.success.status >= 300) {
              const oauthErr = decodeOAuthErrorBody(body);
              const code = Option.isSome(oauthErr) ? oauthErr.value.error : undefined;
              if (code !== undefined && REVOKING_OAUTH_ERRORS.has(code)) {
                const problem = "Sign-in expired or was revoked; reconnect in Settings → Plugins.";
                yield* updateGrant(target.plugin, key, (current) =>
                  current === undefined
                    ? undefined
                    : {
                        server: current.server,
                        url: current.url,
                        authorizationServer: current.authorizationServer,
                        resource: current.resource,
                        issuer: current.issuer,
                        tokenEndpoint: current.tokenEndpoint,
                        client: current.client,
                        ...(current.clientsByRedirect === undefined
                          ? {}
                          : { clientsByRedirect: current.clientsByRedirect }),
                        ...(current.scope === undefined ? {} : { scope: current.scope }),
                        grantId: current.grantId,
                        needsAuth: true,
                        needsAuthProblem: problem,
                      },
                ).pipe(Effect.ignore);
                return { kind: "needs-auth", problem, hasGrant: true } as const;
              }
              return {
                kind: "transient",
                problem: code
                  ? `OAuth token refresh failed (${code}).`
                  : `OAuth token refresh returned HTTP ${response.success.status}.`,
              } as const;
            }
            const parsed = decodeTokenResponse(body);
            if (Option.isNone(parsed) || parsed.value.token_type.toLowerCase() !== "bearer") {
              return {
                kind: "transient",
                problem: "OAuth server returned an invalid token refresh response.",
              } as const;
            }
            const nextTokens = parsed.value;
            const now = yield* Clock.currentTimeMillis;
            const expiresAt =
              nextTokens.expires_in !== undefined && nextTokens.expires_in > 0
                ? now + nextTokens.expires_in * 1000
                : undefined;
            const refreshToken = nextTokens.refresh_token ?? stored.tokens.refresh_token;
            const scope = nextTokens.scope ?? stored.scope;
            yield* updateGrant(target.plugin, key, (current) =>
              current === undefined
                ? undefined
                : {
                    ...current,
                    tokenEndpoint,
                    ...(scope === undefined ? {} : { scope }),
                    tokens: {
                      access_token: nextTokens.access_token,
                      token_type: nextTokens.token_type,
                      ...(refreshToken === undefined ? {} : { refresh_token: refreshToken }),
                      ...(nextTokens.expires_in === undefined
                        ? {}
                        : { expires_in: nextTokens.expires_in }),
                      ...(nextTokens.scope === undefined ? {} : { scope: nextTokens.scope }),
                    },
                    ...(expiresAt === undefined ? {} : { expiresAt }),
                    needsAuth: false,
                  },
            ).pipe(Effect.ignore);
            return { kind: "ok", accessToken: nextTokens.access_token } as const;
          }),
        );
      });

      const getAccessToken = Effect.fn("PluginOAuth.getAccessToken")(function* (
        target: PluginOAuthTarget,
      ): Effect.fn.Return<
        | { readonly kind: "token"; readonly accessToken: string }
        | { readonly kind: "none" }
        | { readonly kind: "transient"; readonly problem: string }
      > {
        const storeResult = yield* Effect.result(readStore(target.plugin));
        if (Result.isFailure(storeResult)) {
          return { kind: "transient", problem: storeResult.failure.problem } as const;
        }
        const stored = storeResult.success.grants[grantKey(target.server, target.url)];
        if (stored === undefined || stored.tokens === undefined || stored.needsAuth === true) {
          return { kind: "none" } as const;
        }
        const now = yield* Clock.currentTimeMillis;
        const expiringSoon =
          stored.expiresAt !== undefined && now + REFRESH_AHEAD_MS >= stored.expiresAt;
        if (expiringSoon && stored.tokens.refresh_token) {
          const refreshed = yield* refreshGrant(target, {});
          if (refreshed.kind === "ok") {
            return { kind: "token", accessToken: refreshed.accessToken } as const;
          }
          if (refreshed.kind === "needs-auth") {
            return { kind: "none" } as const;
          }
          // Transient refresh failure: if the current access token is not expired yet, still try it.
          if (stored.expiresAt !== undefined && now < stored.expiresAt) {
            return { kind: "token", accessToken: stored.tokens.access_token } as const;
          }
          return { kind: "transient", problem: refreshed.problem } as const;
        }
        return { kind: "token", accessToken: stored.tokens.access_token } as const;
      });

      const recordChallenge = Effect.fn("PluginOAuth.recordChallenge")(function* (
        target: PluginOAuthTarget,
        challenge: WwwAuthenticateChallenge | undefined,
        status: number,
        sentToken: string | undefined,
      ) {
        const now = yield* Clock.currentTimeMillis;
        const tKey = targetKey(target.plugin, target.server, target.url);
        if (challenge?.resourceMetadata !== undefined || challenge?.scope !== undefined) {
          challengeHints.set(tKey, {
            ...(challenge.resourceMetadata === undefined
              ? {}
              : { resourceMetadataUrl: challenge.resourceMetadata }),
            ...(challenge.scope === undefined ? {} : { scope: challenge.scope }),
            updatedAt: now,
          });
        }
        if (status === 403 && challenge?.error?.toLowerCase() === "insufficient_scope") {
          const problem = "Additional permissions required; reconnect in Settings → Plugins.";
          yield* updateGrant(target.plugin, grantKey(target.server, target.url), (current) =>
            current === undefined
              ? undefined
              : {
                  ...current,
                  needsAuth: true,
                  needsAuthProblem: problem,
                  ...(challenge.scope === undefined ? {} : { requiredScope: challenge.scope }),
                },
          ).pipe(Effect.ignore);
          return { problem, hasGrant: true } satisfies PluginOAuthNeedsAuthInfo;
        }
        const store = yield* readStore(target.plugin).pipe(
          Effect.orElseSucceed((): StoredPluginOAuth => ({ version: 1, grants: {} })),
        );
        const existing = store.grants[grantKey(target.server, target.url)];
        if (existing !== undefined) {
          // A response to a request sent before this grant's token existed says nothing about it.
          if (existing.needsAuth !== true && existing.tokens?.access_token !== sentToken) {
            return {
              problem: "Sign in required in Settings → Plugins.",
              hasGrant: true,
            } satisfies PluginOAuthNeedsAuthInfo;
          }
          const problem =
            existing.needsAuthProblem ?? "Sign-in expired; reconnect in Settings → Plugins.";
          if (existing.needsAuth !== true) {
            yield* updateGrant(target.plugin, grantKey(target.server, target.url), (current) =>
              current === undefined
                ? undefined
                : { ...current, needsAuth: true, needsAuthProblem: problem },
            ).pipe(Effect.ignore);
          }
          return { problem, hasGrant: true } satisfies PluginOAuthNeedsAuthInfo;
        }
        return {
          problem: "Sign in required in Settings → Plugins.",
          hasGrant: false,
        } satisfies PluginOAuthNeedsAuthInfo;
      });

      const oauthStateForServer = Effect.fn("PluginOAuth.oauthStateForServer")(function* (
        target: PluginOAuthTarget,
      ) {
        const store = yield* readStore(target.plugin).pipe(
          Effect.orElseSucceed((): StoredPluginOAuth => ({ version: 1, grants: {} })),
        );
        const stored = store.grants[grantKey(target.server, target.url)];
        if (stored !== undefined) {
          if (stored.needsAuth === true || stored.tokens === undefined) {
            return {
              state: "needs-auth" as const,
              problem:
                stored.needsAuthProblem ?? "Sign-in expired; reconnect in Settings → Plugins.",
              hasGrant: true,
            };
          }
          return { state: "connected" as const, hasGrant: true };
        }
        const hasHint = challengeHints.has(targetKey(target.plugin, target.server, target.url));
        if (hasHint) {
          return {
            state: "needs-auth" as const,
            problem: "Sign in required in Settings → Plugins.",
            hasGrant: false,
          };
        }
        if (target.auth !== undefined) {
          return { state: "signed-out" as const, hasGrant: false };
        }
        return { state: undefined };
      });

      const statusForPlugin = Effect.fn("PluginOAuth.statusForPlugin")(function* (
        pluginName: string,
        serverName?: string,
      ) {
        const plugins = yield* record.list().pipe(Effect.mapError((error) => fail(error.message)));
        const plugin = plugins.find((entry) => entry.name === pluginName);
        if (plugin === undefined) {
          return yield* fail(`Plugin "${pluginName}" is not installed.`);
        }
        if (Result.isFailure(plugin.definition)) {
          return yield* fail(plugin.definition.failure.message);
        }
        const definition: PluginDefinition = plugin.definition.success;
        const inputs = activeFidePluginInputs(
          definition.inputs,
          yield* record
            .resolveInputs(pluginName)
            .pipe(Effect.mapError((error) => fail(error.message))),
        );
        const data = path.join(config.stateDir, "fide", "plugin-data", plugin.name);
        const vars = { root: definition.root, data, inputs };
        const servers = definition.mcpServers.filter(
          (entry) =>
            entry.transport === "streamable-http" &&
            (serverName === undefined || entry.name === serverName),
        );
        if (serverName !== undefined && servers.length === 0) {
          return yield* fail(
            `Plugin "${pluginName}" has no streamable-http MCP server named "${serverName}".`,
          );
        }
        const out: Array<FidePluginOAuthServerStatus> = [];
        for (const server of servers) {
          if (server.transport !== "streamable-http") continue;
          const expandedUrl = resolveRemoteUrl(server, definition, vars);
          if (Result.isFailure(expandedUrl)) {
            out.push({ server: server.name, status: "signed-out" });
            continue;
          }
          const normalizedUrl = normalizeServerUrl(expandedUrl.success);
          const expandedAuth = expandServerAuth(definition.serverAuth[server.name], vars);
          const info = yield* oauthStateForServer({
            plugin: pluginName,
            server: server.name,
            url: normalizedUrl,
            ...(Result.isSuccess(expandedAuth) && expandedAuth.success !== undefined
              ? { auth: expandedAuth.success }
              : {}),
          });
          out.push({
            server: server.name,
            status: info.state ?? "signed-out",
            url: normalizedUrl,
            ...(info.problem === undefined ? {} : { problem: info.problem }),
            ...(info.hasGrant === undefined ? {} : { hasGrant: info.hasGrant }),
          });
        }
        return out as ReadonlyArray<FidePluginOAuthServerStatus>;
      });

      const startSignIn = Effect.fn("PluginOAuth.startSignIn")(function* (input: {
        readonly plugin: string;
        readonly server: string;
        readonly callbackOrigin?: string;
      }): Effect.fn.Return<FidePluginsOAuthStartResult, PluginOAuthError> {
        const target = yield* resolveInstalledTarget(input.plugin, input.server);
        const redirectUri = resolveRedirectUri(input.callbackOrigin);
        const now = yield* Clock.currentTimeMillis;
        pruneExpiredFlows(now);

        let hint = challengeHints.get(targetKey(target.plugin, target.server, target.url));
        if (hint === undefined && target.auth?.authServerMetadataUrl === undefined) {
          const probed = yield* probeWwwAuthenticate(target.url);
          if (probed?.resourceMetadata !== undefined || probed?.scope !== undefined) {
            hint = {
              ...(probed.resourceMetadata === undefined
                ? {}
                : { resourceMetadataUrl: probed.resourceMetadata }),
              ...(probed.scope === undefined ? {} : { scope: probed.scope }),
              updatedAt: now,
            };
            challengeHints.set(targetKey(target.plugin, target.server, target.url), hint);
          }
        }
        const store = yield* readStore(target.plugin);
        const existing = store.grants[grantKey(target.server, target.url)];
        const discovery = yield* discoverOAuth({
          serverUrl: target.url,
          ...(target.auth === undefined ? {} : { auth: target.auth }),
          ...(hint?.resourceMetadataUrl === undefined
            ? {}
            : { resourceMetadataUrl: hint.resourceMetadataUrl }),
        });

        const requestedScopes = (() => {
          const fromManifest = target.auth?.scopes?.join(" ");
          if (existing?.requiredScope !== undefined) {
            return [
              ...new Set(
                [existing.scope, fromManifest, existing.requiredScope]
                  .filter((part): part is string => part !== undefined && part !== "")
                  .flatMap((part) => part.split(/\s+/)),
              ),
            ].join(" ");
          }
          if (hint?.scope && fromManifest) {
            return [...new Set([...fromManifest.split(/\s+/), ...hint.scope.split(/\s+/)])].join(
              " ",
            );
          }
          if (hint?.scope) return hint.scope;
          if (fromManifest) return fromManifest;
          if (discovery.scopesSupported && discovery.scopesSupported.length > 0) {
            return discovery.scopesSupported.join(" ");
          }
          return undefined;
        })();

        let client: StoredClient;
        if (target.auth?.clientId !== undefined) {
          client = {
            client_id: target.auth.clientId,
            ...(target.auth.clientSecret === undefined
              ? {}
              : { client_secret: target.auth.clientSecret }),
            redirect_uris: [redirectUri],
            token_endpoint_auth_method:
              target.auth.clientSecret !== undefined ? "client_secret_post" : "none",
          };
        } else {
          const cached =
            existing !== undefined && issuersMatch(existing.issuer, discovery.issuer)
              ? existing.clientsByRedirect?.[redirectUri]
              : undefined;
          if (cached !== undefined) {
            client = cached;
          } else {
            const registrationEndpoint = discovery.metadata.registration_endpoint;
            if (registrationEndpoint === undefined) {
              return yield* fail(
                `MCP server "${target.server}" does not support dynamic OAuth client registration; set clientId in the plugin's auth config.`,
              );
            }
            const dcrResponse = yield* fetchJson(registrationEndpoint, {
              method: "POST",
              contentType: "application/json",
              body: encodeJsonUnknown({
                redirect_uris: [redirectUri],
                client_name: "Fide",
                grant_types: ["authorization_code", "refresh_token"],
                response_types: ["code"],
                token_endpoint_auth_method: "none",
                ...(requestedScopes === undefined ? {} : { scope: requestedScopes }),
              }),
            });
            const dcrBody = parseJson(dcrResponse.text);
            if (dcrResponse.status < 200 || dcrResponse.status >= 300) {
              const oauthErr = decodeOAuthErrorBody(dcrBody);
              const detail = Option.isSome(oauthErr)
                ? (oauthErr.value.error_description ?? oauthErr.value.error)
                : `HTTP ${dcrResponse.status}`;
              return yield* fail(`OAuth client registration failed (${detail}).`);
            }
            const registered = decodeDcrResponse(dcrBody);
            if (Option.isNone(registered)) {
              return yield* fail(
                "OAuth server returned an invalid dynamic client registration response.",
              );
            }
            client = {
              client_id: registered.value.client_id,
              ...(registered.value.client_secret === undefined
                ? {}
                : { client_secret: registered.value.client_secret }),
              redirect_uris: registered.value.redirect_uris ?? [redirectUri],
              token_endpoint_auth_method: registered.value.token_endpoint_auth_method ?? "none",
            };
          }
        }

        const codeVerifier = randomBase64Url(32);
        const codeChallenge = sha256Base64Url(codeVerifier);
        const state = randomBase64Url(24);
        const flowId = randomBase64Url(16);

        const authUrl = new URL(discovery.metadata.authorization_endpoint);
        authUrl.searchParams.set("response_type", "code");
        authUrl.searchParams.set("client_id", client.client_id);
        authUrl.searchParams.set("redirect_uri", redirectUri);
        authUrl.searchParams.set("code_challenge", codeChallenge);
        authUrl.searchParams.set("code_challenge_method", "S256");
        authUrl.searchParams.set("state", state);
        authUrl.searchParams.set("resource", discovery.resource);
        if (requestedScopes !== undefined && requestedScopes !== "") {
          authUrl.searchParams.set("scope", requestedScopes);
        }
        // Google issues a refresh token only when asked with access_type=offline.
        if (
          authUrl.hostname === "accounts.google.com" &&
          !authUrl.searchParams.has("access_type")
        ) {
          authUrl.searchParams.set("access_type", "offline");
        }
        if (!isAllowedOAuthUrl(authUrl.toString())) {
          return yield* fail("Authorization endpoint URL must be HTTPS (or localhost HTTP).");
        }

        dropPendingForServer(target.plugin, target.server);
        const deferred = yield* Deferred.make<
          { readonly plugin: string; readonly server: string },
          PluginOAuthError
        >();
        const flow: PendingFlow = {
          flowId,
          state,
          plugin: target.plugin,
          server: target.server,
          url: target.url,
          redirectUri,
          codeVerifier,
          discovery,
          client,
          scope: requestedScopes,
          expiresAt: now + PENDING_FLOW_TTL_MS,
          deferred,
        };
        pendingByFlowId.set(flowId, flow);
        pendingByState.set(state, flow);

        return {
          flowId,
          authorizationUrl: authUrl.toString(),
          redirectUri,
        };
      });

      const completeFromCallback = Effect.fn("PluginOAuth.completeFromCallback")(function* (
        query: URLSearchParams,
      ) {
        const now = yield* Clock.currentTimeMillis;
        pruneExpiredFlows(now);
        const state = query.get("state");
        if (state === null || state === "") {
          return yield* fail("Missing OAuth state parameter. Start sign-in again from Fide.");
        }
        const flow = pendingByState.get(state);
        if (flow !== undefined) {
          return yield* finishFlowWithParams(flow, query);
        }
        const inFlight = inFlightByState.get(state);
        if (inFlight !== undefined) {
          return yield* Deferred.await(inFlight.deferred);
        }
        const completed = completedByState.get(state);
        if (completed !== undefined) {
          return completed.result;
        }
        return yield* fail(
          "This sign-in link has expired or was already used. Start sign-in again.",
        );
      });

      const completeFromRedirectUrl = Effect.fn("PluginOAuth.completeFromRedirectUrl")(
        function* (input: { readonly flowId: string; readonly redirectUrl: string }) {
          const now = yield* Clock.currentTimeMillis;
          pruneExpiredFlows(now);
          const flow = pendingByFlowId.get(input.flowId);
          if (flow === undefined) {
            return yield* fail("This sign-in session has expired. Start sign-in again.");
          }
          const trimmed = input.redirectUrl.trim();
          let params: URLSearchParams;
          if (URL.canParse(trimmed)) {
            params = new URL(trimmed).searchParams;
          } else if (trimmed.startsWith("?")) {
            params = new URLSearchParams(trimmed.slice(1));
          } else {
            return yield* fail("Paste the full redirect URL from your browser's address bar.");
          }
          return yield* finishFlowWithParams(flow, params);
        },
      );

      const waitForFlow = Effect.fn("PluginOAuth.waitForFlow")(function* (flowId: string) {
        const now = yield* Clock.currentTimeMillis;
        pruneExpiredFlows(now);
        const completed = completedFlows.get(flowId);
        if (completed !== undefined) {
          completedFlows.delete(flowId);
          return Result.isSuccess(completed.outcome)
            ? completed.outcome.success
            : yield* completed.outcome.failure;
        }
        const flow = pendingByFlowId.get(flowId);
        if (flow === undefined) {
          return yield* fail("This sign-in session has expired. Start sign-in again.");
        }
        const remaining = Math.max(1_000, flow.expiresAt - now);
        return yield* Deferred.await(flow.deferred).pipe(
          Effect.timeoutOrElse({
            duration: Duration.millis(remaining),
            orElse: () => {
              pendingByFlowId.delete(flow.flowId);
              pendingByState.delete(flow.state);
              return Effect.fail(fail("Sign-in timed out. Try signing in again."));
            },
          }),
        );
      });

      const signOut = Effect.fn("PluginOAuth.signOut")(function* (input: {
        readonly plugin: string;
        readonly server: string;
      }) {
        dropPendingForServer(input.plugin, input.server);
        for (const key of challengeHints.keys()) {
          if (key.startsWith(`${input.plugin}\0${input.server}\0`)) {
            challengeHints.delete(key);
          }
        }
        yield* storeLock.withPermits(1)(
          Effect.gen(function* () {
            const store = yield* readStore(input.plugin);
            const nextGrants: Record<string, StoredGrant> = {};
            for (const [key, grant] of Object.entries(store.grants)) {
              if (grant.server !== input.server) nextGrants[key] = grant;
            }
            yield* writeStore(input.plugin, { version: 1, grants: nextGrants });
          }),
        );
        yield* catalog.disconnectServer(input.plugin, input.server);
        yield* catalog.sync();
      });

      const httpClientFor = (
        target: PluginOAuthTarget,
        baseClient: HttpClient.HttpClient,
        hooks?: {
          readonly onNeedsAuth?: (info: PluginOAuthNeedsAuthInfo) => Effect.Effect<void>;
        },
      ): HttpClient.HttpClient =>
        HttpClient.makeWith<
          HttpClientError.HttpClientError,
          never,
          HttpClientError.HttpClientError,
          never
        >(
          (requestEffect) =>
            Effect.flatMap(requestEffect, (request) =>
              Effect.gen(function* () {
                const tokenResult = yield* getAccessToken(target);
                if (tokenResult.kind === "transient") {
                  return HttpClientResponse.fromWeb(
                    request,
                    new Response(tokenResult.problem, { status: 503 }),
                  );
                }
                const sentToken =
                  tokenResult.kind === "token" ? tokenResult.accessToken : undefined;
                const withToken = (token: string | undefined) =>
                  token === undefined
                    ? request
                    : HttpClientRequest.setHeader(request, "authorization", `Bearer ${token}`);

                let lastSentToken = sentToken;
                let response = yield* baseClient.execute(withToken(sentToken));
                if (response.status === 401) {
                  const challenge = parseWwwAuthenticate(response.headers["www-authenticate"]);
                  if (sentToken !== undefined) {
                    const refreshed = yield* refreshGrant(target, {
                      rejectedAccessToken: sentToken,
                      ...(challenge?.resourceMetadata === undefined
                        ? {}
                        : { resourceMetadataUrl: challenge.resourceMetadata }),
                    });
                    if (refreshed.kind === "ok") {
                      lastSentToken = refreshed.accessToken;
                      response = yield* baseClient.execute(withToken(refreshed.accessToken));
                    } else if (refreshed.kind === "transient") {
                      return HttpClientResponse.fromWeb(
                        request,
                        new Response(refreshed.problem, { status: 503 }),
                      );
                    } else {
                      yield* recordChallenge(target, challenge, 401, sentToken);
                      if (hooks?.onNeedsAuth !== undefined) {
                        yield* hooks.onNeedsAuth({
                          problem: refreshed.problem,
                          hasGrant: refreshed.hasGrant,
                        });
                      }
                      return response;
                    }
                  }
                  if (response.status === 401) {
                    const info = yield* recordChallenge(
                      target,
                      parseWwwAuthenticate(response.headers["www-authenticate"]),
                      401,
                      lastSentToken,
                    );
                    if (hooks?.onNeedsAuth !== undefined) {
                      yield* hooks.onNeedsAuth(info);
                    }
                    return response;
                  }
                }
                if (response.status === 403) {
                  const challenge = parseWwwAuthenticate(response.headers["www-authenticate"]);
                  if (challenge?.error?.toLowerCase() === "insufficient_scope") {
                    const info = yield* recordChallenge(target, challenge, 403, lastSentToken);
                    if (hooks?.onNeedsAuth !== undefined) {
                      yield* hooks.onNeedsAuth(info);
                    }
                  }
                }
                return response;
              }),
            ),
          (request) => Effect.succeed(request),
        );

      return PluginOAuth.of({
        statusForPlugin,
        oauthStateForServer,
        startSignIn,
        completeFromCallback,
        completeFromRedirectUrl,
        waitForFlow,
        signOut,
        httpClientFor,
      });
    }),
  ).pipe(
    Layer.provide(PluginRecord.layer),
    Layer.provide(PluginToolCatalog.layer),
    Layer.provide(ServerSecretStore.layer.pipe(Layer.provide(NodeCryptoLayer.layer))),
  );
}

/** HTTP callback route for browser PKCE sign-ins to remote plugin MCP servers. */
export const layerCallbackRoute = Layer.unwrap(
  Effect.gen(function* () {
    const oauth = yield* PluginOAuth;
    return HttpRouter.add(
      "GET",
      PLUGIN_OAUTH_CALLBACK_PATH,
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const url = HttpServerRequest.toURL(request);
        const query = Option.isSome(url) ? url.value.searchParams : new URLSearchParams();
        return yield* oauth.completeFromCallback(query).pipe(
          Effect.map(({ plugin, server }) => {
            const label = server === plugin ? plugin : `${plugin}/${server}`;
            return HttpServerResponse.text(
              renderCallbackPage(
                `Signed in to ${label}`,
                `Agents on this environment can now use ${label}.`,
              ),
              { contentType: "text/html; charset=utf-8", headers: PAGE_HEADERS },
            );
          }),
          Effect.catch((error) =>
            Effect.succeed(
              HttpServerResponse.text(renderCallbackPage("Sign-in failed", error.message), {
                status: 400,
                contentType: "text/html; charset=utf-8",
                headers: PAGE_HEADERS,
              }),
            ),
          ),
        );
      }),
    );
  }),
).pipe(Layer.provide(PluginOAuth.layer));
