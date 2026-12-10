import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";
import { AuthClientSession, AuthGrantScopes, EnvironmentAuthorizationError } from "./auth.ts";
import { AuthSessionId } from "./baseSchemas.ts";

/** Replaces a client session's scopes; the server requires at least one. */
export const FideAuthUpdateClientSessionScopesInput = Schema.Struct({
  sessionId: AuthSessionId,
  scopes: AuthGrantScopes,
});
export type FideAuthUpdateClientSessionScopesInput =
  typeof FideAuthUpdateClientSessionScopesInput.Type;

export class FideAuthError extends Schema.TaggedError<FideAuthError>()("FideAuthError", {
  message: Schema.String,
}) {}

/** Live `Personal` ↔ `Shared` switch, after the relay has moved the link. Owner only. */
export const FideAccessSetModeInput = Schema.Struct({
  accessMode: Schema.Literals(["personal", "shared"]),
});
export type FideAccessSetModeInput = typeof FideAccessSetModeInput.Type;

export const FideAccessSetModeResult = Schema.Struct({
  /** Teammate sessions ended by unsharing; their sockets close. */
  revokedSessions: Schema.Number,
});
export type FideAccessSetModeResult = typeof FideAccessSetModeResult.Type;

export const FIDE_AUTH_WS_METHODS = {
  fideAuthUpdateClientSessionScopes: "fide.auth.updateClientSessionScopes",
  fideAccessSetMode: "fide.access.setMode",
} as const;

export const FideAuthRpcs = [
  Rpc.make(FIDE_AUTH_WS_METHODS.fideAuthUpdateClientSessionScopes, {
    payload: FideAuthUpdateClientSessionScopesInput,
    success: AuthClientSession,
    error: Schema.Union([FideAuthError, EnvironmentAuthorizationError]),
  }),
  Rpc.make(FIDE_AUTH_WS_METHODS.fideAccessSetMode, {
    payload: FideAccessSetModeInput,
    success: FideAccessSetModeResult,
    error: Schema.Union([FideAuthError, EnvironmentAuthorizationError]),
  }),
] as const;
