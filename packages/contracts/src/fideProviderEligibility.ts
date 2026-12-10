import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";
import { EnvironmentAuthorizationError } from "./auth.ts";
import { ProviderDriverKind, ProviderInstanceId } from "./providerInstance.ts";

/** How the connected session reaches this environment's provider credentials. */
export const FideAccessScope = Schema.Literals(["personal", "shared", "local"]);
export type FideAccessScope = typeof FideAccessScope.Type;

export const FideProviderBlockReason = Schema.Literals([
  "personal-oauth",
  "seat-oauth",
  "oauth-unknown-plan",
  "unknown-auth",
  "unsupported-provider",
]);
export type FideProviderBlockReason = typeof FideProviderBlockReason.Type;

export const FideProviderEligibility = Schema.Struct({
  instanceId: ProviderInstanceId,
  driver: ProviderDriverKind,
  allowed: Schema.Boolean,
  /** Set when not allowed. */
  reason: Schema.optionalKey(FideProviderBlockReason),
  /** Plan-aware text to show as is; the server rejects turns with the same text. */
  message: Schema.optionalKey(Schema.String),
});
export type FideProviderEligibility = typeof FideProviderEligibility.Type;

export const FideProviderEligibilityInput = Schema.Struct({
  /**
   * When true, evaluate every provider instance against usage-billed commercial credential rules
   * even when the caller is the environment owner on a `Personal` or local environment (for
   * example, when configuring an Environment API key).
   */
  commercialOnly: Schema.optionalKey(Schema.Boolean),
});
export type FideProviderEligibilityInput = typeof FideProviderEligibilityInput.Type;

export const FideProviderEligibilityResult = Schema.Struct({
  accessScope: FideAccessScope,
  /**
   * Whether turns in this query's context are restricted to usage-billed credentials: true for
   * non-owners on a `Shared` environment, or when `commercialOnly` is true. False for the owner,
   * `Personal`, and local sessions when `commercialOnly` is not set.
   */
  restricted: Schema.Boolean,
  /** Whether this environment has a recorded owner who can approve suggested messages. */
  hasOwner: Schema.Boolean,
  /** Verified caller identity on a Shared environment, for matching sender attribution. */
  callerUserId: Schema.optional(Schema.NullOr(Schema.String)),
  /** Every enabled provider instance; all allowed when `restricted` is false. */
  providers: Schema.Array(FideProviderEligibility),
});
export type FideProviderEligibilityResult = typeof FideProviderEligibilityResult.Type;

export class FideProviderEligibilityError extends Schema.TaggedError<FideProviderEligibilityError>()(
  "FideProviderEligibilityError",
  { message: Schema.String },
) {}

export const FIDE_PROVIDER_ELIGIBILITY_WS_METHODS = {
  fideProvidersEligibility: "fide.providers.eligibility",
} as const;

export const FideProviderEligibilityRpcs = [
  Rpc.make(FIDE_PROVIDER_ELIGIBILITY_WS_METHODS.fideProvidersEligibility, {
    payload: FideProviderEligibilityInput,
    success: FideProviderEligibilityResult,
    error: Schema.Union([FideProviderEligibilityError, EnvironmentAuthorizationError]),
  }),
] as const;
