import { ConnectionBlockedError, ConnectionOnboarding } from "@t3tools/client-runtime/connection";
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
    yield* Effect.try({
      try: () => cloudConnections.register(ticket, registration),
      catch: accessError,
    });
    return registration.target.environmentId;
  }),
});
