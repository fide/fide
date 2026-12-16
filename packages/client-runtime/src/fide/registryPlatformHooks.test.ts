import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as TokenStore from "../authorization/tokenStore.ts";
import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
  PrimaryConnectionRegistration,
  type ConnectionCredential,
} from "../connection/catalog.ts";
import * as Connectivity from "../connection/connectivity.ts";
import * as ConnectionCredentialStore from "../connection/credentialStore.ts";
import * as ConnectionDriver from "../connection/driver.ts";
import {
  BearerConnectionTarget,
  PrimaryConnectionTarget,
  RelayConnectionTarget,
  type ConnectionTarget,
} from "../connection/model.ts";
import * as ConnectionProfileStore from "../connection/profileStore.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import * as ConnectionWakeups from "../connection/wakeups.ts";
import * as ClientCapabilities from "../platform/capabilities.ts";
import * as Persistence from "../platform/persistence.ts";

const TARGET = new PrimaryConnectionTarget({
  environmentId: EnvironmentId.make("environment-1"),
  label: "Test environment",
  httpBaseUrl: "https://environment.example.test",
  wsBaseUrl: "wss://environment.example.test",
});
const RELAY_TARGET = new RelayConnectionTarget({
  environmentId: EnvironmentId.make("environment-relay"),
  label: "Relay environment",
});
const BEARER_TARGET = new BearerConnectionTarget({
  environmentId: EnvironmentId.make("environment-bearer"),
  label: "Bearer environment",
  connectionId: "bearer-connection",
});
const BEARER_PROFILE = new BearerConnectionProfile({
  connectionId: BEARER_TARGET.connectionId,
  environmentId: BEARER_TARGET.environmentId,
  label: BEARER_TARGET.label,
  httpBaseUrl: "https://bearer.example.test",
  wsBaseUrl: "wss://bearer.example.test",
});
const BEARER_CREDENTIAL = new BearerConnectionCredential({
  token: "bearer-token",
});

function replaceRoutes(
  current: ReadonlyArray<ConnectionTarget>,
  environmentId: EnvironmentId,
  routes: ReadonlyArray<ConnectionTarget>,
): ReadonlyArray<ConnectionTarget> {
  return [...current.filter((target) => target.environmentId !== environmentId), ...routes];
}

// Connections never complete: these cases exercise registry bookkeeping, not sessions.
const makeHarness = Effect.fn("FideRegistryPlatformHooks.makeHarness")(function* (
  initialTargets: ReadonlyArray<ConnectionTarget>,
) {
  const storedTargets = yield* Ref.make<ReadonlyArray<ConnectionTarget>>(initialTargets);
  const storedProfiles = yield* Ref.make(new Map<string, BearerConnectionProfile>());
  const storedCredentials = yield* Ref.make(new Map<string, ConnectionCredential>());
  const storedDisabled = yield* Ref.make<ReadonlySet<EnvironmentId>>(new Set());
  const storedRemoved = yield* Ref.make<ReadonlySet<EnvironmentId>>(new Set());
  const storedPinned = yield* Ref.make<ReadonlySet<EnvironmentId>>(new Set());
  const targetStore = Persistence.ConnectionTargetStore.of({
    list: Ref.get(storedTargets),
    listDisabled: Ref.get(storedDisabled).pipe(Effect.map((ids) => [...ids])),
    listRemoved: Ref.get(storedRemoved).pipe(Effect.map((ids) => [...ids])),
    listPinned: Ref.get(storedPinned).pipe(Effect.map((ids) => [...ids])),
  });
  const registrationStore = Persistence.ConnectionRegistrationStore.of({
    register: (registration, routes) =>
      Effect.gen(function* () {
        yield* Ref.update(storedRemoved, (current) => {
          const next = new Set(current);
          next.delete(registration.target.environmentId);
          return next;
        });
        yield* Ref.update(storedTargets, (current) =>
          replaceRoutes(current, registration.target.environmentId, routes),
        );
        if (registration._tag === "BearerConnectionRegistration") {
          yield* Ref.update(storedProfiles, (current) =>
            new Map(current).set(registration.profile.connectionId, registration.profile),
          );
          yield* Ref.update(storedCredentials, (current) =>
            new Map(current).set(registration.target.connectionId, registration.credential),
          );
        }
      }),
    setRoutes: (environmentId, routes) =>
      Ref.update(storedTargets, (current) => replaceRoutes(current, environmentId, routes)),
    remove: (environmentId) =>
      Ref.update(storedRemoved, (current) => new Set(current).add(environmentId)).pipe(
        Effect.andThen(
          Ref.update(storedTargets, (current) =>
            current.filter((target) => target.environmentId !== environmentId),
          ),
        ),
      ),
    setEnabled: (environmentId, enabled) =>
      Ref.update(storedDisabled, (current) => {
        const next = new Set(current);
        if (enabled) {
          next.delete(environmentId);
        } else {
          next.add(environmentId);
        }
        return next;
      }),
    forgetRemoved: Ref.set(storedRemoved, new Set()),
    setPinned: (environmentId, pinned) =>
      Ref.update(storedPinned, (current) => {
        const next = new Set(current);
        if (pinned) {
          next.add(environmentId);
        } else {
          next.delete(environmentId);
        }
        return next;
      }),
  });
  const cacheStore = Persistence.EnvironmentCacheStore.of({
    loadShell: () => Effect.succeedNone,
    saveShell: () => Effect.void,
    loadThread: () => Effect.succeedNone,
    saveThread: () => Effect.void,
    removeThread: () => Effect.void,
    loadServerConfig: () => Effect.succeedNone,
    saveServerConfig: () => Effect.void,
    loadVcsRefs: () => Effect.succeedNone,
    saveVcsRefs: () => Effect.void,
    removeVcsRefs: () => Effect.void,
    clearVcsRefs: () => Effect.void,
    clear: () => Effect.void,
  });
  const networkStatus = yield* SubscriptionRef.make<"unknown" | "offline" | "online">("online");
  const profileStore = ConnectionProfileStore.ConnectionProfileStore.of({
    get: (connectionId) =>
      Ref.get(storedProfiles).pipe(
        Effect.map((current) => Option.fromUndefinedOr(current.get(connectionId))),
      ),
    put: (profile) =>
      Ref.update(storedProfiles, (current) =>
        new Map(current).set(profile.connectionId, profile as BearerConnectionProfile),
      ),
    remove: (connectionId) =>
      Ref.update(storedProfiles, (current) => {
        const next = new Map(current);
        next.delete(connectionId);
        return next;
      }),
  });
  const credentialStore = ConnectionCredentialStore.ConnectionCredentialStore.of({
    get: (connectionId) =>
      Ref.get(storedCredentials).pipe(
        Effect.map((current) => Option.fromUndefinedOr(current.get(connectionId))),
      ),
    put: (connectionId, credential) =>
      Ref.update(storedCredentials, (current) => new Map(current).set(connectionId, credential)),
    remove: (connectionId) =>
      Ref.update(storedCredentials, (current) => {
        const next = new Map(current);
        next.delete(connectionId);
        return next;
      }),
  });
  const driver = ConnectionDriver.ConnectionDriver.of({
    connect: () => Effect.never,
    preflight: () => Effect.succeed<ConnectionDriver.RoutePreflight>("unchecked"),
    checkHost: () => Effect.succeed<ConnectionDriver.RouteCheck>("unchecked"),
  });

  const layer = EnvironmentRegistry.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(Persistence.ConnectionTargetStore, targetStore),
        Layer.succeed(Persistence.ConnectionRegistrationStore, registrationStore),
        Layer.succeed(ConnectionProfileStore.ConnectionProfileStore, profileStore),
        Layer.succeed(ConnectionCredentialStore.ConnectionCredentialStore, credentialStore),
        Layer.succeed(
          TokenStore.RemoteDpopAccessTokenStore,
          TokenStore.RemoteDpopAccessTokenStore.of({
            get: () => Effect.succeedNone,
            put: () => Effect.void,
            remove: () => Effect.void,
          }),
        ),
        Layer.succeed(
          ClientCapabilities.SshEnvironmentGateway,
          ClientCapabilities.SshEnvironmentGateway.of({
            provision: () => Effect.die(new Error("SSH provisioning is not used.")),
            prepare: () => Effect.die(new Error("SSH preparation is not used.")),
            disconnect: () => Effect.void,
          }),
        ),
        Layer.succeed(
          Connectivity.Connectivity,
          Connectivity.Connectivity.of({
            status: SubscriptionRef.get(networkStatus),
            changes: SubscriptionRef.changes(networkStatus),
          }),
        ),
        Layer.succeed(
          ConnectionWakeups.ConnectionWakeups,
          ConnectionWakeups.ConnectionWakeups.of({ changes: Stream.never }),
        ),
        Layer.succeed(ConnectionDriver.ConnectionDriver, driver),
        Layer.succeed(Persistence.EnvironmentCacheStore, cacheStore),
        Layer.succeed(
          Persistence.EnvironmentOwnedDataCleanup,
          Persistence.EnvironmentOwnedDataCleanup.of({ clear: () => Effect.void }),
        ),
      ),
    ),
  );

  return { layer };
});

describe("EnvironmentRegistry platform hooks", () => {
  it.effect("routes platform remove and setEnabled through optional platform hooks", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness([RELAY_TARGET]);
      const removedIds: Array<EnvironmentId> = [];
      const toggled: Array<{ readonly environmentId: EnvironmentId; readonly enabled: boolean }> =
        [];

      yield* Effect.gen(function* () {
        const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
        yield* registry.start;
        const cloudRegistration = new BearerConnectionRegistration({
          target: BEARER_TARGET,
          profile: BEARER_PROFILE,
          credential: BEARER_CREDENTIAL,
        });
        yield* registry.reconcilePlatform(
          [new PrimaryConnectionRegistration({ target: TARGET }), cloudRegistration],
          {
            onRemove: (environmentId) =>
              Effect.sync(() => {
                removedIds.push(environmentId);
                return environmentId === BEARER_TARGET.environmentId;
              }),
            onSetEnabled: (environmentId, enabled) =>
              Effect.sync(() => {
                toggled.push({ environmentId, enabled });
              }),
          },
        );

        // Unhandled platform environment still rejects removal.
        const error = yield* Effect.flip(registry.remove(TARGET.environmentId));
        expect(error._tag).toBe("PlatformEnvironmentRemovalError");
        expect(removedIds).toEqual([TARGET.environmentId]);

        // Handled platform environment succeeds without throwing.
        yield* registry.remove(BEARER_TARGET.environmentId);
        expect(removedIds).toEqual([TARGET.environmentId, BEARER_TARGET.environmentId]);

        // Platform setEnabled invokes the platform hook; non-platform setEnabled does not.
        yield* registry.setEnabled(BEARER_TARGET.environmentId, false);
        yield* registry.setEnabled(RELAY_TARGET.environmentId, false);
        expect(toggled).toEqual([{ environmentId: BEARER_TARGET.environmentId, enabled: false }]);
      }).pipe(Effect.provide(harness.layer), Effect.scoped);
    }),
  );
});
