import { ProjectId, ThreadId, type FideEnvironmentApiKey } from "@t3tools/contracts";
import * as ByteSize from "effect/ByteSize";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";

import { eventStreamResponse } from "../../eventStreamResponse.ts";
import { SandboxActivity } from "../SandboxActivity.ts";
import { ClientAccessStore, keyAccessDenial, type KeyDenialReason } from "./ClientAccessStore.ts";
import { ClientTokenError, ClientTokenService } from "./ClientTokenService.ts";
import { type HeadlessStreamEvent } from "./HeadlessStreamProjector.ts";
import { HeadlessTurnError, HeadlessTurnRunner } from "./HeadlessTurnRunner.ts";
import { mcpKeyCredentialId } from "./McpKeyAuth.ts";

export const CLIENT_API_PATH_PREFIX = "/api/client/";

const JSON_MAX_BODY_BYTES = 256 * 1024;
const NO_STORE = { "cache-control": "no-store" } as const;

const MintTokenBody = Schema.Struct({
  threadId: Schema.optional(Schema.String),
  title: Schema.optional(Schema.String),
  ttlSeconds: Schema.optional(Schema.Number),
  metadata: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
});
const decodeMintTokenBody = Schema.decodeUnknownEffect(MintTokenBody);

const SendMessageBody = Schema.Struct({
  text: Schema.String,
  messageId: Schema.optional(Schema.String),
  metadata: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
});
const decodeSendMessageBody = Schema.decodeUnknownEffect(SendMessageBody);

const jsonError = (
  status: number,
  code: string,
  message: string,
  extraHeaders?: Record<string, string>,
) =>
  HttpServerResponse.jsonUnsafe(
    { error: { code, message } },
    { status, headers: { ...NO_STORE, ...extraHeaders } },
  );

const parsePathSegments = (url: string): ReadonlyArray<string> => {
  const pathname = url.split("?", 2)[0] ?? "";
  return pathname
    .split("/")
    .filter((segment) => segment.length > 0)
    .map((segment) => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment;
      }
    });
};

const extractProjectId = (url: string): ProjectId | null => {
  const segments = parsePathSegments(url);
  // /api/client/:projectId/...
  if (segments[0] !== "api" || segments[1] !== "client" || !segments[2]) return null;
  return ProjectId.make(segments[2]);
};

const extractProjectAndThreadIds = (
  url: string,
): { readonly projectId: ProjectId; readonly threadId: ThreadId } | null => {
  const segments = parsePathSegments(url);
  // /api/client/:projectId/threads/:threadId/...
  if (
    segments[0] !== "api" ||
    segments[1] !== "client" ||
    !segments[2] ||
    segments[3] !== "threads" ||
    !segments[4]
  ) {
    return null;
  }
  return {
    projectId: ProjectId.make(segments[2]),
    threadId: ThreadId.make(segments[4]),
  };
};

const extractBearerOrApiKey = (headers: Record<string, string | undefined>): string | null => {
  const apiKey = headers["x-api-key"]?.trim();
  if (apiKey) return apiKey;
  const auth = headers["authorization"]?.trim();
  if (auth && auth.toLowerCase().startsWith("bearer ")) {
    const token = auth.slice(7).trim();
    return token.length > 0 ? token : null;
  }
  return null;
};

const extractBearerToken = (headers: Record<string, string | undefined>): string | null => {
  const auth = headers["authorization"]?.trim();
  if (!auth || !auth.toLowerCase().startsWith("bearer ")) return null;
  const token = auth.slice(7).trim();
  return token.length > 0 ? token : null;
};

const readJsonBody = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  return yield* request.json.pipe(
    Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(JSON_MAX_BODY_BYTES)),
    Effect.option,
  );
});

const corsHeadersForOrigin = (origin: string): Record<string, string> => ({
  "access-control-allow-origin": origin,
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "authorization, content-type",
  "access-control-max-age": "600",
  vary: "Origin",
});

const storeFailure = (cause: unknown) =>
  Effect.logError("Client API could not read its access record.", cause).pipe(
    Effect.as(
      jsonError(500, "INTERNAL_ERROR", "The Client API could not read its access settings."),
    ),
  );

const keyDenialResponse = (reason: KeyDenialReason, corsHeaders: Record<string, string>) =>
  reason === "disabled"
    ? jsonError(401, "KEY_DISABLED", "This Environment API key is disabled.", corsHeaders)
    : reason === "protocol-not-enabled"
      ? jsonError(
          403,
          "PROTOCOL_NOT_ENABLED",
          "This Environment API key is not enabled for the Client SDK.",
          corsHeaders,
        )
      : jsonError(
          403,
          "PROJECT_NOT_IN_SCOPE",
          "This Environment API key does not cover this project.",
          corsHeaders,
        );

const originNotAllowed = (corsHeaders: Record<string, string>) =>
  jsonError(
    403,
    "ORIGIN_NOT_ALLOWED",
    "Request origin is not allowed for this Environment API key.",
    corsHeaders,
  );

/**
 * CORS headers for `origin` while any enabled Client SDK key covering the project lists it, else
 * none. Preflights are refused without them; token errors just go out unreadable to other origins.
 */
const projectCorsHeaders = Effect.fn("ClientApiServer.projectCorsHeaders")(function* (
  projectId: ProjectId,
  origin: string | undefined,
) {
  if (origin === undefined) {
    return { ok: true as const, allowed: true, headers: {} as Record<string, string> };
  }
  const store = yield* ClientAccessStore;
  const allowed = yield* store.isOriginAllowedForProject(projectId, origin).pipe(Effect.result);
  if (allowed._tag === "Failure") {
    return { ok: false as const, response: yield* storeFailure(allowed.failure) };
  }
  return {
    ok: true as const,
    allowed: allowed.success,
    headers: allowed.success ? corsHeadersForOrigin(origin) : ({} as Record<string, string>),
  };
});

const tokenErrorResponse = (error: ClientTokenError, corsHeaders: Record<string, string>) =>
  jsonError(error.code === "SIGNING_KEY_ERROR" ? 500 : 401, error.code, error.message, corsHeaders);

const turnErrorResponse = (error: HeadlessTurnError, corsHeaders: Record<string, string>) => {
  const status =
    error.code === "PROJECT_NOT_FOUND" ||
    error.code === "THREAD_NOT_FOUND" ||
    error.code === "RUN_NOT_FOUND"
      ? 404
      : error.code === "ACCESS_DENIED" || error.code === "PROVIDER_NOT_ALLOWED"
        ? 403
        : error.code === "THREAD_BUSY" || error.code === "NO_ACTIVE_RUN"
          ? 409
          : error.code === "MODEL_NOT_CONFIGURED" || error.code === "RUNTIME_MODE_UNSUPPORTED"
            ? 422
            : error.code === "PERSONAL_OAUTH_CONCURRENCY_LIMIT"
              ? 429
              : 500;
  return jsonError(status, error.code, error.message, corsHeaders);
};

const encodeHeadlessEvent = (event: HeadlessStreamEvent) => Effect.succeed(JSON.stringify(event));

const makeRevocableSseResponse = Effect.fn("ClientApiServer.makeRevocableSseResponse")(
  function* (input: {
    readonly store: ClientAccessStore["Service"];
    readonly keyId: string;
    readonly events: Stream.Stream<HeadlessStreamEvent>;
    readonly corsHeaders: Record<string, string>;
  }) {
    const revoked = yield* Deferred.make<void>();
    const unsubscribe = input.store.onAccessRevoked((event) => {
      if (event.kind === "key-revoked" && event.keyId === input.keyId) {
        Deferred.doneUnsafe(revoked, Effect.void);
      }
    });
    const revocableStream = input.events.pipe(
      Stream.interruptWhen(Deferred.await(revoked)),
      Stream.ensuring(Effect.sync(unsubscribe)),
    );
    const response = eventStreamResponse(revocableStream, encodeHeadlessEvent);
    return HttpServerResponse.setHeaders(response, input.corsHeaders);
  },
);

const noteSandboxActivity = Effect.gen(function* () {
  const activity = yield* Effect.serviceOption(SandboxActivity);
  if (Option.isSome(activity)) {
    activity.value.noteUserAction();
  }
});

/** POST /api/client/:projectId/tokens — server-to-server only (`403` on browser `Origin`). */
const mintTokenHandler = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (request.headers["origin"] !== undefined) {
    return jsonError(
      403,
      "BROWSER_ORIGIN_FORBIDDEN",
      "Token minting must be called from a server backend, not a browser.",
    );
  }
  const projectId = extractProjectId(request.url);
  if (projectId === null) {
    return jsonError(400, "INVALID_REQUEST", "Missing projectId.");
  }
  const apiKey = extractBearerOrApiKey(request.headers);
  if (apiKey === null) {
    return jsonError(401, "UNAUTHORIZED", "Missing Environment API key.");
  }
  const store = yield* ClientAccessStore;
  const verified = yield* store
    .verifyKey({ presented: apiKey, protocol: "sdk", projectId })
    .pipe(Effect.result);
  if (verified._tag === "Failure") return yield* storeFailure(verified.failure);
  if (!verified.success.ok) {
    return verified.success.reason === "invalid"
      ? jsonError(401, "UNAUTHORIZED", "Invalid Environment API key.")
      : keyDenialResponse(verified.success.reason, {});
  }
  const key = verified.success.key;
  const rawBody = yield* readJsonBody;
  const parsedBody =
    Option.isSome(rawBody) && rawBody.value !== undefined
      ? yield* decodeMintTokenBody(rawBody.value).pipe(Effect.option)
      : Option.some({} as typeof MintTokenBody.Type);
  if (Option.isNone(parsedBody)) {
    return jsonError(400, "INVALID_REQUEST", "Invalid JSON body.");
  }
  const body = parsedBody.value;
  const runner = yield* HeadlessTurnRunner;
  const threadIdResult = yield* runner
    .ensureThread({
      projectId,
      ...(body.threadId ? { threadId: ThreadId.make(body.threadId) } : {}),
      ...(body.title ? { title: body.title } : {}),
      callerAccess: key.accessLevel,
      modelSelection: key.modelSelection,
      threadVisibility: key.threadVisibility,
      credentialId: mcpKeyCredentialId(key.id),
      requireCommercial: true,
    })
    .pipe(Effect.result);
  if (threadIdResult._tag === "Failure") {
    return turnErrorResponse(threadIdResult.failure, {});
  }
  const tokenService = yield* ClientTokenService;
  const mintedResult = yield* tokenService
    .mintThreadToken({
      projectId,
      keyId: key.id,
      threadId: threadIdResult.success,
      ttlSeconds: body.ttlSeconds,
      metadata: body.metadata,
    })
    .pipe(Effect.result);
  if (mintedResult._tag === "Failure") {
    return tokenErrorResponse(mintedResult.failure, {});
  }
  yield* noteSandboxActivity;
  return HttpServerResponse.jsonUnsafe(mintedResult.success, { status: 200, headers: NO_STORE });
});

const preflightHandler = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const ids = extractProjectAndThreadIds(request.url);
  if (ids === null) return jsonError(400, "INVALID_REQUEST", "Missing project or thread ID.");
  const cors = yield* projectCorsHeaders(ids.projectId, request.headers["origin"]);
  if (!cors.ok) return cors.response;
  if (!cors.allowed) return originNotAllowed({});
  return HttpServerResponse.empty({ status: 204, headers: { ...NO_STORE, ...cors.headers } });
});

const authenticateBrowserThreadRequest = Effect.fn(
  "ClientApiServer.authenticateBrowserThreadRequest",
)(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const ids = extractProjectAndThreadIds(request.url);
  if (ids === null) {
    return {
      ok: false as const,
      response: jsonError(400, "INVALID_REQUEST", "Missing project or thread ID."),
    };
  }
  const origin = request.headers["origin"];
  const cors = yield* projectCorsHeaders(ids.projectId, origin);
  if (!cors.ok) return { ok: false as const, response: cors.response };
  const token = extractBearerToken(request.headers);
  if (token === null) {
    return {
      ok: false as const,
      response: jsonError(401, "UNAUTHORIZED", "Missing bearer client token.", cors.headers),
    };
  }
  const tokenService = yield* ClientTokenService;
  const claimsResult = yield* tokenService
    .verifyThreadToken({ token, projectId: ids.projectId, threadId: ids.threadId })
    .pipe(Effect.result);
  if (claimsResult._tag === "Failure") {
    return {
      ok: false as const,
      response: tokenErrorResponse(claimsResult.failure, cors.headers),
    };
  }
  const claims = claimsResult.success;
  // Read per request, so a disabled, narrowed, or deleted key stops working at once.
  const store = yield* ClientAccessStore;
  const keyResult = yield* store.lookupKey(claims.keyId).pipe(Effect.result);
  if (keyResult._tag === "Failure") {
    return { ok: false as const, response: yield* storeFailure(keyResult.failure) };
  }
  if (Option.isNone(keyResult.success)) {
    return {
      ok: false as const,
      response: jsonError(
        401,
        "KEY_REVOKED",
        "The Environment API key that minted this token has been revoked.",
        cors.headers,
      ),
    };
  }
  const key: FideEnvironmentApiKey = keyResult.success.value;
  // Only an origin this key lists may read its responses, errors included.
  const keyOriginAllowed = origin === undefined || key.allowedOrigins.includes(origin);
  const keyCors =
    origin !== undefined && keyOriginAllowed
      ? corsHeadersForOrigin(origin)
      : ({} as Record<string, string>);
  const denial = keyAccessDenial(key, "sdk", ids.projectId);
  if (denial !== undefined) {
    return { ok: false as const, response: keyDenialResponse(denial, keyCors) };
  }
  if (!keyOriginAllowed) return { ok: false as const, response: originNotAllowed({}) };
  return {
    ok: true as const,
    projectId: ids.projectId,
    threadId: ids.threadId,
    claims,
    key,
    corsHeaders: keyCors,
  };
});

/** POST /api/client/:projectId/threads/:threadId/messages — send message & stream SSE. */
const sendMessageHandler = Effect.gen(function* () {
  const auth = yield* authenticateBrowserThreadRequest();
  if (!auth.ok) return auth.response;
  const rawBody = yield* readJsonBody;
  if (Option.isNone(rawBody)) {
    return jsonError(400, "INVALID_REQUEST", "Invalid JSON body.", auth.corsHeaders);
  }
  const bodyOpt = yield* decodeSendMessageBody(rawBody.value).pipe(Effect.option);
  if (Option.isNone(bodyOpt) || bodyOpt.value.text.trim() === "") {
    return jsonError(400, "INVALID_REQUEST", "Message text is required.", auth.corsHeaders);
  }
  const body = bodyOpt.value;
  const mergedMetadata =
    auth.claims.metadata !== undefined || body.metadata !== undefined
      ? { ...body.metadata, ...auth.claims.metadata }
      : undefined;
  const runner = yield* HeadlessTurnRunner;
  const dispatched = yield* runner
    .dispatchTurn({
      projectId: auth.projectId,
      threadId: auth.threadId,
      text: body.text,
      messageId: body.messageId,
      metadata: mergedMetadata,
      callerAccess: auth.key.accessLevel,
      turnLimitSeconds: auth.key.turnLimitSeconds,
      threadVisibility: auth.key.threadVisibility,
      credentialId: mcpKeyCredentialId(auth.key.id),
      requireCommercial: true,
    })
    .pipe(Effect.result);
  if (dispatched._tag === "Failure") {
    return turnErrorResponse(dispatched.failure, auth.corsHeaders);
  }
  yield* noteSandboxActivity;
  const store = yield* ClientAccessStore;
  const events = runner.streamRun({
    projectId: auth.projectId,
    threadId: dispatched.success.threadId,
    runId: dispatched.success.runId,
    afterSequence: dispatched.success.afterSequence,
    turnLimitSeconds: dispatched.success.turnLimitSeconds,
  });
  return yield* makeRevocableSseResponse({
    store,
    keyId: auth.key.id,
    events,
    corsHeaders: auth.corsHeaders,
  });
});

/** GET /api/client/:projectId/threads/:threadId/stream — reattach to active run SSE. */
const streamActiveRunHandler = Effect.gen(function* () {
  const auth = yield* authenticateBrowserThreadRequest();
  if (!auth.ok) return auth.response;
  const runner = yield* HeadlessTurnRunner;
  const subscribed = yield* runner
    .subscribeActiveRun({
      projectId: auth.projectId,
      threadId: auth.threadId,
      turnLimitSeconds: auth.key.turnLimitSeconds,
      threadVisibility: auth.key.threadVisibility,
      credentialId: mcpKeyCredentialId(auth.key.id),
    })
    .pipe(Effect.result);
  if (subscribed._tag === "Failure") {
    return turnErrorResponse(subscribed.failure, auth.corsHeaders);
  }
  const store = yield* ClientAccessStore;
  return yield* makeRevocableSseResponse({
    store,
    keyId: auth.key.id,
    events: subscribed.success.stream,
    corsHeaders: auth.corsHeaders,
  });
});

/** GET /api/client/:projectId/threads/:threadId/history — load ordered turns with items. */
const historyHandler = Effect.gen(function* () {
  const auth = yield* authenticateBrowserThreadRequest();
  if (!auth.ok) return auth.response;
  const runner = yield* HeadlessTurnRunner;
  const turns = yield* runner
    .getHistory({
      projectId: auth.projectId,
      threadId: auth.threadId,
      threadVisibility: auth.key.threadVisibility,
      credentialId: mcpKeyCredentialId(auth.key.id),
    })
    .pipe(Effect.result);
  if (turns._tag === "Failure") {
    return turnErrorResponse(turns.failure, auth.corsHeaders);
  }
  return HttpServerResponse.jsonUnsafe(
    { threadId: auth.threadId, turns: turns.success },
    { status: 200, headers: { ...NO_STORE, ...auth.corsHeaders } },
  );
});

/** POST /api/client/:projectId/threads/:threadId/cancel — interrupt active run. */
const cancelHandler = Effect.gen(function* () {
  const auth = yield* authenticateBrowserThreadRequest();
  if (!auth.ok) return auth.response;
  const runner = yield* HeadlessTurnRunner;
  const cancelled = yield* runner
    .cancelRun({
      projectId: auth.projectId,
      threadId: auth.threadId,
      callerAccess: auth.key.accessLevel,
      threadVisibility: auth.key.threadVisibility,
      credentialId: mcpKeyCredentialId(auth.key.id),
    })
    .pipe(Effect.result);
  if (cancelled._tag === "Failure") {
    return turnErrorResponse(cancelled.failure, auth.corsHeaders);
  }
  yield* noteSandboxActivity;
  return HttpServerResponse.jsonUnsafe(
    { threadId: auth.threadId, ...cancelled.success },
    { status: 200, headers: { ...NO_STORE, ...auth.corsHeaders } },
  );
});

export const routeLayer = Layer.unwrap(
  Effect.gen(function* () {
    const store = yield* ClientAccessStore;
    const tokenService = yield* ClientTokenService;
    const runner = yield* HeadlessTurnRunner;
    const sandboxActivity = yield* Effect.serviceOption(SandboxActivity);
    const deps = Layer.mergeAll(
      Layer.succeed(ClientAccessStore, store),
      Layer.succeed(ClientTokenService, tokenService),
      Layer.succeed(HeadlessTurnRunner, runner),
      ...(Option.isSome(sandboxActivity)
        ? [Layer.succeed(SandboxActivity, sandboxActivity.value)]
        : []),
    );
    const provideDeps = <E, R>(
      handler: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
    ) => handler.pipe(Effect.provide(deps));

    return Layer.mergeAll(
      HttpRouter.add("POST", "/api/client/:projectId/tokens", provideDeps(mintTokenHandler)),
      HttpRouter.add(
        "POST",
        "/api/client/:projectId/threads/:threadId/messages",
        provideDeps(sendMessageHandler),
      ),
      HttpRouter.add(
        "GET",
        "/api/client/:projectId/threads/:threadId/stream",
        provideDeps(streamActiveRunHandler),
      ),
      HttpRouter.add(
        "GET",
        "/api/client/:projectId/threads/:threadId/history",
        provideDeps(historyHandler),
      ),
      HttpRouter.add(
        "POST",
        "/api/client/:projectId/threads/:threadId/cancel",
        provideDeps(cancelHandler),
      ),
      HttpRouter.add(
        "OPTIONS",
        "/api/client/:projectId/threads/:threadId/messages",
        provideDeps(preflightHandler),
      ),
      HttpRouter.add(
        "OPTIONS",
        "/api/client/:projectId/threads/:threadId/stream",
        provideDeps(preflightHandler),
      ),
      HttpRouter.add(
        "OPTIONS",
        "/api/client/:projectId/threads/:threadId/history",
        provideDeps(preflightHandler),
      ),
      HttpRouter.add(
        "OPTIONS",
        "/api/client/:projectId/threads/:threadId/cancel",
        provideDeps(preflightHandler),
      ),
    );
  }),
);
