import {
  RelayApi,
  RelayClientAuth,
  RelayClientPrincipal,
  RelayDpopClientAuth,
  type RelayClientEnvironmentRecord,
} from "@t3tools/contracts/relay";
import { EnvironmentId } from "@t3tools/contracts";
import * as NodeCryptoLayer from "@effect/platform-node/NodeCrypto";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import * as RelayTokens from "../auth/RelayTokens.ts";
import * as RelayConfiguration from "../Config.ts";
import * as RelayDb from "../db.ts";
import * as Devices from "../agentActivity/Devices.ts";
import * as EnvironmentCredentials from "../environments/EnvironmentCredentials.ts";
import * as EnvironmentLinker from "../environments/EnvironmentLinker.ts";
import * as EnvironmentLinks from "../environments/EnvironmentLinks.ts";
import * as HostRequests from "../environments/HostRequests.ts";
import * as ManagedEndpointProvider from "../environments/ManagedEndpointProvider.ts";
import * as ManagedTunnelLimits from "../environments/ManagedTunnelLimits.ts";
import * as HookInbox from "../hooks/HookInbox.ts";
import * as T3ChatAccounts from "../t3chat/T3ChatAccounts.ts";
import * as RelayHttpApi from "../http/Api.ts";
import * as FideAccess from "./fideAccess.ts";

const WORKSPACE = "workspace_acme";
const ALICE = "workspace_acme:user_alice";
const BOB = "workspace_acme:user_bob";

describe("Fide relay access rules", () => {
  it("lists the workspace subject and the caller's own `Personal` subject once", () => {
    expect(FideAccess.accessibleUserIds({ userId: WORKSPACE })).toEqual([WORKSPACE]);
    expect(FideAccess.accessibleUserIds({ userId: WORKSPACE, personalUserId: ALICE })).toEqual([
      WORKSPACE,
      ALICE,
    ]);
    expect(FideAccess.accessibleUserIds({ userId: ALICE, personalUserId: ALICE })).toEqual([ALICE]);
  });

  it.each([
    { scope: "connect", owner: WORKSPACE, allowed: false },
    { scope: "manage", owner: WORKSPACE, allowed: true },
    { scope: "connect", owner: ALICE, allowed: true },
    { scope: "manage", owner: ALICE, allowed: true },
    { scope: "manage", owner: BOB, allowed: false },
    { scope: "connect", owner: BOB, allowed: false },
    { scope: undefined, owner: WORKSPACE, allowed: false },
  ] as const)("scope $scope on $owner: allowed $allowed", ({ scope, owner, allowed }) => {
    expect(
      FideAccess.canManageOwner(
        { userId: WORKSPACE, personalUserId: ALICE, ...(scope ? { scope } : {}) },
        owner,
      ),
    ).toBe(allowed);
  });

  it("records linkOwnerUserId without granting personal machine access", () => {
    const seedPrincipal = {
      userId: WORKSPACE,
      scope: "manage" as const,
      linkOwnerUserId: ALICE,
    };
    expect(FideAccess.linkOwnerUserId(seedPrincipal)).toBe(ALICE);
    expect(FideAccess.accessibleUserIds(seedPrincipal)).toEqual([WORKSPACE]);
    expect(FideAccess.canManageOwner(seedPrincipal, ALICE)).toBe(false);
    expect(FideAccess.canManageOwner(seedPrincipal, WORKSPACE)).toBe(true);
  });

  it("raises the managed tunnel cap for shared workspace subjects only", () => {
    expect(FideAccess.defaultManagedTunnelLimit(WORKSPACE)).toBe(
      FideAccess.WORKSPACE_MANAGED_TUNNEL_LIMIT,
    );
    expect(FideAccess.defaultManagedTunnelLimit(ALICE)).toBe(3);
    expect(FideAccess.defaultManagedTunnelLimit("user_0123456789abcdef")).toBe(3);
  });

  it.effect("omits Fide access metadata for non-workspace subjects", () =>
    Effect.gen(function* () {
      const legacyUser = "user_0123456789abcdef";
      const links = makeFakeLinks([{ ownerUserId: legacyUser, environmentId: "env-legacy" }]);
      const listed = yield* FideAccess.listAccessibleEnvironments(links.service, {
        userId: legacyUser,
      });
      expect(listed).toHaveLength(1);
      expect(listed[0]?.accessMode).toBeUndefined();
      expect(listed[0]?.canManage).toBeUndefined();
    }),
  );
});

type FakeLink = { readonly ownerUserId: string; readonly environmentId: string };

const environmentRecord = (environmentId: string): RelayClientEnvironmentRecord => ({
  environmentId: EnvironmentId.make(environmentId),
  label: environmentId,
  endpoint: {
    httpBaseUrl: `https://${environmentId}.example.test/`,
    wsBaseUrl: `wss://${environmentId}.example.test/ws`,
    providerKind: "cloudflare_tunnel",
  },
  linkedAt: "2026-07-28T00:00:00.000Z",
});

const makeFakeLinks = (initial: ReadonlyArray<FakeLink>) => {
  const active = new Map(
    initial.map((link) => [`${link.ownerUserId}|${link.environmentId}`, link]),
  );
  const revoked: Array<string> = [];
  const service = EnvironmentLinks.EnvironmentLinks.of({
    upsert: () => Effect.die("unused upsert"),
    listDeliveryUsersForEnvironment: () => Effect.die("unused"),
    listForUser: ({ userId }) =>
      Effect.succeed(
        [...active.values()]
          .filter((link) => link.ownerUserId === userId)
          .map((link) => environmentRecord(link.environmentId)),
      ),
    getForUser: ({ userId, environmentId }) =>
      Effect.succeed(
        active.has(`${userId}|${environmentId}`)
          ? { ...environmentRecord(environmentId), environmentPublicKey: "public-key" }
          : null,
      ),
    findActiveManagedForEnvironment: () => Effect.die("unused"),
    updateLiveActivityPreference: () => Effect.die("unused"),
    setHoldWebhooksWhileOffline: () => Effect.die("unused"),
    revokeForUser: ({ userId, environmentId }) =>
      Effect.sync(() => {
        revoked.push(`${userId}|${environmentId}`);
        return active.delete(`${userId}|${environmentId}`);
      }),
  });
  return {
    service,
    revoked,
    has: (userId: string, environmentId: string) => active.has(`${userId}|${environmentId}`),
  };
};

const WORKSPACE_ENV = "env-workspace";
const ALICE_ENV = "env-alice";
const BOB_ENV = "env-bob";
const links = () => [
  { ownerUserId: WORKSPACE, environmentId: WORKSPACE_ENV },
  { ownerUserId: ALICE, environmentId: ALICE_ENV },
  { ownerUserId: BOB, environmentId: BOB_ENV },
];

const relaySettings: RelayConfiguration.RelayConfiguration["Service"] = {
  relayIssuer: "https://relay.example.test",
  apns: {
    teamId: "apns-team",
    keyId: "apns-key",
    privateKey: Redacted.make("apns-private-key"),
    bundleId: "com.example.t3",
    environment: "sandbox",
  },
  clerkSecretKey: Redacted.make("clerk-secret-key"),
  clerkPublishableKey: "pk_test_test",
  clerkJwtAudience: "t3-code-relay",
  apnsDeliveryJobSigningSecret: Redacted.make("apns-delivery-secret"),
  cloudMintPrivateKey: Redacted.make("cloud-mint-private-key"),
  cloudMintPublicKey: "cloud-mint-public-key",
  managedEndpointBaseDomain: undefined,
  managedEndpointNamespace: undefined,
};

const principal = (
  scope: "connect" | "manage",
  personalUserId: string = ALICE,
): RelayClientPrincipal["Service"] => ({
  userId: WORKSPACE,
  token: "test-token",
  scope,
  personalUserId,
});

// Serves the client API for one principal over fake links; `released` records the owner of each tunnel release.
const withClientApi = <A, E, R>(
  caller: RelayClientPrincipal["Service"],
  use: (input: {
    readonly request: (method: string, path: string) => Promise<Response>;
    readonly revoked: ReadonlyArray<string>;
    readonly released: ReadonlyArray<string>;
  }) => Effect.Effect<A, E, R>,
) => {
  const fake = makeFakeLinks(links());
  const released: Array<string> = [];
  const provider = Layer.mock(ManagedEndpointProvider.ManagedEndpointProvider, {
    prepareDeprovision: () => Effect.succeed(null),
    deprovision: () => Effect.succeed(true),
    release: ({ userId, environmentId }) =>
      Effect.sync(() => {
        released.push(userId);
        return fake.has(userId, environmentId);
      }),
  });
  const linkServices = Layer.mergeAll(
    Layer.mock(EnvironmentCredentials.EnvironmentCredentials, {
      revokeForEnvironmentPublicKey: () => Effect.succeed(true),
    }),
    Layer.succeed(EnvironmentLinks.EnvironmentLinks, fake.service),
    provider,
    Layer.succeed(
      RelayDb.RelayTransactions,
      RelayDb.RelayTransactions.of({ withTransaction: (effect) => effect }),
    ),
    Layer.mock(HookInbox.HookInbox, {}),
  );
  const layerHandlers = RelayHttpApi.layerClientApi.pipe(
    HttpRouter.provideRequest(linkServices),
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(RelayConfiguration.RelayConfiguration, relaySettings),
        NodeCryptoLayer.layer,
        Layer.mock(RelayTokens.RelayTokens, { resolveDpopAccessTokenScopes: () => null }),
        Layer.mock(EnvironmentLinker.EnvironmentLinker, {}),
        Layer.mock(HostRequests.HostRequests, {}),
        linkServices,
        Layer.mock(Devices.Devices, {}),
        Layer.mock(T3ChatAccounts.T3ChatAccounts, { available: false }),
        Layer.mock(ManagedTunnelLimits.ManagedTunnelLimits, {}),
      ),
    ),
    Layer.provideMerge(
      Layer.succeed(RelayClientAuth, {
        clientBearer: (effect) => Effect.provideService(effect, RelayClientPrincipal, caller),
      }),
    ),
  );
  return Effect.gen(function* () {
    const app = yield* Effect.acquireRelease(
      Effect.sync(() =>
        HttpRouter.toWebHandler(
          HttpApiBuilder.layer(HttpApi.make("RelayApi").add(RelayApi.groups.client)).pipe(
            Layer.provide(layerHandlers),
            Layer.provide(HttpServer.layerServices),
          ),
          { disableLogger: true },
        ),
      ),
      (app) => Effect.promise(() => app.dispose()),
    );
    return yield* use({
      request: (method, path) =>
        app.handler(
          new Request(`https://relay.example.test${path}`, {
            method,
            headers: { authorization: "Bearer test-token" },
          }),
        ),
      revoked: fake.revoked,
      released,
    });
  }).pipe(Effect.scoped);
};

const environmentsPath = "/v1/environments";
const unlinkPath = (environmentId: string) => `/v1/client/environment-links/${environmentId}`;
const releasePath = (environmentId: string) => `${unlinkPath(environmentId)}/tunnel`;

describe("Fide relay client routes", () => {
  it.effect("lists workspace and own `Personal` environments, never another member's", () =>
    withClientApi(principal("connect"), ({ request }) =>
      Effect.gen(function* () {
        const response = yield* Effect.promise(() => request("GET", environmentsPath));
        expect(response.status).toBe(200);
        const body = (yield* Effect.promise(() => response.json())) as {
          environments: ReadonlyArray<{
            environmentId: string;
            accessMode?: string;
            canManage?: boolean;
          }>;
        };
        const byId = new Map(
          body.environments.map((environment) => [environment.environmentId, environment]),
        );
        expect([...byId.keys()].sort()).toEqual([ALICE_ENV, WORKSPACE_ENV]);
        expect(byId.get(WORKSPACE_ENV)).toMatchObject({
          accessMode: "shared",
          canManage: false,
        });
        expect(byId.get(ALICE_ENV)).toMatchObject({
          accessMode: "personal",
          canManage: true,
        });
      }),
    ),
  );

  it.effect("marks shared workspace environments manageable for owners", () =>
    withClientApi(principal("manage"), ({ request }) =>
      Effect.gen(function* () {
        const response = yield* Effect.promise(() => request("GET", environmentsPath));
        expect(response.status).toBe(200);
        const body = (yield* Effect.promise(() => response.json())) as {
          environments: ReadonlyArray<{
            environmentId: string;
            accessMode?: string;
            canManage?: boolean;
          }>;
        };
        const byId = new Map(
          body.environments.map((environment) => [environment.environmentId, environment]),
        );
        expect(byId.get(WORKSPACE_ENV)).toMatchObject({
          accessMode: "shared",
          canManage: true,
        });
        expect(byId.get(ALICE_ENV)).toMatchObject({
          accessMode: "personal",
          canManage: true,
        });
      }),
    ),
  );

  it.effect("lets a connect token unlink and release its own `Personal` environment", () =>
    withClientApi(principal("connect"), ({ request, revoked, released }) =>
      Effect.gen(function* () {
        const released$ = yield* Effect.promise(() => request("DELETE", releasePath(ALICE_ENV)));
        expect(released$.status).toBe(200);
        expect(released).toEqual([ALICE]);
        const unlinked = yield* Effect.promise(() => request("DELETE", unlinkPath(ALICE_ENV)));
        expect(unlinked.status).toBe(200);
        expect(yield* Effect.promise(() => unlinked.json())).toEqual({ ok: true });
        expect(revoked).toEqual([`${ALICE}|${ALICE_ENV}`]);
      }),
    ),
  );

  it.effect("refuses a connect token unlinking or releasing a workspace environment", () =>
    withClientApi(principal("connect"), ({ request, revoked, released }) =>
      Effect.gen(function* () {
        for (const path of [unlinkPath(WORKSPACE_ENV), releasePath(WORKSPACE_ENV)]) {
          const response = yield* Effect.promise(() => request("DELETE", path));
          expect(response.status).toBe(401);
          expect(yield* Effect.promise(() => response.json())).toMatchObject({
            _tag: "RelayAuthInvalidError",
            reason: "not_authorized",
          });
        }
        expect(revoked).toEqual([]);
        expect(released).toEqual([]);
      }),
    ),
  );

  it.effect("does not let any token touch another member's `Personal` environment", () =>
    withClientApi(principal("manage"), ({ request, revoked, released }) =>
      Effect.gen(function* () {
        for (const path of [unlinkPath(BOB_ENV), releasePath(BOB_ENV)]) {
          const response = yield* Effect.promise(() => request("DELETE", path));
          expect(yield* Effect.promise(() => response.json())).toEqual({ ok: false });
        }
        expect(revoked).toEqual([]);
        expect(released).not.toContain(BOB);
      }),
    ),
  );

  it.effect("lets a manage token unlink and release a workspace environment", () =>
    withClientApi(principal("manage"), ({ request, revoked, released }) =>
      Effect.gen(function* () {
        const releasedResponse = yield* Effect.promise(() =>
          request("DELETE", releasePath(WORKSPACE_ENV)),
        );
        expect(releasedResponse.status).toBe(200);
        expect(released).toEqual([WORKSPACE]);
        const unlinked = yield* Effect.promise(() => request("DELETE", unlinkPath(WORKSPACE_ENV)));
        expect(unlinked.status).toBe(200);
        expect(revoked).toEqual([`${WORKSPACE}|${WORKSPACE_ENV}`]);
      }),
    ),
  );
});

describe("Fide relay session ownership", () => {
  const fake = makeFakeLinks(links());
  const resolve = (
    caller: Parameters<typeof FideAccess.resolveLinkOwner>[1],
    environmentId: string,
  ) => FideAccess.resolveLinkOwner(fake.service, caller, environmentId);
  const connectCaller = { userId: WORKSPACE, personalUserId: ALICE } as const;

  it.effect("opens a session under the link's owner so the environment's cloud user matches", () =>
    Effect.gen(function* () {
      expect(yield* resolve(connectCaller, WORKSPACE_ENV)).toBe(WORKSPACE);
      expect(yield* resolve(connectCaller, ALICE_ENV)).toBe(ALICE);
    }),
  );

  it.effect("reports another member's `Personal` environment as not linked", () =>
    Effect.gen(function* () {
      // The connector looks the link up under the token's own subject and finds none.
      expect(yield* resolve(connectCaller, BOB_ENV)).toBe(WORKSPACE);
      expect(
        yield* fake.service.getForUser({ userId: WORKSPACE, environmentId: BOB_ENV }),
      ).toBeNull();
    }),
  );
});

describe("Fide DPoP client authentication", () => {
  const authenticate = (claims: { readonly fide_personal_sub?: string }) =>
    Effect.gen(function* () {
      const auth = yield* RelayDpopClientAuth;
      let seen: RelayClientPrincipal["Service"] | undefined;
      yield* auth.relayDpop(
        Effect.gen(function* () {
          seen = yield* RelayClientPrincipal;
          return HttpServerResponse.empty();
        }),
        { credential: Redacted.make("token"), endpoint: {} as never, group: {} as never },
      );
      return seen;
    }).pipe(
      Effect.provideService(
        HttpServerRequest.HttpServerRequest,
        HttpServerRequest.fromWeb(
          new Request("https://relay.test/v1/dpop-client/environments/e/connect", {
            headers: { authorization: "DPoP token" },
          }),
        ),
      ),
      Effect.provideService(HttpServerRequest.ParsedSearchParams, {}),
      Effect.provideService(HttpRouter.RouteContext, { params: {}, route: {} as never }),
      Effect.provide(
        RelayHttpApi.layerDpopClientAuth.pipe(
          Layer.provide(
            Layer.mock(RelayTokens.RelayTokens, {
              resolveDpopAccessTokenScopes: () => null,
              verifyDpopAccessToken: () =>
                Effect.succeed({
                  iss: "relay",
                  aud: "relay",
                  sub: WORKSPACE,
                  jti: "jti",
                  iat: 1,
                  exp: 2,
                  client_id: "t3-web" as const,
                  scope: ["environment:connect" as const],
                  cnf: { jkt: "thumbprint" },
                  ...claims,
                }),
            }),
          ),
        ),
      ),
      Effect.scoped,
    );

  it.effect("carries the personal subject without granting manage scope", () =>
    Effect.gen(function* () {
      const seen = yield* authenticate({ fide_personal_sub: ALICE });
      expect(seen).toMatchObject({ userId: WORKSPACE, personalUserId: ALICE });
      expect(seen?.scope).toBeUndefined();
      expect(FideAccess.canManageOwner(seen!, WORKSPACE)).toBe(false);
      expect(FideAccess.canManageOwner(seen!, ALICE)).toBe(true);
    }),
  );
});
