import { createRemoteJWKSet, errors, jwtVerify } from "jose";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

/** Fide's identity provider, as the relay trusts it. */
export class FideRelayAuthConfig extends Context.Service<
  FideRelayAuthConfig,
  {
    // Fide's Convex site URL. Tokens must carry it as `iss`; the relay token key set
    // is served at `${issuer}/fide/jwks`.
    readonly issuer: string;
    readonly audience: string;
  }
>()("t3code-relay/fide/fideAuth/FideRelayAuthConfig") {}

export const fideRelayAuthConfig = Config.all({
  issuer: Config.String("FIDE_JWT_ISSUER"),
  audience: Config.String("FIDE_JWT_AUDIENCE"),
});

export class FideTokenVerificationFailed extends Schema.TaggedError<FideTokenVerificationFailed>()(
  "FideTokenVerificationFailed",
  {
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Fide token verification failed";
  }
}

// One cached key set per JWKS URL for the life of the isolate; jose refetches
// when a token names an unknown `kid`, so key rotation needs no restart.
const jwksByUrl = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

function fideJwks(issuer: string) {
  const url = `${issuer.replace(/\/+$/, "")}/fide/jwks`;
  let jwks = jwksByUrl.get(url);
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(url));
    jwksByUrl.set(url, jwks);
  }
  return jwks;
}

export type FideRelayTokenScope = "connect" | "manage";

function claimFailure(claim: string, reason: string): never {
  throw new errors.JWTClaimValidationFailed(`unexpected "${claim}" claim value`, {}, claim, reason);
}

// A token minted without `scope` predates scoped tokens (personal and CLI links) and manages its own subject.
function parseScope(value: unknown): FideRelayTokenScope {
  if (value === undefined) return "manage";
  if (value === "connect" || value === "manage") return value;
  return claimFailure("scope", "invalid");
}

function parseOptionalSubject(claim: string, value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "string" && value.length > 0) return value;
  return claimFailure(claim, "invalid");
}

// Relay tokens (aud "fide-relay") are signed with a dedicated ES256 key published at
// `/fide/jwks`. Convex login tokens use a different key and algorithm, so they fail
// on both; the audience check still applies.
export function verifyFideBearerToken(config: FideRelayAuthConfig["Service"], token: string) {
  return Effect.tryPromise({
    try: async () => {
      const { payload } = await jwtVerify(token, fideJwks(config.issuer), {
        issuer: config.issuer,
        audience: config.audience,
        algorithms: ["ES256"],
        requiredClaims: ["sub", "exp"],
      });
      const personalSub = parseOptionalSubject("fide_personal_sub", payload.fide_personal_sub);
      const linkOwnerSub = parseOptionalSubject("fide_link_owner", payload.fide_link_owner);
      return {
        sub: payload.sub as string,
        scope: parseScope(payload.scope),
        ...(personalSub === undefined ? {} : { personalSub }),
        ...(linkOwnerSub === undefined ? {} : { linkOwnerSub }),
      };
    },
    catch: (cause) => new FideTokenVerificationFailed({ cause }),
  }).pipe(
    Effect.withSpan("verify_fide_bearer_token", {
      attributes: { "relay.auth.token_length": token.length },
    }),
  );
}

/** A span-safe reason for a failed check. jose errors carry a stable `code`, and a failed `aud` or `iss` check also names the claim. */
export function fideVerificationFailureReason(cause: unknown): string {
  const safe = (value: string) => (/^[a-z0-9._:-]+$/i.test(value) ? value : "unknown");
  if (typeof cause === "object" && cause !== null && "code" in cause) {
    const { code, claim } = cause as { readonly code?: unknown; readonly claim?: unknown };
    if (typeof code === "string" && code.length > 0) {
      return safe(typeof claim === "string" ? `${code}:${claim}` : code);
    }
  }
  if (cause instanceof Error && cause.name) return safe(cause.name);
  return "unknown";
}
