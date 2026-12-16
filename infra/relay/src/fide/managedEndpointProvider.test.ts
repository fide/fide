import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";

import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

import * as RelayConfiguration from "../Config.ts";
import * as ManagedEndpointAllocations from "../environments/ManagedEndpointAllocations.ts";
import * as ManagedEndpointProvider from "../environments/ManagedEndpointProvider.ts";
import * as ManagedTunnelLimits from "../environments/ManagedTunnelLimits.ts";

const config = RelayConfiguration.RelayConfiguration.of({
  relayIssuer: "https://relay.example.test",
  apns: {
    environment: "sandbox",
    teamId: "team-id",
    keyId: "key-id",
    privateKey: Redacted.make("private-key"),
    bundleId: "com.t3tools.t3code.dev",
  },
  apnsDeliveryJobSigningSecret: Redacted.make("job-secret"),
  clerkSecretKey: Redacted.make("clerk-secret"),
  clerkPublishableKey: "pk_test_test",
  clerkJwtAudience: "t3-code-relay",
  cloudMintPrivateKey: Redacted.make("cloud-private-key"),
  cloudMintPublicKey: "cloud-public-key",
  managedEndpointBaseDomain: "t3code.test",
  managedEndpointNamespace: "dev_julius",
});

interface TunnelCall {
  readonly operation: string;
  readonly input: unknown;
}

// Every client call is recorded, then dies: the provision under test must stop before reaching Cloudflare.
const recordUnused = (calls: TunnelCall[], operation: string) => () =>
  Effect.suspend(() => {
    calls.push({ operation, input: undefined });
    return Effect.die(`unexpected ${operation}`);
  });

function makeTunnelClient(calls: TunnelCall[]) {
  return ManagedEndpointProvider.ManagedEndpointTunnelClient.of({
    get: recordUnused(calls, "get"),
    list: recordUnused(calls, "list"),
    create: recordUnused(calls, "create"),
    putConfiguration: recordUnused(calls, "putConfiguration"),
    getConfiguration: recordUnused(calls, "getConfiguration"),
    getToken: recordUnused(calls, "getToken"),
    delete: recordUnused(calls, "delete"),
    disconnect: recordUnused(calls, "disconnect"),
  });
}

function makeDnsClient(calls: TunnelCall[]) {
  return ManagedEndpointProvider.ManagedEndpointDnsClient.of({
    listRecords: recordUnused(calls, "listRecords"),
    createRecord: recordUnused(calls, "createRecord"),
    updateRecord: recordUnused(calls, "updateRecord"),
    deleteRecord: recordUnused(calls, "deleteRecord"),
  });
}

describe("ManagedEndpointProvider", () => {
  it.effect("rejects a stored allocation whose hostname no longer matches the zone", () => {
    const tunnelCalls: TunnelCall[] = [];
    const dnsCalls: TunnelCall[] = [];
    // Pinned hash for user_ABC:env_ABC under the dev_julius namespace.
    const staleHostname = "dev-julius-d101ac68108a423e.old-zone.test";
    const allocations = ManagedEndpointAllocations.ManagedEndpointAllocations.of({
      getByTunnelName: () => Effect.die("unused getByTunnelName"),
      get: () => Effect.die("unused get"),
      reserve: (input) =>
        Effect.succeed({
          ...input,
          hostname: staleHostname,
          tunnelId: null,
          dnsRecordId: null,
          readyAt: null,
          origin: null,
          updatedAt: "generation-1",
          generation: 0,
          tunnelReleasedAt: null,
        }),
      recordTunnel: () => Effect.die("unused recordTunnel"),
      recordDns: () => Effect.die("unused recordDns"),
      markReady: () => Effect.die("unused markReady"),
      enableRecovery: () => Effect.die("unused enableRecovery"),
      listByTunnelNames: () => Effect.die("unused listByTunnelNames"),
      claimRelease: () => Effect.die("unused claimRelease"),
      withClaimedTunnel: () => Effect.die("unused withClaimedTunnel"),
      claimDeprovision: () => Effect.die("unused claimDeprovision"),
      removeClaimed: () => Effect.die("unused removeClaimed"),
    });
    const tunnelLimits = ManagedTunnelLimits.ManagedTunnelLimits.of({
      withCapacity: (_input, reserve) => reserve,
      getOverride: () => Effect.die("unused"),
    });
    const layer = ManagedEndpointProvider.layer.pipe(
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      Layer.provide(RelayConfiguration.layer(config)),
      Layer.provide(ManagedEndpointProvider.layerTunnelClient(makeTunnelClient(tunnelCalls))),
      Layer.provide(ManagedEndpointProvider.layerDnsClient(makeDnsClient(dnsCalls))),
      Layer.provide(
        Layer.succeed(ManagedEndpointAllocations.ManagedEndpointAllocations, allocations),
      ),
      Layer.provide(Layer.succeed(ManagedTunnelLimits.ManagedTunnelLimits, tunnelLimits)),
    );

    return Effect.gen(function* () {
      const provider = yield* ManagedEndpointProvider.ManagedEndpointProvider;
      const error = yield* Effect.flip(
        provider.provision({
          userId: "user_ABC",
          environmentId: "env_ABC",
          origin: { localHttpHost: "127.0.0.1", localHttpPort: 3773 },
          reuseReadyTunnel: true,
        }),
      );

      expect(error).toMatchObject({
        _tag: "ManagedEndpointProvisioningFailed",
        stage: "reserve-allocation",
        reason: "endpoint-mismatch",
        hostname: staleHostname,
      });
      expect(tunnelCalls).toEqual([]);
      expect(dnsCalls).toEqual([]);
    }).pipe(Effect.provide(layer));
  });
});
