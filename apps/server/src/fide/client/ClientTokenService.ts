import * as PlatformNodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  AuthMcpClientAccess,
  FideClientThreadVisibility,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import * as PayloadSigner from "../../auth/PayloadSigner.ts";
import { ClientAccessStore } from "./ClientAccessStore.ts";

const DEFAULT_CLIENT_TOKEN_TTL_SECONDS = 900;
const MIN_CLIENT_TOKEN_TTL_SECONDS = 60;
const MAX_CLIENT_TOKEN_TTL_SECONDS = 3600;

const TOKEN_PREFIX = "fclt_";
const SIGNING_SECRET_NAME = "fide-client-token-signing-key";

export type ClientTokenErrorCode =
  | "INVALID_TOKEN"
  | "TOKEN_EXPIRED"
  | "KEY_REVOKED"
  | "PROJECT_DISABLED"
  | "SIGNING_KEY_ERROR";

export class ClientTokenError extends Schema.TaggedError<ClientTokenError>()("ClientTokenError", {
  code: Schema.Literals([
    "INVALID_TOKEN",
    "TOKEN_EXPIRED",
    "KEY_REVOKED",
    "PROJECT_DISABLED",
    "SIGNING_KEY_ERROR",
  ]),
  message: Schema.String,
}) {}

const TokenPayload = Schema.Struct({
  v: Schema.Literal(1),
  projectId: ProjectId,
  keyId: Schema.String,
  threadId: ThreadId,
  iat: Schema.Number,
  exp: Schema.Number,
  accessLevel: Schema.optional(AuthMcpClientAccess),
  threadVisibility: Schema.optional(FideClientThreadVisibility),
  metadata: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
});
export type ClientTokenClaims = typeof TokenPayload.Type;

const TokenPayloadJson = Schema.fromJsonString(TokenPayload);
const decodeTokenPayload = Schema.decodeUnknownEffect(TokenPayloadJson);
const encodeTokenPayload = Schema.encodeEffect(TokenPayloadJson);

const signingKeyError = () =>
  new ClientTokenError({
    code: "SIGNING_KEY_ERROR",
    message: "Could not load the client token signing key.",
  });

export class ClientTokenService extends Context.Service<
  ClientTokenService,
  {
    readonly mintThreadToken: (input: {
      readonly projectId: ProjectId;
      readonly keyId: string;
      readonly threadId: ThreadId;
      readonly ttlSeconds?: number | undefined;
      readonly accessLevel?: AuthMcpClientAccess | undefined;
      readonly threadVisibility?: FideClientThreadVisibility | undefined;
      readonly metadata?: Readonly<Record<string, unknown>> | undefined;
    }) => Effect.Effect<
      {
        readonly token: string;
        readonly projectId: ProjectId;
        readonly threadId: ThreadId;
        readonly expiresAt: string;
      },
      ClientTokenError
    >;
    readonly verifyThreadToken: (input: {
      readonly token: string;
      readonly projectId: ProjectId;
      readonly threadId?: ThreadId | undefined;
    }) => Effect.Effect<ClientTokenClaims, ClientTokenError>;
  }
>()("t3/fide/client/ClientTokenService") {
  static readonly layer = Layer.effect(
    ClientTokenService,
    Effect.gen(function* () {
      const store = yield* ClientAccessStore;
      const signer = yield* PayloadSigner.make(SIGNING_SECRET_NAME);

      return ClientTokenService.of({
        mintThreadToken: Effect.fn("ClientTokenService.mintThreadToken")(function* (input) {
          const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
          const nowSec = Math.floor(nowMs / 1000);
          const requestedTtl = input.ttlSeconds ?? DEFAULT_CLIENT_TOKEN_TTL_SECONDS;
          const ttlSec = Math.max(
            MIN_CLIENT_TOKEN_TTL_SECONDS,
            Math.min(MAX_CLIENT_TOKEN_TTL_SECONDS, Math.floor(requestedTtl)),
          );
          const expSec = nowSec + ttlSec;
          const payload: ClientTokenClaims = {
            v: 1,
            projectId: input.projectId,
            keyId: input.keyId,
            threadId: input.threadId,
            iat: nowSec,
            exp: expSec,
            ...(input.accessLevel === undefined ? {} : { accessLevel: input.accessLevel }),
            ...(input.threadVisibility === undefined
              ? {}
              : { threadVisibility: input.threadVisibility }),
            ...(input.metadata === undefined ? {} : { metadata: { ...input.metadata } }),
          };
          // Metadata arrives from a decoded JSON body, so it always encodes.
          const json = yield* encodeTokenPayload(payload).pipe(Effect.orDie);
          const encodedPayload = Base64Url.encode(new TextEncoder().encode(json));
          const signature = yield* signer
            .sign(encodedPayload)
            .pipe(Effect.mapError(signingKeyError));
          return {
            token: `${TOKEN_PREFIX}${encodedPayload}.${signature}`,
            projectId: input.projectId,
            threadId: input.threadId,
            expiresAt: DateTime.formatIso(DateTime.makeUnsafe(expSec * 1000)),
          };
        }),

        verifyThreadToken: Effect.fn("ClientTokenService.verifyThreadToken")(function* (input) {
          if (!input.token.startsWith(TOKEN_PREFIX)) {
            return yield* new ClientTokenError({
              code: "INVALID_TOKEN",
              message: "Invalid client token.",
            });
          }
          const body = input.token.slice(TOKEN_PREFIX.length);
          const dot = body.indexOf(".");
          if (dot <= 0 || dot === body.length - 1 || body.indexOf(".", dot + 1) !== -1) {
            return yield* new ClientTokenError({
              code: "INVALID_TOKEN",
              message: "Malformed client token.",
            });
          }
          const encodedPayload = body.slice(0, dot);
          const signature = body.slice(dot + 1);
          const signatureValid = yield* signer
            .verify(encodedPayload, signature)
            .pipe(Effect.mapError(signingKeyError));
          if (!signatureValid) {
            return yield* new ClientTokenError({
              code: "INVALID_TOKEN",
              message: "Client token signature is invalid.",
            });
          }
          const payloadBytes = Base64Url.decode(encodedPayload);
          if (Result.isFailure(payloadBytes)) {
            return yield* new ClientTokenError({
              code: "INVALID_TOKEN",
              message: "Client token payload could not be decoded.",
            });
          }
          const claims = yield* decodeTokenPayload(
            new TextDecoder().decode(payloadBytes.success),
          ).pipe(
            Effect.mapError(
              () =>
                new ClientTokenError({
                  code: "INVALID_TOKEN",
                  message: "Client token payload is invalid.",
                }),
            ),
          );
          if (claims.projectId !== input.projectId) {
            return yield* new ClientTokenError({
              code: "INVALID_TOKEN",
              message: "Client token does not belong to this project.",
            });
          }
          if (input.threadId !== undefined && claims.threadId !== input.threadId) {
            return yield* new ClientTokenError({
              code: "INVALID_TOKEN",
              message: "Client token does not belong to this thread.",
            });
          }
          const nowSec = Math.floor(DateTime.toEpochMillis(yield* DateTime.now) / 1000);
          if (claims.exp <= nowSec) {
            return yield* new ClientTokenError({
              code: "TOKEN_EXPIRED",
              message: "Client token has expired.",
            });
          }
          const active = yield* store.isKeyActive(claims.projectId, claims.keyId).pipe(
            Effect.mapError(
              () =>
                new ClientTokenError({
                  code: "PROJECT_DISABLED",
                  message: "Could not verify project key status.",
                }),
            ),
          );
          if (!active) {
            return yield* new ClientTokenError({
              code: "KEY_REVOKED",
              message:
                "The project is disabled or the key that minted this token has been revoked.",
            });
          }
          return claims;
        }),
      });
    }),
  ).pipe(Layer.provide(PlatformNodeCrypto.layer));
}
