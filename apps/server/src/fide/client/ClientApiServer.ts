import { ProjectId, ThreadId } from "@t3tools/contracts";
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
import { ClientAccessStore } from "./ClientAccessStore.ts";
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

const resolveCorsHeaders = Effect.fn("ClientApiServer.resolveCorsHeaders")(function* (
  projectId: ProjectId,
  originHeader: string | undefined,
) {
  const store = yield* ClientAccessStore;
  const entryOpt = yield* store.get(projectId).pipe(Effect.option);
  if (Option.isNone(entryOpt) || Option.isNone(entryOpt.value) || !entryOpt.value.value.enabled) {
    return {
      ok: false as const,
      response: jsonError(
        404,
        "PROJECT_NOT_ENABLED",
        "Client API is not enabled for this project.",
      ),
    };
  }
  const entry = entryOpt.value.value;
  if (!originHeader) {
    return { ok: true as const, headers: {} as Record<string, string> };
  }
  if (!entry.allowedOrigins.includes(originHeader)) {
    return {
      ok: false as const,
      response: jsonError(
        403,
        "ORIGIN_NOT_ALLOWED",
        "Request origin is not allowed for this project.",
      ),
    };
  }
  return { ok: true as const, headers: corsHeadersForOrigin(originHeader) };
});

const tokenErrorResponse = (error: ClientTokenError, corsHeaders: Record<string, string>) =>
  jsonError(error.code === "SIGNING_KEY_ERROR" ? 500 : 401, error.code, error.message, corsHeaders);

const turnErrorResponse = (error: HeadlessTurnError, corsHeaders: Record<string, string>) => {
  const status =
    error.code === "PROJECT_NOT_ENABLED" ||
    error.code === "THREAD_NOT_FOUND" ||
    error.code === "RUN_NOT_FOUND"
      ? 404
      : error.code === "ACCESS_DENIED"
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
    readonly projectId: ProjectId;
    readonly keyId: string;
    readonly events: Stream.Stream<HeadlessStreamEvent>;
    readonly corsHeaders: Record<string, string>;
  }) {
    const revoked = yield* Deferred.make<void>();
    const unsubscribe = input.store.onAccessRevoked((event) => {
      if (
        (event.kind === "project-disabled" && event.projectId === input.projectId) ||
        (event.kind === "key-revoked" && event.keyId === input.keyId)
      ) {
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
  const store = yield* ClientAccessStore;
  const entryOpt = yield* store.get(projectId).pipe(Effect.option);
  if (Option.isNone(entryOpt) || Option.isNone(entryOpt.value) || !entryOpt.value.value.enabled) {
    return jsonError(404, "PROJECT_NOT_ENABLED", "Client API is not enabled for this project.");
  }
  const apiKey = extractBearerOrApiKey(request.headers);
  if (apiKey === null) {
    return jsonError(401, "UNAUTHORIZED", "Missing project API key.");
  }
  const authKeyOpt = yield* store.authenticate(projectId, apiKey).pipe(Effect.option);
  if (Option.isNone(authKeyOpt) || Option.isNone(authKeyOpt.value)) {
    return jsonError(401, "UNAUTHORIZED", "Invalid project API key.");
  }
  const key = authKeyOpt.value.value;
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
      threadVisibility: key.threadVisibility,
      credentialId: mcpKeyCredentialId(key.id),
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
      accessLevel: key.accessLevel,
      threadVisibility: key.threadVisibility,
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
  const cors = yield* resolveCorsHeaders(ids.projectId, request.headers["origin"]);
  if (!cors.ok) return cors.response;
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
  const cors = yield* resolveCorsHeaders(ids.projectId, request.headers["origin"]);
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
  return {
    ok: true as const,
    projectId: ids.projectId,
    threadId: ids.threadId,
    claims: claimsResult.success,
    corsHeaders: cors.headers,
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
      callerAccess: auth.claims.accessLevel,
      threadVisibility: auth.claims.threadVisibility,
      credentialId: mcpKeyCredentialId(auth.claims.keyId),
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
    projectId: auth.projectId,
    keyId: auth.claims.keyId,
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
      threadVisibility: auth.claims.threadVisibility,
      credentialId: mcpKeyCredentialId(auth.claims.keyId),
    })
    .pipe(Effect.result);
  if (subscribed._tag === "Failure") {
    return turnErrorResponse(subscribed.failure, auth.corsHeaders);
  }
  const store = yield* ClientAccessStore;
  return yield* makeRevocableSseResponse({
    store,
    projectId: auth.projectId,
    keyId: auth.claims.keyId,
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
      threadVisibility: auth.claims.threadVisibility,
      credentialId: mcpKeyCredentialId(auth.claims.keyId),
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
      callerAccess: auth.claims.accessLevel,
      threadVisibility: auth.claims.threadVisibility,
      credentialId: mcpKeyCredentialId(auth.claims.keyId),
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
