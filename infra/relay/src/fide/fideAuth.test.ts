import { RelayClientAuth, RelayClientPrincipal } from "@t3tools/contracts/relay";
import { afterAll, beforeAll, describe, expect, it } from "@effect/vitest";
import { base64url, exportJWK, generateKeyPair, SignJWT, type JWK } from "jose";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import * as Redacted from "effect/Redacted";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { vi } from "vite-plus/test";

import * as RelayHttpApi from "../http/Api.ts";
import * as FideAuth from "./fideAuth.ts";

const KEY_ID = "test-key";
const RSA_KEY_ID = "login-key";
const config: FideAuth.FideRelayAuthConfig["Service"] = {
  issuer: "https://fide.example.test",
  audience: "fide-relay",
};
const jwksUrl = `${config.issuer}/fide/jwks`;

const requestedUrls: string[] = [];
let signingKey: CryptoKey;
let otherKey: CryptoKey;
let rsaKey: CryptoKey;

beforeAll(async () => {
  const trusted = await generateKeyPair("ES256");
  signingKey = trusted.privateKey;
  otherKey = (await generateKeyPair("ES256")).privateKey;
  // An RSA key that the served key set holds by mistake, as if a login key were published.
  const rsa = await generateKeyPair("RS256");
  rsaKey = rsa.privateKey;
  const publicJwk: JWK = { ...(await exportJWK(trusted.publicKey)), kid: KEY_ID, alg: "ES256" };
  const rsaJwk: JWK = { ...(await exportJWK(rsa.publicKey)), kid: RSA_KEY_ID, alg: "RS256" };
  vi.stubGlobal("fetch", async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    requestedUrls.push(url);
    if (url !== jwksUrl) return new Response("unexpected url", { status: 500 });
    return Response.json({ keys: [publicJwk, rsaJwk] });
  });
});

afterAll(() => {
  vi.unstubAllGlobals();
});

const sign = (
  claims: {
    readonly iss?: string;
    readonly aud?: string;
    readonly exp?: number | string;
    readonly sub?: string | null;
    readonly extra?: Record<string, unknown>;
  } = {},
  key: () => CryptoKey = () => signingKey,
  header: { readonly alg: string; readonly kid: string } = { alg: "ES256", kid: KEY_ID },
) => {
  const jwt = new SignJWT({ ...claims.extra })
    .setProtectedHeader(header)
    .setIssuer(claims.iss ?? config.issuer)
    .setAudience(claims.aud ?? config.audience)
    .setIssuedAt()
    .setExpirationTime(claims.exp ?? "10m");
  if (claims.sub !== null) jwt.setSubject(claims.sub ?? "user_0123456789abcdef");
  return jwt.sign(key());
};

const unsecuredToken = () => {
  const encode = (value: unknown) => base64url.encode(JSON.stringify(value));
  return `${encode({ alg: "none", typ: "JWT" })}.${encode({
    iss: config.issuer,
    aud: config.audience,
    sub: "user_0123456789abcdef",
    exp: 4_102_444_800,
  })}.`;
};

describe("Fide bearer token verification", () => {
  const failureOf = (token: string) => Effect.flip(FideAuth.verifyFideBearerToken(config, token));

  it.effect("accepts a Fide relay token and fetches only the issuer's JWKS", () =>
    Effect.gen(function* () {
      const token = yield* Effect.promise(() => sign());
      expect(yield* FideAuth.verifyFideBearerToken(config, token)).toEqual({
        sub: "user_0123456789abcdef",
        scope: "manage",
      });
      expect(new Set(requestedUrls)).toEqual(new Set([jwksUrl]));
    }),
  );

  it.effect.each(["connect", "manage"] as const)("reads scope %s", (scope) =>
    Effect.gen(function* () {
      const token = yield* Effect.promise(() => sign({ extra: { scope } }));
      expect(yield* FideAuth.verifyFideBearerToken(config, token)).toMatchObject({ scope });
    }),
  );

  it.effect("reads the personal subject of a workspace token", () =>
    Effect.gen(function* () {
      const token = yield* Effect.promise(() =>
        sign({
          sub: "workspace_acme",
          extra: { scope: "connect", fide_personal_sub: "workspace_acme:user_alice" },
        }),
      );
      expect(yield* FideAuth.verifyFideBearerToken(config, token)).toEqual({
        sub: "workspace_acme",
        scope: "connect",
        personalSub: "workspace_acme:user_alice",
      });
    }),
  );

  it.effect("reads fide_link_owner separately from fide_personal_sub", () =>
    Effect.gen(function* () {
      const token = yield* Effect.promise(() =>
        sign({
          sub: "workspace_acme",
          extra: { scope: "manage", fide_link_owner: "workspace_acme:user_alice" },
        }),
      );
      expect(yield* FideAuth.verifyFideBearerToken(config, token)).toEqual({
        sub: "workspace_acme",
        scope: "manage",
        linkOwnerSub: "workspace_acme:user_alice",
      });
    }),
  );

  it.effect.each([
    { claim: "scope", value: "admin" },
    { claim: "scope", value: ["manage"] },
    { claim: "fide_personal_sub", value: "" },
    { claim: "fide_personal_sub", value: 7 },
    { claim: "fide_link_owner", value: "" },
    { claim: "fide_link_owner", value: 7 },
  ])("rejects $claim $value", ({ claim, value }) =>
    Effect.gen(function* () {
      const token = yield* Effect.promise(() => sign({ extra: { [claim]: value } }));
      const error = yield* failureOf(token);
      expect(error.cause).toMatchObject({ code: "ERR_JWT_CLAIM_VALIDATION_FAILED", claim });
      expect(FideAuth.fideVerificationFailureReason(error.cause)).toBe(
        `ERR_JWT_CLAIM_VALIDATION_FAILED:${claim}`,
      );
    }),
  );

  it.effect("rejects a Convex session token signed with the same key", () =>
    Effect.gen(function* () {
      const token = yield* Effect.promise(() => sign({ aud: "convex" }));
      const error = yield* failureOf(token);
      expect(error.cause).toMatchObject({ code: "ERR_JWT_CLAIM_VALIDATION_FAILED", claim: "aud" });
      expect(FideAuth.fideVerificationFailureReason(error.cause)).toBe(
        "ERR_JWT_CLAIM_VALIDATION_FAILED:aud",
      );
    }),
  );

  it.effect("rejects a token from another issuer", () =>
    Effect.gen(function* () {
      const token = yield* Effect.promise(() => sign({ iss: "https://other.example.test" }));
      const error = yield* failureOf(token);
      expect(error.cause).toMatchObject({ code: "ERR_JWT_CLAIM_VALIDATION_FAILED", claim: "iss" });
    }),
  );

  it.effect("rejects an expired token", () =>
    Effect.gen(function* () {
      const token = yield* Effect.promise(() => sign({ exp: 1 }));
      const error = yield* failureOf(token);
      expect(error.cause).toMatchObject({ code: "ERR_JWT_EXPIRED" });
    }),
  );

  it.effect("rejects a token signed by a key the JWKS does not hold", () =>
    Effect.gen(function* () {
      const token = yield* Effect.promise(() => sign({}, () => otherKey));
      const error = yield* failureOf(token);
      expect(error.cause).toMatchObject({ code: "ERR_JWS_SIGNATURE_VERIFICATION_FAILED" });
    }),
  );

  it.effect("rejects an RS256 token whose key the JWKS holds", () =>
    Effect.gen(function* () {
      const token = yield* Effect.promise(() =>
        sign({}, () => rsaKey, { alg: "RS256", kid: RSA_KEY_ID }),
      );
      const error = yield* failureOf(token);
      expect(error.cause).toMatchObject({ code: "ERR_JOSE_ALG_NOT_ALLOWED" });
      expect(FideAuth.fideVerificationFailureReason(error.cause)).toBe("ERR_JOSE_ALG_NOT_ALLOWED");
    }),
  );

  it.effect("rejects an unsecured alg none token", () =>
    Effect.gen(function* () {
      const token = unsecuredToken();
      const error = yield* failureOf(token);
      expect(error.cause).toMatchObject({ code: "ERR_JOSE_ALG_NOT_ALLOWED" });
    }),
  );

  it.effect("rejects an RS256 header that names the EC key's kid", () =>
    Effect.gen(function* () {
      const token = yield* Effect.promise(() =>
        sign({}, () => rsaKey, { alg: "RS256", kid: KEY_ID }),
      );
      const error = yield* failureOf(token);
      expect(error.cause).toMatchObject({ code: "ERR_JOSE_ALG_NOT_ALLOWED" });
    }),
  );

  it.effect("rejects a token without a subject", () =>
    Effect.gen(function* () {
      const token = yield* Effect.promise(() => sign({ sub: null }));
      const error = yield* failureOf(token);
      expect(error.cause).toMatchObject({ code: "ERR_JWT_CLAIM_VALIDATION_FAILED", claim: "sub" });
    }),
  );
});

describe("relay client bearer authentication", () => {
  const authenticate = (token: string, seen: string[] = []) =>
    Effect.gen(function* () {
      const auth = yield* RelayClientAuth;
      return yield* auth.clientBearer(
        Effect.gen(function* () {
          seen.push((yield* RelayClientPrincipal).userId);
          return HttpServerResponse.empty();
        }),
        { credential: Redacted.make(token), endpoint: {} as never, group: {} as never },
      );
    }).pipe(
      Effect.provideService(
        HttpServerRequest.HttpServerRequest,
        HttpServerRequest.fromWeb(new Request("https://relay.test/v1/client/environments")),
      ),
      Effect.provideService(HttpServerRequest.ParsedSearchParams, {}),
      Effect.provideService(HttpRouter.RouteContext, { params: {}, route: {} as never }),
      Effect.provide(
        RelayHttpApi.layerClientAuth.pipe(
          Layer.provide(Layer.succeed(FideAuth.FideRelayAuthConfig, config)),
        ),
      ),
      Effect.scoped,
    );

  it.effect("runs the request as the token's subject", () =>
    Effect.gen(function* () {
      const token = yield* Effect.promise(() => sign());
      const seen: string[] = [];
      yield* authenticate(token, seen);
      expect(seen).toEqual(["user_0123456789abcdef"]);
    }),
  );

  it.effect("rejects a token the verifier refuses", () =>
    Effect.gen(function* () {
      const token = yield* Effect.promise(() => sign({ aud: "convex" }));
      const error = yield* Effect.flip(authenticate(token));
      expect(Predicate.isTagged(error, "RelayAuthInvalidError")).toBe(true);
      if (Predicate.isTagged(error, "RelayAuthInvalidError")) {
        expect(error.reason).toBe("invalid_bearer");
      }
    }),
  );
});
