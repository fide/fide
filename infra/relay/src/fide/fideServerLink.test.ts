// @effect-diagnostics-next-line nodeBuiltinImport:off -- Effect's Crypto has no generateKeyPairSync or sign.
import * as NodeCrypto from "node:crypto";
import * as EffectNodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  RelayCloudMintCredentialRequest,
  type RelayCloudMintCredentialProofPayload,
  type RelayEnvironmentLinkProofPayload,
  type RelayEnvironmentLinkRequest,
  type RelayEnvironmentMintResponseProofPayload,
} from "@t3tools/contracts/relay";
import { RELAY_LINK_PROOF_TYP, RELAY_MINT_RESPONSE_TYP } from "@t3tools/shared/relayJwt";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { HttpClient, type HttpClientRequest, HttpClientResponse } from "effect/http";
import * as HttpApiError from "effect/http-api/HttpApiError";

import * as CloudMintSigner from "../auth/CloudMintSigner.ts";
import * as DpopProofs from "../auth/DpopProofs.ts";
import * as RelayTokens from "../auth/RelayTokens.ts";
import * as RelayConfiguration from "../Config.ts";
import * as RelayDb from "../db.ts";
import * as EnvironmentConnector from "../environments/EnvironmentConnector.ts";
import * as EnvironmentCredentials from "../environments/EnvironmentCredentials.ts";
import * as EnvironmentLinker from "../environments/EnvironmentLinker.ts";
import * as EnvironmentLinks from "../environments/EnvironmentLinks.ts";
import * as ManagedEndpointAllocations from "../environments/ManagedEndpointAllocations.ts";
import * as ManagedEndpointProvider from "../environments/ManagedEndpointProvider.ts";
import * as RelayHttpApi from "../http/Api.ts";

const WORKSPACE = "workspace_acme";
const ALICE = "workspace_acme:user_alice";
const BOB = "workspace_acme:user_bob";
const ENVIRONMENT_ID = "env-fide-server";
const isUnauthorized = Schema.is(HttpApiError.Unauthorized);

const keyPair = () =>
  NodeCrypto.generateKeyPairSync("ed25519", {
    privateKeyEncoding: { format: "pem", type: "pkcs8" },
    publicKeyEncoding: { format: "pem", type: "spki" },
  });
const relayKeyPair = keyPair();
const environmentKeyPair = keyPair();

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
  cloudMintPrivateKey: Redacted.make(relayKeyPair.privateKey),
  cloudMintPublicKey: relayKeyPair.publicKey,
  managedEndpointBaseDomain: "example.test",
  managedEndpointNamespace: undefined,
});

function signTestJwt(payload: object, typ: string, privateKey: string): string {
  const header = Buffer.from(JSON.stringify({ alg: "EdDSA", typ })).toString("base64url");
  const encodedPayload = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signingInput = `${header}.${encodedPayload}`;
  return `${signingInput}.${NodeCrypto.sign(null, Buffer.from(signingInput), privateKey).toString("base64url")}`;
}

function decodeJwtPayload<T>(token: string): T {
  const payload = token.split(".")[1];
  if (!payload) throw new Error("Missing JWT payload.");
  return JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as T;
}

const unusedLinks: EnvironmentLinks.EnvironmentLinks["Service"] = {
  upsert: () => Effect.die("unused upsert"),
  listDeliveryUsersForEnvironment: () => Effect.succeed([]),
  listForUser: () => Effect.succeed([]),
  getForUser: () => Effect.succeed(null),
  findActiveManagedForEnvironment: () => Effect.succeed([]),
  updateLiveActivityPreference: () => Effect.die("unused updateLiveActivityPreference"),
  setHoldWebhooksWhileOffline: () => Effect.void,
  revokeForUser: () => Effect.succeed(false),
  pruneRevoked: Effect.succeed(0),
};

const linkedRecord = (
  overrides: Partial<EnvironmentLinks.RelayLinkedEnvironmentRecord>,
): EnvironmentLinks.RelayLinkedEnvironmentRecord => ({
  environmentId: ENVIRONMENT_ID as EnvironmentLinks.RelayLinkedEnvironmentRecord["environmentId"],
  label: "Fide Server Test",
  endpoint: {
    httpBaseUrl: "https://env.example.test/",
    wsBaseUrl: "wss://env.example.test/ws",
    providerKind: "cloudflare_tunnel",
  },
  linkedAt: "2026-12-01T00:00:00.000Z",
  environmentPublicKey: environmentKeyPair.publicKey,
  ...overrides,
});

describe("EnvironmentLinker fideServer requirement", () => {
  // The key a link stores is the one its proof carried.
  const linkedKey = environmentKeyPair.publicKey.trim();
  const makeLinkRequest = (userId: string, capabilities: { readonly fideServer?: boolean }) =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const expiresAt = DateTime.add(now, { minutes: 5 });
      const relayTokens = yield* RelayTokens.RelayTokens;
      const challenge = yield* relayTokens.issueLinkChallenge({
        userId,
        request: {
          notificationsEnabled: true,
          liveActivitiesEnabled: true,
          managedTunnelsEnabled: false,
        },
        jti: `challenge-${userId}`,
        issuedAtEpochSeconds: Math.floor(now.epochMilliseconds / 1_000),
        expiresAtEpochSeconds: Math.floor(expiresAt.epochMilliseconds / 1_000),
      });
      const environmentId = ENVIRONMENT_ID as RelayEnvironmentLinkProofPayload["environmentId"];
      const payload = {
        iss: `t3-env:${ENVIRONMENT_ID}`,
        aud: "https://relay.example.test",
        sub: ENVIRONMENT_ID,
        jti: `link-proof-${userId}`,
        iat: Math.floor(now.epochMilliseconds / 1_000),
        exp: Math.floor(expiresAt.epochMilliseconds / 1_000),
        challenge,
        environmentId,
        descriptor: {
          environmentId,
          label: "Fide Server Test",
          platform: { os: "linux", arch: "x64" },
          serverVersion: "0.0.0-test",
          capabilities: { repositoryIdentity: true, ...capabilities },
        },
        environmentPublicKey: environmentKeyPair.publicKey.trim(),
        endpoint: {
          httpBaseUrl: "https://env.example.test/",
          wsBaseUrl: "wss://env.example.test/",
          providerKind: "manual",
        },
        origin: { localHttpHost: "127.0.0.1", localHttpPort: 3773 },
        scopes: ["agent_activity_notifications"],
      } satisfies RelayEnvironmentLinkProofPayload;
      return {
        proof: signTestJwt(payload, RELAY_LINK_PROOF_TYP, environmentKeyPair.privateKey),
        notificationsEnabled: true,
        liveActivitiesEnabled: true,
        managedTunnelsEnabled: false,
      } satisfies RelayEnvironmentLinkRequest;
    });

  const layerLinker = (
    upserts: Array<Parameters<EnvironmentLinks.EnvironmentLinks["Service"]["upsert"]>[0]>,
    existing: Readonly<Record<string, EnvironmentLinks.RelayLinkedEnvironmentRecord>> = {},
  ) =>
    EnvironmentLinker.layer.pipe(
      Layer.provideMerge(RelayTokens.layer.pipe(Layer.provide(CloudMintSigner.layer))),
      Layer.provide(
        Layer.mergeAll(
          RelayConfiguration.layer(config),
          Layer.succeed(RelayDb.RelayTransactions, { withTransaction: (effect) => effect }),
          Layer.succeed(DpopProofs.DpopProofReplay, {
            verifyAndConsume: () => Effect.die("unused verifyAndConsume"),
            consume: () => Effect.succeed(true),
            pruneExpired: Effect.void,
          }),
          Layer.succeed(EnvironmentLinks.EnvironmentLinks, {
            ...unusedLinks,
            getForUser: ({ userId }) => Effect.succeed(existing[userId] ?? null),
            upsert: (input) => Effect.sync(() => void upserts.push(input)),
          }),
          Layer.succeed(EnvironmentCredentials.EnvironmentCredentials, {
            create: () => Effect.succeed("t3env_credential_secret"),
            authenticate: () => Effect.succeedNone,
            revokeForEnvironmentPublicKey: () => Effect.succeed(false),
            pruneRevoked: Effect.succeed(0),
          }),
          Layer.succeed(ManagedEndpointProvider.ManagedEndpointProvider, {
            reconcileOrigin: () => Effect.succeed("ready"),
            prepareDeprovision: () => Effect.succeed(null),
            deprovision: () => Effect.succeed(true),
            release: () => Effect.succeed(true),
            provision: () => Effect.die("unused provision"),
          }),
        ),
      ),
      Layer.provideMerge(EffectNodeCrypto.layerSignature),
    );

  it.effect("rejects a stock t3 server linking as Shared", () => {
    const upserts: Array<Parameters<EnvironmentLinks.EnvironmentLinks["Service"]["upsert"]>[0]> =
      [];
    return Effect.gen(function* () {
      const linker = yield* EnvironmentLinker.EnvironmentLinker;
      const request = yield* makeLinkRequest(WORKSPACE, {});
      const result = yield* Effect.result(
        linker.link({ userId: WORKSPACE, personalUserId: ALICE, request }),
      );
      expect(Result.isFailure(result)).toBe(true);
      if (Result.isFailure(result)) {
        expect(result.failure).toMatchObject({
          _tag: "EnvironmentLinkProofInvalid",
          reason: "fide_server_required",
        });
      }
      expect(upserts).toEqual([]);
    }).pipe(Effect.provide(layerLinker(upserts)));
  });

  it.effect("links a fide server as Shared and records the linking member", () => {
    const upserts: Array<Parameters<EnvironmentLinks.EnvironmentLinks["Service"]["upsert"]>[0]> =
      [];
    return Effect.gen(function* () {
      const linker = yield* EnvironmentLinker.EnvironmentLinker;
      const request = yield* makeLinkRequest(WORKSPACE, { fideServer: true });
      yield* linker.link({ userId: WORKSPACE, personalUserId: ALICE, request });
      expect(upserts).toHaveLength(1);
      expect(upserts[0]).toMatchObject({ userId: WORKSPACE, ownerUserId: ALICE });
      expect(upserts[0]?.proof.descriptor.capabilities.fideServer).toBe(true);
    }).pipe(Effect.provide(layerLinker(upserts)));
  });

  it.effect("records no owner for a team-owned sandbox link", () => {
    const upserts: Array<Parameters<EnvironmentLinks.EnvironmentLinks["Service"]["upsert"]>[0]> =
      [];
    return Effect.gen(function* () {
      const linker = yield* EnvironmentLinker.EnvironmentLinker;
      const request = yield* makeLinkRequest(WORKSPACE, { fideServer: true });
      yield* linker.link({ userId: WORKSPACE, request });
      expect(upserts[0]).toMatchObject({ userId: WORKSPACE, ownerUserId: null });
    }).pipe(Effect.provide(layerLinker(upserts)));
  });

  it.effect("relinks a Personal token to the Shared link its owner switched to", () => {
    const upserts: Array<Parameters<EnvironmentLinks.EnvironmentLinks["Service"]["upsert"]>[0]> =
      [];
    const existing = {
      [WORKSPACE]: linkedRecord({
        ownerUserId: ALICE,
        fideServer: true,
        environmentPublicKey: linkedKey,
      }),
    };
    return Effect.gen(function* () {
      const linker = yield* EnvironmentLinker.EnvironmentLinker;
      const request = yield* makeLinkRequest(ALICE, { fideServer: true });
      const result = yield* linker.link({ userId: ALICE, request });
      expect(result.linkUserId).toBe(WORKSPACE);
      expect(upserts[0]).toMatchObject({ userId: WORKSPACE, ownerUserId: ALICE });
    }).pipe(Effect.provide(layerLinker(upserts, existing)));
  });

  it.effect("relinks a Shared token to the Personal link its owner switched to", () => {
    const upserts: Array<Parameters<EnvironmentLinks.EnvironmentLinks["Service"]["upsert"]>[0]> =
      [];
    const existing = {
      [ALICE]: linkedRecord({ ownerUserId: ALICE, environmentPublicKey: linkedKey }),
    };
    return Effect.gen(function* () {
      const linker = yield* EnvironmentLinker.EnvironmentLinker;
      const request = yield* makeLinkRequest(WORKSPACE, { fideServer: true });
      const result = yield* linker.link({ userId: WORKSPACE, personalUserId: ALICE, request });
      expect(result.linkUserId).toBe(ALICE);
      expect(upserts[0]).toMatchObject({ userId: ALICE, ownerUserId: ALICE });
    }).pipe(Effect.provide(layerLinker(upserts, existing)));
  });

  it.effect("keeps a member's relink off a teammate's Shared link", () => {
    const upserts: Array<Parameters<EnvironmentLinks.EnvironmentLinks["Service"]["upsert"]>[0]> =
      [];
    const existing = {
      [WORKSPACE]: linkedRecord({
        ownerUserId: BOB,
        fideServer: true,
        environmentPublicKey: linkedKey,
      }),
    };
    return Effect.gen(function* () {
      const linker = yield* EnvironmentLinker.EnvironmentLinker;
      const request = yield* makeLinkRequest(ALICE, { fideServer: true });
      const result = yield* linker.link({ userId: ALICE, request });
      expect(result.linkUserId).toBe(ALICE);
      expect(upserts[0]).toMatchObject({ userId: ALICE, ownerUserId: ALICE });
    }).pipe(Effect.provide(layerLinker(upserts, existing)));
  });

  it.effect("keeps Personal open to stock t3 servers", () => {
    const upserts: Array<Parameters<EnvironmentLinks.EnvironmentLinks["Service"]["upsert"]>[0]> =
      [];
    return Effect.gen(function* () {
      const linker = yield* EnvironmentLinker.EnvironmentLinker;
      const request = yield* makeLinkRequest(ALICE, {});
      yield* linker.link({ userId: ALICE, personalUserId: ALICE, request });
      expect(upserts[0]).toMatchObject({ userId: ALICE, ownerUserId: ALICE });
    }).pipe(Effect.provide(layerLinker(upserts)));
  });
});

describe("tunnel recovery fideServer requirement", () => {
  const recoveryLayer = (link: EnvironmentLinks.RelayLinkedEnvironmentRecord) =>
    Layer.mergeAll(
      Layer.succeed(EnvironmentLinks.EnvironmentLinks, {
        ...unusedLinks,
        getForUser: () => Effect.succeed(link),
      }),
      Layer.succeed(ManagedEndpointAllocations.ManagedEndpointAllocations, {
        getByTunnelName: () => Effect.die("unused"),
        get: () => Effect.die("unused"),
        reserve: () => Effect.die("unused"),
        recordTunnel: () => Effect.die("unused"),
        recordDns: () => Effect.die("unused"),
        markReady: () => Effect.die("unused"),
        enableRecovery: () => Effect.die("unused"),
        listByTunnelNames: () => Effect.die("unused"),
        claimRelease: () => Effect.die("unused"),
        withClaimedTunnel: () => Effect.die("unused"),
        claimDeprovision: () => Effect.die("unused"),
        removeClaimed: () => Effect.die("unused"),
      }),
      Layer.succeed(ManagedEndpointProvider.ManagedEndpointProvider, {
        reconcileOrigin: () => Effect.succeed("recovery_required"),
        prepareDeprovision: () => Effect.succeed(null),
        deprovision: () => Effect.succeed(true),
        release: () => Effect.succeed(true),
        provision: () => Effect.die("unused provision"),
      }),
    );
  const register = (userId: string) =>
    RelayHttpApi.registerEnvironmentTunnelRecovery({
      userId,
      environmentId: ENVIRONMENT_ID,
      environmentPublicKey: environmentKeyPair.publicKey,
      tunnelId: "tunnel-id",
      origin: { localHttpHost: "127.0.0.1", localHttpPort: 3773 },
    });

  it.effect("rejects a Shared link that no fide server made on reconnect", () =>
    Effect.gen(function* () {
      const result = yield* Effect.result(register(WORKSPACE));
      expect(Result.isFailure(result) && isUnauthorized(result.failure)).toBe(true);
    }).pipe(Effect.provide(recoveryLayer(linkedRecord({ ownerUserId: ALICE })))),
  );

  it.effect("lets a fide server reconnect its Shared link", () =>
    Effect.gen(function* () {
      expect(yield* register(WORKSPACE)).toEqual({ status: "recovery_required" });
    }).pipe(Effect.provide(recoveryLayer(linkedRecord({ ownerUserId: ALICE, fideServer: true })))),
  );

  it.effect("lets a stock t3 server reconnect its Personal link", () =>
    Effect.gen(function* () {
      expect(yield* register(ALICE)).toEqual({ status: "recovery_required" });
    }).pipe(Effect.provide(recoveryLayer(linkedRecord({ ownerUserId: ALICE })))),
  );
});

describe("EnvironmentConnector Shared mint proof", () => {
  const decodeMintRequestBody = Schema.decodeUnknownSync(
    Schema.fromJsonString(RelayCloudMintCredentialRequest),
  );

  const connectWith = (input: {
    readonly link: EnvironmentLinks.RelayLinkedEnvironmentRecord;
    readonly userId: string;
    readonly callerUserId?: string;
  }) => {
    const proofs: Array<RelayCloudMintCredentialProofPayload> = [];
    const execute = (request: HttpClientRequest.HttpClientRequest) =>
      Effect.sync(() => {
        const body =
          request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "{}";
        const mintRequest = decodeMintRequestBody(body);
        const requestProof = decodeJwtPayload<RelayCloudMintCredentialProofPayload>(
          mintRequest.proof,
        );
        proofs.push(requestProof);
        const payload = {
          iss: `t3-env:${requestProof.environmentId}`,
          aud: "https://relay.example.test",
          sub: requestProof.environmentId,
          jti: "mint-response-jti",
          iat: requestProof.iat,
          exp: requestProof.exp,
          environmentId: requestProof.environmentId,
          clientProofKeyThumbprint: requestProof.clientProofKeyThumbprint,
          requestNonce: requestProof.nonce,
          credential: "pairing_credential",
        } satisfies RelayEnvironmentMintResponseProofPayload;
        return HttpClientResponse.fromWeb(
          request,
          Response.json({
            credential: payload.credential,
            expiresAt: DateTime.formatIso(DateTime.makeUnsafe(payload.exp * 1_000)),
            proof: signTestJwt(payload, RELAY_MINT_RESPONSE_TYP, environmentKeyPair.privateKey),
          }),
        );
      });
    const layer = EnvironmentConnector.layer.pipe(
      Layer.provide(CloudMintSigner.layer),
      Layer.provide(EffectNodeCrypto.layer),
      Layer.provide(
        Layer.succeed(EnvironmentLinks.EnvironmentLinks, {
          ...unusedLinks,
          getForUser: () => Effect.succeed(input.link),
        }),
      ),
      Layer.provide(
        Layer.succeed(ManagedEndpointAllocations.ManagedEndpointAllocations, {
          getByTunnelName: () => Effect.die("unused"),
          get: () =>
            Effect.succeed({
              userId: input.userId,
              environmentId: ENVIRONMENT_ID,
              hostname: "env.example.test",
              tunnelId: "tunnel-id",
              tunnelName: "tunnel-name",
              dnsRecordId: "dns-record-id",
              readyAt: "2026-12-01T00:00:00.000Z",
              origin: { localHttpHost: "127.0.0.1", localHttpPort: 3773 },
              updatedAt: "2026-12-01T00:00:00.000Z",
              generation: 1,
              tunnelReleasedAt: null,
            }),
          reserve: () => Effect.die("unused"),
          recordTunnel: () => Effect.die("unused"),
          recordDns: () => Effect.die("unused"),
          markReady: () => Effect.die("unused"),
          enableRecovery: () => Effect.die("unused"),
          listByTunnelNames: () => Effect.die("unused"),
          claimRelease: () => Effect.die("unused"),
          withClaimedTunnel: () => Effect.die("unused"),
          claimDeprovision: () => Effect.die("unused"),
          removeClaimed: () => Effect.die("unused"),
        }),
      ),
      Layer.provide(RelayConfiguration.layer(config)),
      Layer.provide(Layer.succeed(HttpClient.HttpClient, HttpClient.make(execute))),
    );
    return Effect.gen(function* () {
      const connector = yield* EnvironmentConnector.EnvironmentConnector;
      const result = yield* Effect.result(
        connector.connect({
          userId: input.userId,
          environmentId: ENVIRONMENT_ID,
          clientProofKeyThumbprint: "client-proof-key-thumbprint",
          ...(input.callerUserId ? { callerUserId: input.callerUserId } : {}),
        }),
      );
      return { result, proofs };
    }).pipe(Effect.provide(layer));
  };

  it.effect("refuses Shared links stored without a fide server", () =>
    Effect.gen(function* () {
      const { result, proofs } = yield* connectWith({
        link: linkedRecord({ ownerUserId: ALICE }),
        userId: WORKSPACE,
        callerUserId: BOB,
      });
      expect(Result.isFailure(result) && result.failure).toMatchObject({
        _tag: "EnvironmentConnectNotAuthorized",
        reason: "fide_server_required",
      });
      expect(proofs).toEqual([]);
    }),
  );

  it.effect("signs the owner and caller into a Shared mint proof", () =>
    Effect.gen(function* () {
      const { result, proofs } = yield* connectWith({
        link: linkedRecord({ ownerUserId: ALICE, fideServer: true }),
        userId: WORKSPACE,
        callerUserId: BOB,
      });
      expect(Result.isSuccess(result)).toBe(true);
      expect(proofs[0]).toMatchObject({ sub: WORKSPACE, ownerUserId: ALICE, callerUserId: BOB });
    }),
  );

  it.effect("signs a null owner for a team-owned sandbox", () =>
    Effect.gen(function* () {
      const { proofs } = yield* connectWith({
        link: linkedRecord({ ownerUserId: null, fideServer: true }),
        userId: WORKSPACE,
        callerUserId: BOB,
      });
      expect(proofs[0]?.ownerUserId).toBeNull();
      expect(proofs[0]?.callerUserId).toBe(BOB);
    }),
  );

  it.effect("adds no ownership claims to a Personal mint proof", () =>
    Effect.gen(function* () {
      const { result, proofs } = yield* connectWith({
        link: linkedRecord({ ownerUserId: ALICE }),
        userId: ALICE,
        callerUserId: ALICE,
      });
      expect(Result.isSuccess(result)).toBe(true);
      expect(proofs[0]).not.toHaveProperty("ownerUserId");
      expect(proofs[0]).not.toHaveProperty("callerUserId");
    }),
  );
});
