import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Redacted from "effect/Redacted";

import { FideRelayAuthConfig, fideRelayAuthConfig } from "./fideAuth.ts";

// Keep sequential Postgres queries in the same region as Neon.
export const placement = { region: "aws:us-west-2" } as const;
export const cron = "0 * * * *";

export const relayAuth = Effect.fn(function* (
  t3ChatLinkSecret: Redacted.Redacted<string> | undefined,
) {
  // Clerk only resolves T3 Chat users' emails. Fide handles sign-in.
  const clerkKeys = t3ChatLinkSecret
    ? {
        clerkSecretKey: yield* Config.Redacted("CLERK_SECRET_KEY"),
        clerkPublishableKey: yield* Config.String("CLERK_PUBLISHABLE_KEY"),
      }
    : {};
  const fideAuthConfig = yield* fideRelayAuthConfig;

  return {
    clerkKeys,
    authLayer: Layer.succeed(FideRelayAuthConfig, fideAuthConfig),
  };
});
