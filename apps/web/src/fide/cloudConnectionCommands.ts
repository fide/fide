import {
  ConnectionBlockedError,
  ConnectionOnboarding,
  CredentialStore,
  EnvironmentRegistry,
} from "@t3tools/client-runtime/connection";
import { ManagedRelay } from "@t3tools/client-runtime/relay";
import { createRuntimeCommand } from "@t3tools/client-runtime/state/runtime";
import * as Effect from "effect/Effect";

import { connectionAtomRuntime } from "~/connection/runtime";
import type { CloudConnectionTicket } from "./cloudConnections";
import { cloudConnections } from "./cloudConnectionState";

function accessError(cause: unknown) {
  return new ConnectionBlockedError({
    reason: "authentication",
    detail: cause instanceof Error ? cause.message : "Cloud access could not be verified.",
  });
}

export const connectCloudEnvironment = createRuntimeCommand(connectionAtomRuntime, {
  label: "fide:connect-cloud-environment",
  concurrency: {
    mode: "singleFlight",
    key: (input: {
      ticket: CloudConnectionTicket;
      requestPairing: (proofKeyThumbprint: string) => Promise<string>;
    }) => `${input.ticket.epoch}:${input.ticket.publicId}`,
  },
  execute: Effect.fn("FideCloud.connectEnvironment")(function* ({
    ticket,
    requestPairing,
  }: {
    ticket: CloudConnectionTicket;
    requestPairing: (proofKeyThumbprint: string) => Promise<string>;
  }) {
    yield* Effect.try({ try: () => cloudConnections.assertAccess(ticket), catch: accessError });
    const signer = yield* ManagedRelay.ManagedRelayDpopSigner;
    const proofKeyThumbprint = yield* signer.thumbprint.pipe(Effect.mapError(accessError));
    const pairingCode = yield* Effect.tryPromise({
      try: () => requestPairing(proofKeyThumbprint),
      catch: accessError,
    });
    yield* Effect.try({ try: () => cloudConnections.assertAccess(ticket), catch: accessError });
    const registration = yield* ConnectionOnboarding.preparePairingRegistration({
      host: ticket.t3Url,
      pairingCode,
    });
    const credentials = yield* CredentialStore.ConnectionCredentialStore;
    // Persist the fresh credential before retrying so an auth-blocked supervisor reads it at once.
    yield* credentials
      .put(registration.target.connectionId, registration.credential)
      .pipe(Effect.mapError(accessError));
    yield* Effect.try({
      try: () => cloudConnections.register(ticket, registration),
      catch: accessError,
    });
    const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
    const currentState = yield* registry
      .state(registration.target.environmentId)
      .pipe(Effect.catchTags({ EnvironmentNotRegisteredError: () => Effect.succeed(null) }));
    if (
      currentState !== null &&
      (currentState.phase === "connecting" ||
        currentState.phase === "backoff" ||
        (currentState.phase === "blocked" &&
          currentState.lastFailure?._tag === "ConnectionBlockedError" &&
          currentState.lastFailure.reason === "authentication"))
    ) {
      yield* registry.retryNow(registration.target.environmentId);
    }
    return registration.target.environmentId;
  }),
});
