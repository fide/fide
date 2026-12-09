import {
  FIDE_CLIENT_DEFAULT_TURN_LIMIT_SECONDS,
  ProjectId,
  type AuthMcpClientAccess,
  type FideClientThreadVisibility,
  type FideEnvironmentApiKey,
  type FideProjectA2ACard,
  type ModelSelection,
} from "@t3tools/contracts";
import * as ByteSize from "effect/ByteSize";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";

import packageJson from "../../../package.json" with { type: "json" };
import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as SessionStore from "../../auth/SessionStore.ts";
import { requestUrl } from "../../requestUrl.ts";
import { OAuthAudienceStore } from "../auth/OAuthAudienceStore.ts";
// `../client/*` is reserved for forge UI entries by lint, so name the folder from `src/`.
import {
  ClientAccessStore,
  isFideEnvironmentApiKey,
  type KeyDenialReason,
} from "../../fide/client/ClientAccessStore.ts";
import { HeadlessTurnRunner } from "../../fide/client/HeadlessTurnRunner.ts";
import { mcpKeyCredentialId } from "../../fide/client/McpKeyAuth.ts";
import { SandboxActivity } from "../SandboxActivity.ts";
import {
  A2A_ERROR_CODES,
  A2A_PROTOCOL_VERSION,
  A2A_VERSION_HEADER,
  JsonRpcRequest,
  errorInfo,
  isA2AMethod,
  rpcErrorResponse,
  type A2AMethod,
  type AgentCard,
  type JsonRpcId,
} from "./A2AProtocol.ts";
import { sendMessage, sendStreamingMessage, subscribeToTask } from "./A2AStreamAdapter.ts";
import { cancelTask, getTask, listTasks } from "./A2ATasks.ts";

export const A2A_API_PATH_PREFIX = "/a2a/";

const JSON_RPC_ROUTE = `${A2A_API_PATH_PREFIX}:projectId` as const;
const AGENT_CARD_PATH_SUFFIX = "/.well-known/agent-card.json";
const JSON_RPC_MAX_BODY_BYTES = 256 * 1024;
const NO_STORE = { "cache-control": "no-store" } as const;
const API_KEY_SCHEME = "apiKey";
const BEARER_SCHEME = "bearer";
const OAUTH2_SCHEME = "oauth2";
const READ_ONLY_A2A_METHODS = new Set<A2AMethod>(["GetTask", "ListTasks", "SubscribeToTask"]);

export type A2ACaller =
  | {
      readonly kind: "key";
      readonly key: FideEnvironmentApiKey;
      readonly accessLevel: AuthMcpClientAccess;
      readonly threadVisibility: FideClientThreadVisibility;
      readonly turnLimitSeconds: number;
      /** Overrides the project's default model for threads this caller starts. */
      readonly modelSelection: ModelSelection | undefined;
      readonly credentialId: string;
    }
  | {
      readonly kind: "oauth";
      readonly sessionId: string;
      readonly accessLevel: AuthMcpClientAccess;
      readonly threadVisibility: FideClientThreadVisibility;
      readonly turnLimitSeconds: number;
      readonly modelSelection: undefined;
      readonly credentialId: string;
    };

const decodeJsonRpcRequest = Schema.decodeUnknownOption(JsonRpcRequest);

/** An authenticated, version-checked JSON-RPC call for one project. */
export interface A2ACall {
  readonly projectId: ProjectId;
  /** The project's Agent Card, which is enabled. */
  readonly card: FideProjectA2ACard;
  readonly caller: A2ACaller;
  readonly id: JsonRpcId;
  readonly params: unknown;
}

/** Answers one A2A method with a JSON-RPC result or error, or an SSE stream for streaming ones. */
export type A2AMethodHandler = (
  call: A2ACall,
) => Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  never,
  HeadlessTurnRunner | ClientAccessStore
>;

const methodHandlers: { readonly [M in A2AMethod]: A2AMethodHandler } = {
  SendMessage: sendMessage,
  SendStreamingMessage: sendStreamingMessage,
  GetTask: getTask,
  ListTasks: listTasks,
  CancelTask: cancelTask,
  SubscribeToTask: subscribeToTask,
};

const httpError = (
  status: number,
  code: string,
  message: string,
  extraHeaders?: Record<string, string>,
) =>
  HttpServerResponse.jsonUnsafe(
    { error: { code, message } },
    { status, headers: { ...NO_STORE, ...extraHeaders } },
  );

const protectedResourceMetadataUrl = (origin: string, projectId: ProjectId) =>
  `${origin}/.well-known/oauth-protected-resource${A2A_API_PATH_PREFIX}${encodeURIComponent(projectId)}`;

const unauthorized = (message: string, resourceMetadataUrl?: string) =>
  httpError(401, "UNAUTHORIZED", message, {
    "www-authenticate":
      resourceMetadataUrl === undefined
        ? 'Bearer realm="fide-a2a"'
        : `Bearer realm="fide-a2a", resource_metadata="${resourceMetadataUrl}"`,
  });

const browserOriginForbidden = () =>
  httpError(
    403,
    "BROWSER_ORIGIN_FORBIDDEN",
    "The A2A endpoint must be called from a server backend, not a browser.",
  );

const notEnabled = () => httpError(404, "A2A_NOT_ENABLED", "A2A is not enabled for this project.");

const projectIdFromPath = (url: string): ProjectId | null => {
  const segments = (url.split("?", 1)[0] ?? "").split("/").filter((segment) => segment !== "");
  // /a2a/:projectId[/...]
  const raw = segments[0] === "a2a" ? segments[1] : undefined;
  if (raw === undefined) return null;
  try {
    return ProjectId.make(decodeURIComponent(raw));
  } catch {
    return null;
  }
};

const presentedKey = (headers: Record<string, string | undefined>): string | null => {
  const apiKey = headers["x-api-key"]?.trim();
  if (apiKey) return apiKey;
  const auth = headers["authorization"]?.trim();
  if (auth?.toLowerCase().startsWith("bearer ")) {
    const token = auth.slice(7).trim();
    return token.length > 0 ? token : null;
  }
  return null;
};

/** Store failures (a corrupt record file) surface as 500s rather than quietly reading as "off". */
const loadEnabledCard = Effect.fn("A2AServer.loadEnabledCard")(function* (projectId: ProjectId) {
  const store = yield* ClientAccessStore;
  const card = yield* store.getA2ACard(projectId);
  return Option.filter(card, (candidate) => candidate.enabled);
});

const keyDenied = (reason: KeyDenialReason, metadataUrl: string | undefined) =>
  reason === "disabled"
    ? unauthorized("This Environment API key is disabled.", metadataUrl)
    : reason === "protocol-not-enabled"
      ? httpError(403, "PROTOCOL_NOT_ENABLED", "This Environment API key is not enabled for A2A.")
      : httpError(
          403,
          "PROJECT_NOT_IN_SCOPE",
          "This Environment API key does not cover this project.",
        );

const authenticateCaller = Effect.fn("A2AServer.authenticateCaller")(function* (
  projectId: ProjectId,
) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const origin = Option.getOrUndefined(Option.map(requestUrl(request), (url) => url.origin));
  const metadataUrl =
    origin === undefined ? undefined : protectedResourceMetadataUrl(origin, projectId);
  const secret = presentedKey(request.headers);
  if (secret === null) {
    return {
      ok: false as const,
      response: unauthorized("Missing Environment API key or OAuth token.", metadataUrl),
    };
  }
  if (isFideEnvironmentApiKey(secret)) {
    const store = yield* ClientAccessStore;
    const verified = yield* store.verifyKey({ presented: secret, protocol: "a2a", projectId });
    if (!verified.ok) {
      return {
        ok: false as const,
        response:
          verified.reason === "invalid"
            ? unauthorized("Invalid Environment API key.", metadataUrl)
            : keyDenied(verified.reason, metadataUrl),
      };
    }
    const key = verified.key;
    return {
      ok: true as const,
      caller: {
        kind: "key" as const,
        key,
        accessLevel: key.accessLevel,
        threadVisibility: key.threadVisibility,
        turnLimitSeconds: key.turnLimitSeconds,
        modelSelection: key.modelSelection,
        credentialId: mcpKeyCredentialId(key.id),
      } satisfies A2ACaller,
    };
  }
  // OAuth Bearer token: must be bound to this exact project's A2A audience in OAuthAudienceStore.
  const envAuth = yield* Effect.serviceOption(EnvironmentAuth.EnvironmentAuth);
  const audienceStore = yield* Effect.serviceOption(OAuthAudienceStore);
  if (Option.isSome(envAuth) && Option.isSome(audienceStore)) {
    const client = yield* envAuth.value.authenticateMcpClient(request).pipe(Effect.option);
    if (Option.isSome(client)) {
      const grantResult = yield* audienceStore.value
        .get(client.value.sessionId)
        .pipe(Effect.result);
      if (grantResult._tag === "Failure") {
        return {
          ok: false as const,
          response: HttpServerResponse.jsonUnsafe(
            { error: grantResult.failure.problem },
            { status: 500 },
          ),
        };
      }
      const grant = grantResult.success;
      if (
        Option.isSome(grant) &&
        grant.value.audience.kind === "a2a" &&
        grant.value.audience.projectId === projectId &&
        (grant.value.projectIds === null || grant.value.projectIds.includes(projectId))
      ) {
        return {
          ok: true as const,
          caller: {
            kind: "oauth" as const,
            sessionId: client.value.sessionId,
            accessLevel: client.value.access,
            threadVisibility: "own-threads" as const,
            turnLimitSeconds: FIDE_CLIENT_DEFAULT_TURN_LIMIT_SECONDS,
            modelSelection: undefined,
            credentialId: `session:${client.value.sessionId}`,
          } satisfies A2ACaller,
        };
      }
    }
  }
  return {
    ok: false as const,
    response: unauthorized("Invalid Environment API key or OAuth token.", metadataUrl),
  };
});

/** Resolves the guards every A2A route shares: no browser origin and a project with an enabled Agent Card. */
const guardProject = Effect.fn("A2AServer.guardProject")(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (request.headers["origin"] !== undefined) {
    return { ok: false as const, response: browserOriginForbidden() };
  }
  const projectId = projectIdFromPath(request.url);
  if (projectId === null) return { ok: false as const, response: notEnabled() };
  const card = yield* loadEnabledCard(projectId);
  if (Option.isNone(card)) return { ok: false as const, response: notEnabled() };
  return { ok: true as const, projectId, card: card.value };
});

const requestedVersion = (request: HttpServerRequest.HttpServerRequest): string => {
  const header = request.headers[A2A_VERSION_HEADER]?.trim();
  if (header) return header;
  const url = requestUrl(request);
  return Option.isSome(url) ? (url.value.searchParams.get("A2A-Version")?.trim() ?? "") : "";
};

const idOf = (body: unknown): JsonRpcId => {
  if (typeof body !== "object" || body === null || !("id" in body)) return null;
  const id = body.id;
  return typeof id === "string" || typeof id === "number" ? id : null;
};

const readBody = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const declared = Number(request.headers["content-length"]);
  if (Number.isFinite(declared) && declared > JSON_RPC_MAX_BODY_BYTES) {
    return { ok: false as const, tooLarge: true };
  }
  return yield* request.text.pipe(
    Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(JSON_RPC_MAX_BODY_BYTES)),
    Effect.map((text) => ({ ok: true as const, text })),
    Effect.catch((error) =>
      Effect.succeed({
        ok: false as const,
        tooLarge:
          error.reason._tag === "RequestParseError" && error.reason.reason === "BodyTooLarge",
      }),
    ),
  );
});

const parseJson = (text: string): Option.Option<unknown> => {
  try {
    return Option.some(JSON.parse(text) as unknown);
  } catch {
    return Option.none();
  }
};

/** POST /a2a/:projectId — the A2A v1.0 JSON-RPC binding. */
const jsonRpcHandler = Effect.gen(function* () {
  const guard = yield* guardProject();
  if (!guard.ok) return guard.response;
  const auth = yield* authenticateCaller(guard.projectId);
  if (!auth.ok) return auth.response;

  const body = yield* readBody;
  if (!body.ok) {
    return body.tooLarge
      ? httpError(
          413,
          "BODY_TOO_LARGE",
          `Request bodies are limited to ${JSON_RPC_MAX_BODY_BYTES} bytes.`,
        )
      : rpcErrorResponse(null, {
          code: A2A_ERROR_CODES.parseError,
          message: "Could not read the request body.",
        });
  }
  const json = parseJson(body.text);
  if (Option.isNone(json)) {
    return rpcErrorResponse(null, {
      code: A2A_ERROR_CODES.parseError,
      message: "Request body is not valid JSON.",
    });
  }

  const request = yield* HttpServerRequest.HttpServerRequest;
  const version = requestedVersion(request);
  // The spec reads a missing version as 0.3, which Fide does not serve.
  if (version !== A2A_PROTOCOL_VERSION) {
    return rpcErrorResponse(idOf(json.value), {
      code: A2A_ERROR_CODES.versionNotSupported,
      message: `A2A version ${version === "" ? "0.3 (no A2A-Version sent)" : version} is not supported; send A2A-Version: ${A2A_PROTOCOL_VERSION}.`,
      data: [
        errorInfo({
          reason: "VERSION_NOT_SUPPORTED",
          domain: "a2a-protocol.org",
          metadata: { supportedVersions: A2A_PROTOCOL_VERSION },
        }),
      ],
    });
  }

  const call = decodeJsonRpcRequest(json.value);
  if (Option.isNone(call)) {
    return rpcErrorResponse(idOf(json.value), {
      code: A2A_ERROR_CODES.invalidRequest,
      message: "Request is not a JSON-RPC 2.0 request.",
    });
  }
  const { id, method, params } = call.value;
  if (!isA2AMethod(method)) {
    return rpcErrorResponse(id, {
      code: A2A_ERROR_CODES.methodNotFound,
      message: `Method ${method} is not supported by this A2A server.`,
    });
  }
  if (auth.caller.accessLevel === "read-only" && !READ_ONLY_A2A_METHODS.has(method)) {
    return rpcErrorResponse(id, {
      code: A2A_ERROR_CODES.unsupportedOperation,
      message: "Read-only credentials can only call GetTask, ListTasks, and SubscribeToTask.",
      data: [errorInfo({ reason: "ACCESS_DENIED" })],
    });
  }
  return yield* methodHandlers[method]({
    projectId: guard.projectId,
    card: guard.card,
    caller: auth.caller,
    id,
    params,
  });
});

const agentCard = (card: FideProjectA2ACard, endpoint: string, origin: string): AgentCard => ({
  name: card.title,
  description: card.description,
  supportedInterfaces: [
    { url: endpoint, protocolBinding: "JSONRPC", protocolVersion: A2A_PROTOCOL_VERSION },
  ],
  provider: { url: "https://fide.work", organization: "Fide" },
  version: packageJson.version,
  capabilities: { streaming: true, pushNotifications: false, extendedAgentCard: false },
  securitySchemes: {
    [API_KEY_SCHEME]: {
      apiKeySecurityScheme: {
        description: "An Environment API key for this project.",
        location: "header",
        name: "x-api-key",
      },
    },
    [BEARER_SCHEME]: {
      httpAuthSecurityScheme: {
        description: "An Environment API key for this project, sent as a bearer token.",
        scheme: "Bearer",
      },
    },
    [OAUTH2_SCHEME]: {
      oauth2SecurityScheme: {
        description: "OAuth 2.1 authorization code with PKCE for this project's A2A endpoint.",
        flows: {
          authorizationCode: {
            authorizationUrl: `${origin}/oauth/authorize`,
            tokenUrl: `${origin}/oauth/token`,
            scopes: {
              "orchestration:read": "Read tasks and subscribe to updates",
              "orchestration:operate": "Send messages and manage tasks",
            },
            pkceRequired: true,
          },
        },
        oauth2MetadataUrl: `${origin}/.well-known/oauth-authorization-server`,
      },
    },
  },
  securityRequirements: [
    { schemes: { [API_KEY_SCHEME]: { list: [] } } },
    { schemes: { [BEARER_SCHEME]: { list: [] } } },
    { schemes: { [OAUTH2_SCHEME]: { list: [] } } },
  ],
  defaultInputModes: ["text/plain"],
  defaultOutputModes: ["text/plain"],
  skills: [
    {
      id: "chat",
      name: card.title,
      description: card.description,
      tags: ["chat"],
    },
  ],
});

const jsonRpcGetHandler = Effect.gen(function* () {
  const guard = yield* guardProject();
  if (!guard.ok) return guard.response;
  const cardPath = `${A2A_API_PATH_PREFIX}${encodeURIComponent(guard.projectId)}${AGENT_CARD_PATH_SUFFIX}`;
  return httpError(
    405,
    "METHOD_NOT_ALLOWED",
    `This is the A2A JSON-RPC endpoint. To fetch the Agent Card, use GET ${cardPath}.`,
    { allow: "POST, OPTIONS" },
  );
});

/** GET /a2a/:projectId/.well-known/agent-card.json — served before clients know the version. */
const agentCardHandler = Effect.gen(function* () {
  const guard = yield* guardProject();
  if (!guard.ok) return guard.response;
  if (guard.card.requireAuthForCard) {
    const auth = yield* authenticateCaller(guard.projectId);
    if (!auth.ok) return auth.response;
  }
  const request = yield* HttpServerRequest.HttpServerRequest;
  const url = requestUrl(request);
  if (Option.isNone(url)) {
    return httpError(
      400,
      "INVALID_REQUEST",
      "Could not determine the request URL from its Host header.",
    );
  }
  const endpoint = `${url.value.origin}${A2A_API_PATH_PREFIX}${encodeURIComponent(guard.projectId)}`;
  return HttpServerResponse.jsonUnsafe(agentCard(guard.card, endpoint, url.value.origin), {
    status: 200,
    headers: NO_STORE,
  });
});

/** GET /.well-known/oauth-protected-resource/a2a/:projectId — RFC 9728 metadata. */
const protectedResourceMetadataHandler = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (request.headers["origin"] !== undefined) return browserOriginForbidden();
  const url = requestUrl(request);
  if (Option.isNone(url)) {
    return httpError(
      400,
      "INVALID_REQUEST",
      "Could not determine the request URL from its Host header.",
    );
  }
  const segments = url.value.pathname.split("/").filter((s) => s !== "");
  const raw =
    segments[0] === ".well-known" &&
    segments[1] === "oauth-protected-resource" &&
    segments[2] === "a2a"
      ? segments[3]
      : undefined;
  if (raw === undefined) return notEnabled();
  const decoded = yield* Effect.try({
    try: () => ProjectId.make(decodeURIComponent(raw)),
    catch: () => "malformed project id",
  }).pipe(Effect.option);
  if (Option.isNone(decoded)) return notEnabled();
  const projectId = decoded.value;
  const card = yield* loadEnabledCard(projectId);
  if (Option.isNone(card)) return notEnabled();
  const resource = `${url.value.origin}${A2A_API_PATH_PREFIX}${encodeURIComponent(projectId)}`;
  return HttpServerResponse.jsonUnsafe(
    {
      resource,
      authorization_servers: [url.value.origin],
      bearer_methods_supported: ["header"],
    },
    { status: 200, headers: NO_STORE },
  );
});

/** Browsers are refused before CORS, so preflights get no CORS headers. */
const preflightHandler = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  return request.headers["origin"] !== undefined
    ? browserOriginForbidden()
    : HttpServerResponse.empty({
        status: 204,
        headers: { ...NO_STORE, allow: "GET, POST, OPTIONS" },
      });
});

const failLoudly = <E, R>(handler: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>) =>
  handler.pipe(
    Effect.catch((error) =>
      Effect.logError("A2A request failed", error).pipe(
        // The cause can name host paths, so callers get a generic message and the log keeps detail.
        Effect.as(httpError(500, "INTERNAL_ERROR", "The A2A server could not read its settings.")),
      ),
    ),
  );

const provideIfPresent =
  <I, S>(key: Context.Key<I, S>, service: Option.Option<S>) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Option.isSome(service) ? Effect.provideService(effect, key, service.value) : effect;

export const routeLayer = Layer.unwrap(
  Effect.gen(function* () {
    const store = yield* ClientAccessStore;
    const runner = yield* HeadlessTurnRunner;
    const sandboxActivity = yield* Effect.serviceOption(SandboxActivity);
    const environmentAuth = yield* Effect.serviceOption(EnvironmentAuth.EnvironmentAuth);
    const audienceStore = yield* Effect.serviceOption(OAuthAudienceStore);
    const sessionStore = yield* Effect.serviceOption(SessionStore.SessionStore);
    const provide = <E>(
      handler: Effect.Effect<
        HttpServerResponse.HttpServerResponse,
        E,
        ClientAccessStore | HeadlessTurnRunner | HttpServerRequest.HttpServerRequest
      >,
    ) =>
      failLoudly(handler).pipe(
        Effect.provideService(ClientAccessStore, store),
        Effect.provideService(HeadlessTurnRunner, runner),
        provideIfPresent(SandboxActivity, sandboxActivity),
        provideIfPresent(EnvironmentAuth.EnvironmentAuth, environmentAuth),
        provideIfPresent(OAuthAudienceStore, audienceStore),
        provideIfPresent(SessionStore.SessionStore, sessionStore),
      );

    return Layer.mergeAll(
      HttpRouter.add("POST", JSON_RPC_ROUTE, provide(jsonRpcHandler)),
      HttpRouter.add("GET", JSON_RPC_ROUTE, provide(jsonRpcGetHandler)),
      HttpRouter.add(
        "GET",
        `${JSON_RPC_ROUTE}${AGENT_CARD_PATH_SUFFIX}`,
        provide(agentCardHandler),
      ),
      HttpRouter.add(
        "GET",
        "/.well-known/oauth-protected-resource/a2a/:projectId",
        provide(protectedResourceMetadataHandler),
      ),
      HttpRouter.add("OPTIONS", JSON_RPC_ROUTE, preflightHandler),
      HttpRouter.add("OPTIONS", `${JSON_RPC_ROUTE}${AGENT_CARD_PATH_SUFFIX}`, preflightHandler),
    );
  }),
);
