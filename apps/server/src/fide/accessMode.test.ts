import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import { CLOUD_LINKED_USER_ID } from "../cloud/config.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import {
  type AccessModeServices,
  runAccessSetModeOperation,
  setEnvironmentAccessModeAsCaller,
} from "./accessMode.ts";
import { readCallerContext, recordMintIdentity, recordPairingIdentity } from "./linkIdentity.ts";
import { providerEligibilityExemption } from "./providerEligibility.ts";

const WORKSPACE = "workspace_acme";
const ALICE = "workspace_acme:user_alice";
const BOB = "workspace_acme:user_bob";

const layer = EnvironmentAuth.layer.pipe(
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provideMerge(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "fide-access-mode-test-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const services = Effect.gen(function* () {
  return {
    secrets: yield* ServerSecretStore.ServerSecretStore,
    sessions: yield* SessionStore.SessionStore,
    environmentAuth: yield* EnvironmentAuth.EnvironmentAuth,
  } satisfies AccessModeServices;
});

const linkTo = (secrets: AccessModeServices["secrets"], linkUserId: string) =>
  secrets.set(CLOUD_LINKED_USER_ID, new TextEncoder().encode(linkUserId));

const linkedUserId = (secrets: AccessModeServices["secrets"]) =>
  secrets
    .get(CLOUD_LINKED_USER_ID)
    .pipe(Effect.map(Option.map((bytes) => new TextDecoder().decode(bytes))));

const memberSession = (
  sessions: AccessModeServices["sessions"],
  subject: "cloud-connect" | "one-time-token",
  proofKeyThumbprint: string,
) =>
  sessions.issue({
    subject,
    method: "dpop-access-token",
    proofKeyThumbprint,
    ttl: Duration.hours(1),
    client: { label: proofKeyThumbprint, deviceType: "desktop" },
  });

const contextOf = (
  secrets: AccessModeServices["secrets"],
  subject: string,
  proofKeyThumbprint?: string,
) =>
  readCallerContext(secrets, {
    session: { subject, ...(proofKeyThumbprint ? { proofKeyThumbprint } : {}) },
    isLoopback: false,
  });

// A `Shared` relay link owned by Alice, with Alice, Bob (relay and direct pairing), an unrecorded
// relay client, and a local session connected.
const sharedEnvironment = Effect.gen(function* () {
  const env = yield* services;
  const { secrets, sessions } = env;
  yield* linkTo(secrets, WORKSPACE);
  const mint = (thumbprint: string, callerUserId: string) =>
    recordMintIdentity(secrets, {
      linkUserId: WORKSPACE,
      proof: { clientProofKeyThumbprint: thumbprint, ownerUserId: ALICE, callerUserId },
    });
  yield* mint("alice-key", ALICE);
  yield* mint("bob-key", BOB);
  yield* recordPairingIdentity(secrets, {
    linkUserId: WORKSPACE,
    ownerUserId: ALICE,
    callerUserId: BOB,
    proofKeyThumbprint: "bob-pairing-key",
  });
  const sessionsByName = {
    alice: yield* memberSession(sessions, "cloud-connect", "alice-key"),
    bob: yield* memberSession(sessions, "cloud-connect", "bob-key"),
    bobPairing: yield* memberSession(sessions, "one-time-token", "bob-pairing-key"),
    unrecorded: yield* memberSession(sessions, "cloud-connect", "unrecorded-key"),
    local: yield* sessions.issue({ subject: "fide-control", ttl: Duration.hours(1) }),
  };
  return { ...env, sessionsByName };
});

const activeSessionIds = (sessions: AccessModeServices["sessions"]) =>
  sessions.listActive().pipe(Effect.map((active) => active.map((session) => session.sessionId)));

describe("Fide live access mode", () => {
  it.effect("unsharing cuts off teammates' sessions and sockets, keeping the owner's", () =>
    Effect.gen(function* () {
      const env = yield* sharedEnvironment;
      const { alice, bob, local } = env.sessionsByName;
      const bobContext = yield* contextOf(env.secrets, "cloud-connect", "bob-key");
      expect(bobContext).toMatchObject({ accessScope: "shared", callerUserId: BOB });
      expect(providerEligibilityExemption(bobContext)).toBeNull();
      // ws.ts races each socket against this; it completing is the socket closing.
      const bobSocket = yield* env.sessions
        .awaitInvalidation(bob.sessionId, "bob-key")
        .pipe(Effect.forkChild);

      expect(
        yield* setEnvironmentAccessModeAsCaller(env, bobContext, "personal").pipe(Effect.flip),
      ).toMatchObject({
        _tag: "FideAccessModeError",
      });

      const aliceContext = yield* contextOf(env.secrets, "cloud-connect", "alice-key");
      expect(providerEligibilityExemption(aliceContext)).toBe("owner");
      expect(yield* setEnvironmentAccessModeAsCaller(env, aliceContext, "personal")).toEqual({
        revokedSessions: 3,
      });

      yield* Fiber.join(bobSocket);
      expect((yield* activeSessionIds(env.sessions)).toSorted()).toEqual(
        [alice.sessionId, local.sessionId].toSorted(),
      );
      expect(yield* linkedUserId(env.secrets)).toEqual(Option.some(ALICE));
      const after = yield* contextOf(env.secrets, "cloud-connect", "alice-key");
      expect(after.accessScope).toBe("personal");
      expect(providerEligibilityExemption(after)).toBe("access-scope");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("sharing records the owner's existing sessions as the owner's", () =>
    Effect.gen(function* () {
      const env = yield* services;
      yield* linkTo(env.secrets, ALICE);
      const alice = yield* memberSession(env.sessions, "cloud-connect", "alice-share-key");
      expect(
        yield* runAccessSetModeOperation(env, { accessMode: "shared", ownerUserId: BOB }),
      ).toEqual({
        ok: false,
        message: "This environment is linked to a different workspace or owner.",
      });
      expect(
        yield* runAccessSetModeOperation(env, { accessMode: "shared", ownerUserId: ALICE }),
      ).toEqual({ ok: true, result: { operation: "access.setMode", revokedSessions: 0 } });

      expect(yield* linkedUserId(env.secrets)).toEqual(Option.some(WORKSPACE));
      const context = yield* contextOf(env.secrets, "cloud-connect", "alice-share-key");
      expect(context).toMatchObject({
        accessScope: "shared",
        ownerUserId: ALICE,
        callerUserId: ALICE,
      });
      expect(providerEligibilityExemption(context)).toBe("owner");
      expect(yield* activeSessionIds(env.sessions)).toContain(alice.sessionId);
    }).pipe(Effect.provide(layer)),
  );
});
