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
  runAccessRevokeMemberOperation,
  runAccessSetModeOperation,
  setEnvironmentAccessMode,
  setEnvironmentAccessModeAsCaller,
  wsSessionCredentialId,
} from "./accessMode.ts";
import type { ExternalTurnRegistry } from "./client/ExternalTurnRegistry.ts";
import {
  FIDE_PAIRING_SUBJECT,
  readCallerContext,
  recordMintIdentity,
  recordPairingIdentity,
} from "./linkIdentity.ts";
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
  subject: "cloud-connect" | "one-time-token" | typeof FIDE_PAIRING_SUBJECT,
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

  it.effect("revokes only the removed member's sessions and preserves other members, local pairings, and newer memberships", () =>
    Effect.gen(function* () {
      const env = yield* services;
      yield* linkTo(env.secrets, WORKSPACE);
      yield* recordPairingIdentity(env.secrets, {
        linkUserId: WORKSPACE,
        ownerUserId: ALICE,
        callerUserId: ALICE,
        proofKeyThumbprint: "alice-dev",
        membershipId: "mem_alice",
      });
      yield* recordPairingIdentity(env.secrets, {
        linkUserId: WORKSPACE,
        ownerUserId: ALICE,
        callerUserId: BOB,
        proofKeyThumbprint: "bob-dev-1",
        membershipId: "mem_bob_old",
      });
      yield* recordPairingIdentity(env.secrets, {
        linkUserId: WORKSPACE,
        ownerUserId: ALICE,
        callerUserId: BOB,
        proofKeyThumbprint: "bob-dev-2",
        membershipId: "mem_bob_old",
      });
      yield* recordPairingIdentity(env.secrets, {
        linkUserId: WORKSPACE,
        ownerUserId: ALICE,
        callerUserId: BOB,
        proofKeyThumbprint: "bob-rejoined",
        membershipId: "mem_bob_new",
      });
      const alice = yield* memberSession(env.sessions, FIDE_PAIRING_SUBJECT, "alice-dev");
      const bob1 = yield* memberSession(env.sessions, FIDE_PAIRING_SUBJECT, "bob-dev-1");
      const bob2 = yield* memberSession(env.sessions, "cloud-connect", "bob-dev-2");
      const bobNew = yield* memberSession(env.sessions, FIDE_PAIRING_SUBJECT, "bob-rejoined");
      const local = yield* memberSession(env.sessions, "one-time-token", "local-key");

      // Wrong workspace is refused.
      expect(
        yield* runAccessRevokeMemberOperation(env, {
          workspaceUserId: "workspace_other",
          memberUserId: "workspace_other:user_bob",
        }),
      ).toEqual({ ok: false, message: "This environment is not Shared with that workspace." });

      // Revoking bob's old membership closes both old devices without touching alice, local, or bob's newer membership.
      const bobSocket = yield* env.sessions
        .awaitInvalidation(bob1.sessionId, "bob-dev-1")
        .pipe(Effect.forkChild);
      expect(
        yield* runAccessRevokeMemberOperation(env, {
          workspaceUserId: WORKSPACE,
          memberUserId: BOB,
          membershipId: "mem_bob_old",
        }),
      ).toEqual({ ok: true, result: { operation: "access.revokeMember", revokedSessions: 2 } });

      yield* Fiber.join(bobSocket);
      expect((yield* activeSessionIds(env.sessions)).toSorted()).toEqual(
        [alice.sessionId, bobNew.sessionId, local.sessionId].toSorted(),
      );
      expect(yield* activeSessionIds(env.sessions)).not.toContain(bob2.sessionId);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("interrupts attributable WS turns on confirmed removal and Personal switch without touching other members", () =>
    Effect.gen(function* () {
      const env = yield* services;
      yield* linkTo(env.secrets, WORKSPACE);
      yield* recordPairingIdentity(env.secrets, {
        linkUserId: WORKSPACE,
        ownerUserId: ALICE,
        callerUserId: ALICE,
        proofKeyThumbprint: "alice-dev",
        membershipId: "mem_alice",
      });
      yield* recordPairingIdentity(env.secrets, {
        linkUserId: WORKSPACE,
        ownerUserId: ALICE,
        callerUserId: BOB,
        proofKeyThumbprint: "bob-dev-1",
        membershipId: "mem_bob",
      });
      yield* recordPairingIdentity(env.secrets, {
        linkUserId: WORKSPACE,
        ownerUserId: ALICE,
        callerUserId: BOB,
        proofKeyThumbprint: "bob-dev-2",
        membershipId: "mem_bob",
      });
      const alice = yield* memberSession(env.sessions, FIDE_PAIRING_SUBJECT, "alice-dev");
      const bob1 = yield* memberSession(env.sessions, FIDE_PAIRING_SUBJECT, "bob-dev-1");
      const bob2 = yield* memberSession(env.sessions, "cloud-connect", "bob-dev-2");

      const interrupted: Array<string> = [];
      const fakeRegistry = {
        interruptForCredential: (credentialId: string) =>
          Effect.sync(() => {
            interrupted.push(credentialId);
          }),
      } as unknown as ExternalTurnRegistry["Service"];

      expect(
        yield* runAccessRevokeMemberOperation(
          { ...env, externalTurnRegistry: fakeRegistry },
          { workspaceUserId: WORKSPACE, memberUserId: BOB, membershipId: "mem_bob" },
        ),
      ).toEqual({ ok: true, result: { operation: "access.revokeMember", revokedSessions: 2 } });

      expect(interrupted.toSorted()).toEqual(
        [wsSessionCredentialId(bob1.sessionId), wsSessionCredentialId(bob2.sessionId)].toSorted(),
      );
      expect(interrupted).not.toContain(wsSessionCredentialId(alice.sessionId));

      // Personal switch interrupts remaining teammates too, and still succeeds if interruption fails.
      const carol = yield* memberSession(env.sessions, FIDE_PAIRING_SUBJECT, "carol-dev");
      const failingRegistry = {
        interruptForCredential: () => Effect.fail("interrupt failed" as never),
      } as unknown as ExternalTurnRegistry["Service"];

      expect(
        yield* setEnvironmentAccessMode(
          { ...env, externalTurnRegistry: failingRegistry },
          { accessMode: "personal", ownerUserId: ALICE },
        ),
      ).toEqual({ revokedSessions: 1 });
      expect(yield* activeSessionIds(env.sessions)).not.toContain(carol.sessionId);
      expect(yield* activeSessionIds(env.sessions)).toContain(alice.sessionId);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("issues non-renewable sandbox pairings without Connect device trust and revokes them on removal", () =>
    Effect.gen(function* () {
      const env = yield* services;
      yield* linkTo(env.secrets, WORKSPACE);
      yield* recordPairingIdentity(env.secrets, {
        linkUserId: WORKSPACE,
        ownerUserId: ALICE,
        callerUserId: BOB,
        proofKeyThumbprint: "bob-sandbox-dpop",
        membershipId: "mem_bob",
      });
      const pairing = yield* env.environmentAuth.createPairingLink({
        ttl: Duration.minutes(5),
        subject: FIDE_PAIRING_SUBJECT,
        proofKeyThumbprint: "bob-sandbox-dpop",
        label: "Fide pairing",
      });
      const exchanged = yield* env.environmentAuth.exchangeBootstrapCredentialForAccessToken(
        pairing.credential,
        undefined,
        { deviceType: "desktop" },
        { proofKeyThumbprint: "bob-sandbox-dpop" },
      );
      expect(exchanged.token_type).toBe("DPoP");
      expect((yield* env.sessions.listActive()).map((s) => s.subject)).toEqual([
        FIDE_PAIRING_SUBJECT,
      ]);
      // Does not pollute T3 Connect trusted devices.
      expect(yield* env.environmentAuth.listConnectDevices()).toEqual([]);
      // Non-renewable: renewAccessToken fails.
      const renewAttempt = yield* env.environmentAuth
        .renewAccessToken(exchanged.access_token, "bob-sandbox-dpop", Effect.void)
        .pipe(Effect.flip);
      expect(renewAttempt._tag).not.toBeUndefined();
      // Still revoked immediately by access.revokeMember.
      expect(
        yield* runAccessRevokeMemberOperation(env, {
          workspaceUserId: WORKSPACE,
          memberUserId: BOB,
          membershipId: "mem_bob",
        }),
      ).toEqual({ ok: true, result: { operation: "access.revokeMember", revokedSessions: 1 } });
      expect(yield* activeSessionIds(env.sessions)).toEqual([]);
    }).pipe(Effect.provide(layer)),
  );
});
