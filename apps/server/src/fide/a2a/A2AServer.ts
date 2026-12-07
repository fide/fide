import {
  ProjectId,
  type FideClientA2ASettings,
  type FideClientKey,
  type FideClientProjectEntry,
} from "@t3tools/contracts";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";

import packageJson from "../../../package.json" with { type: "json" };
import { requestUrl } from "../../requestUrl.ts";
// `../client/*` is reserved for forge UI entries by lint, so name the folder from `src/`.
import { ClientAccessStore } from "../../fide/client/ClientAccessStore.ts";
import { HeadlessTurnRunner } from "../../fide/client/HeadlessTurnRunner.ts";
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

export const A2A_API_PATH_PREFIX = "/api/a2a/";

const JSON_RPC_MAX_BODY_BYTES = 256 * 1024;
const NO_STORE = { "cache-control": "no-store" } as const;
const API_KEY_SCHEME = "apiKey";
const BEARER_SCHEME = "bearer";

const decodeJsonRpcRequest = Schema.decodeUnknownOption(JsonRpcRequest);

/** A project whose Client API is on and which has A2A settings. */
type A2AProject = FideClientProjectEntry & { readonly a2a: FideClientA2ASettings };

/** An authenticated, version-checked JSON-RPC call for one project. */
export interface A2ACall {
  readonly projectId: ProjectId;
  readonly project: A2AProject;
  readonly key: FideClientKey;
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

const unauthorized = (message: string) =>
  httpError(401, "UNAUTHORIZED", message, {
    "www-authenticate": 'Bearer realm="fide-a2a"',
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
  // /api/a2a/:projectId[/...]
  const raw = segments[0] === "api" && segments[1] === "a2a" ? segments[2] : undefined;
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
const loadA2AProject = Effect.fn("A2AServer.loadA2AProject")(function* (projectId: ProjectId) {
  const store = yield* ClientAccessStore;
  const entry = yield* store.get(projectId);
  if (Option.isNone(entry) || !entry.value.enabled || entry.value.a2a === undefined) {
    return Option.none<A2AProject>();
  }
  return Option.some({ ...entry.value, a2a: entry.value.a2a });
});

const authenticateKey = Effect.fn("A2AServer.authenticateKey")(function* (projectId: ProjectId) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const secret = presentedKey(request.headers);
  if (secret === null)
    return { ok: false as const, response: unauthorized("Missing project API key.") };
  const store = yield* ClientAccessStore;
  const key = yield* store.authenticate(projectId, secret);
  if (Option.isNone(key))
    return { ok: false as const, response: unauthorized("Invalid project API key.") };
  return { ok: true as const, key: key.value };
});

/** Resolves the guards every A2A route shares: no browser origin, an A2A project, and a URL. */
const guardProject = Effect.fn("A2AServer.guardProject")(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (request.headers["origin"] !== undefined) {
    return { ok: false as const, response: browserOriginForbidden() };
  }
  const projectId = projectIdFromPath(request.url);
  if (projectId === null) return { ok: false as const, response: notEnabled() };
  const project = yield* loadA2AProject(projectId);
  if (Option.isNone(project)) return { ok: false as const, response: notEnabled() };
  return { ok: true as const, projectId, project: project.value };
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

/** POST /api/a2a/:projectId — the A2A v1.0 JSON-RPC binding. */
const jsonRpcHandler = Effect.gen(function* () {
  const guard = yield* guardProject();
  if (!guard.ok) return guard.response;
  const auth = yield* authenticateKey(guard.projectId);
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
  return yield* methodHandlers[method]({
    projectId: guard.projectId,
    project: guard.project,
    key: auth.key,
    id,
    params,
  });
});

const agentCard = (project: A2AProject, endpoint: string): AgentCard => ({
  name: project.a2a.title,
  description: project.a2a.description,
  supportedInterfaces: [
    { url: endpoint, protocolBinding: "JSONRPC", protocolVersion: A2A_PROTOCOL_VERSION },
  ],
  provider: { url: "https://fide.work", organization: "Fide" },
  version: packageJson.version,
  capabilities: { streaming: true, pushNotifications: false, extendedAgentCard: false },
  securitySchemes: {
    [API_KEY_SCHEME]: {
      apiKeySecurityScheme: {
        description: "A Server API key for this project.",
        location: "header",
        name: "x-api-key",
      },
    },
    [BEARER_SCHEME]: {
      httpAuthSecurityScheme: {
        description: "A Server API key for this project, sent as a bearer token.",
        scheme: "Bearer",
      },
    },
  },
  securityRequirements: [
    { schemes: { [API_KEY_SCHEME]: { list: [] } } },
    { schemes: { [BEARER_SCHEME]: { list: [] } } },
  ],
  defaultInputModes: ["text/plain"],
  defaultOutputModes: ["text/plain"],
  skills: [
    {
      id: "chat",
      name: project.a2a.title,
      description: project.a2a.description,
      tags: ["chat"],
    },
  ],
});

/** GET /api/a2a/:projectId/.well-known/agent-card.json — served before clients know the version. */
const agentCardHandler = Effect.gen(function* () {
  const guard = yield* guardProject();
  if (!guard.ok) return guard.response;
  if (guard.project.a2a.requireAuthForCard) {
    const auth = yield* authenticateKey(guard.projectId);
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
  return HttpServerResponse.jsonUnsafe(agentCard(guard.project, endpoint), {
    status: 200,
    headers: NO_STORE,
  });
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

export const routeLayer = Layer.unwrap(
  Effect.gen(function* () {
    const store = yield* ClientAccessStore;
    const runner = yield* HeadlessTurnRunner;
    const sandboxActivity = yield* Effect.serviceOption(SandboxActivity);
    const provide = <E>(
      handler: Effect.Effect<
        HttpServerResponse.HttpServerResponse,
        E,
        ClientAccessStore | HeadlessTurnRunner | HttpServerRequest.HttpServerRequest
      >,
    ) => {
      const provided = failLoudly(handler).pipe(
        Effect.provideService(ClientAccessStore, store),
        Effect.provideService(HeadlessTurnRunner, runner),
      );
      return Option.isSome(sandboxActivity)
        ? provided.pipe(Effect.provideService(SandboxActivity, sandboxActivity.value))
        : provided;
    };

    return Layer.mergeAll(
      HttpRouter.add("POST", "/api/a2a/:projectId", provide(jsonRpcHandler)),
      HttpRouter.add(
        "GET",
        "/api/a2a/:projectId/.well-known/agent-card.json",
        provide(agentCardHandler),
      ),
      HttpRouter.add("OPTIONS", "/api/a2a/:projectId", preflightHandler),
      HttpRouter.add(
        "OPTIONS",
        "/api/a2a/:projectId/.well-known/agent-card.json",
        preflightHandler,
      ),
    );
  }),
);
