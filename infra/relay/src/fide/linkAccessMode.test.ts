import { RelayApi, RelayClientAuth, RelayClientPrincipal } from "@t3tools/contracts/relay";
import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import { and, eq, isNull } from "drizzle-orm";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import * as RelayDb from "../db.ts";
import * as EnvironmentLinks from "../environments/EnvironmentLinks.ts";
import { makePgliteRelayDb } from "../persistence/pgliteTestDb.ts";
import { relayEnvironmentLinks, relayManagedEndpointAllocations } from "../persistence/schema.ts";
import * as FideAccess from "./fideAccess.ts";
import * as LinkAccessMode from "./linkAccessMode.ts";

const WORKSPACE = "workspace_acme";
const ALICE = "workspace_acme:user_alice";
const BOB = "workspace_acme:user_bob";
const ENV = "env-alice";
const HOSTNAME = "alice-tunnel.example.test";

type Principal = Pick<RelayClientPrincipal["Service"], "userId" | "scope" | "personalUserId">;
const member = (personalUserId: string, scope?: "connect" | "manage"): Principal => ({
  userId: WORKSPACE,
  personalUserId,
  ...(scope ? { scope } : {}),
});

const linkRow = (input: { userId: string; ownerUserId: string | null; fideServer: boolean }) => ({
  ...input,
  environmentId: ENV,
  environmentPublicKey: "key-alice",
  endpointHttpBaseUrl: `https://${HOSTNAME}/`,
  endpointWsBaseUrl: `wss://${HOSTNAME}/`,
  endpointProviderKind: "cloudflare_tunnel",
  managedTunnelsEnabled: true,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
});

// A real migrated database behind the real link store, with one link and its tunnel allocation.
const seeded = (link: Parameters<typeof linkRow>[0]) =>
  Effect.gen(function* () {
    const { db, layer } = yield* makePgliteRelayDb;
    yield* Effect.promise(() => db.insert(relayEnvironmentLinks).values(linkRow(link)));
    yield* Effect.promise(() =>
      db.insert(relayManagedEndpointAllocations).values({
        userId: link.userId,
        environmentId: ENV,
        hostname: HOSTNAME,
        tunnelName: "alice-tunnel",
        tunnelId: "tunnel-1",
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      }),
    );
    // PGlite builders cannot `.pipe`, so the store's reads are replayed over the same rows.
    const activeLinks = (userId: string) =>
      db
        .select()
        .from(relayEnvironmentLinks)
        .where(
          and(eq(relayEnvironmentLinks.userId, userId), isNull(relayEnvironmentLinks.revokedAt)),
        );
    const record = (row: typeof relayEnvironmentLinks.$inferSelect) => ({
      environmentId: EnvironmentId.make(row.environmentId),
      label: row.environmentLabel,
      endpoint: {
        httpBaseUrl: row.endpointHttpBaseUrl,
        wsBaseUrl: row.endpointWsBaseUrl,
        providerKind: "cloudflare_tunnel" as const,
      },
      environmentPublicKey: row.environmentPublicKey,
      linkedAt: row.createdAt,
      ownerUserId: row.ownerUserId,
      fideServer: row.fideServer,
    });
    const services = Layer.mergeAll(
      Layer.mock(EnvironmentLinks.EnvironmentLinks, {
        listForUser: ({ userId }) =>
          Effect.promise(() => activeLinks(userId)).pipe(Effect.map((rows) => rows.map(record))),
        getForUser: ({ userId, environmentId }) =>
          Effect.promise(() => activeLinks(userId)).pipe(
            Effect.map((rows) => {
              const row = rows.find((candidate) => candidate.environmentId === environmentId);
              return row ? record(row) : null;
            }),
          ),
      }),
      layer,
      Layer.succeed(RelayDb.RelayTransactions, { withTransaction: (effect) => effect }),
    );
    const links = yield* Effect.service(EnvironmentLinks.EnvironmentLinks).pipe(
      Effect.provide(services),
    );
    const rows = Effect.promise(async () => ({
      links: await db.select().from(relayEnvironmentLinks),
      allocations: await db.select().from(relayManagedEndpointAllocations),
    }));
    const setMode = (principal: Principal, accessMode: "personal" | "shared") =>
      LinkAccessMode.setLinkAccessMode(links, principal, { environmentId: ENV, accessMode }).pipe(
        Effect.provide(services),
      );
    const visibleTo = (principal: Principal) =>
      FideAccess.listAccessibleEnvironments(links, principal).pipe(
        Effect.map((environments) => environments.map((environment) => environment.accessMode)),
      );
    return { rows, setMode, visibleTo, services };
  });

describe("Fide relay in-place Personal ↔ Shared switch", () => {
  it.effect("shares a `Personal` link in place, keeping its id, owner and tunnel", () =>
    Effect.gen(function* () {
      const env = yield* seeded({ userId: ALICE, ownerUserId: ALICE, fideServer: true });
      expect(yield* env.visibleTo(member(BOB))).toEqual([]);

      expect(yield* env.setMode(member(ALICE, "connect"), "shared")).toEqual({
        accessMode: "shared",
        userId: WORKSPACE,
      });
      const { links, allocations } = yield* env.rows;
      expect(links).toHaveLength(1);
      expect(links[0]).toMatchObject({
        userId: WORKSPACE,
        environmentId: ENV,
        ownerUserId: ALICE,
        revokedAt: null,
      });
      expect(allocations).toEqual([
        expect.objectContaining({ userId: WORKSPACE, hostname: HOSTNAME, tunnelId: "tunnel-1" }),
      ]);
      expect(yield* env.visibleTo(member(BOB))).toEqual(["shared"]);

      // Already Shared: succeeds without a second move.
      expect(yield* env.setMode(member(ALICE, "connect"), "shared")).toEqual({
        accessMode: "shared",
        userId: WORKSPACE,
      });
    }),
  );

  it.effect("unshares to the recorded owner and hides it from teammates", () =>
    Effect.gen(function* () {
      const env = yield* seeded({ userId: WORKSPACE, ownerUserId: ALICE, fideServer: true });
      expect(yield* env.visibleTo(member(BOB))).toEqual(["shared"]);

      expect(yield* env.setMode(member(ALICE), "personal")).toEqual({
        accessMode: "personal",
        userId: ALICE,
      });
      const { links, allocations } = yield* env.rows;
      expect(links).toEqual([
        expect.objectContaining({ userId: ALICE, environmentId: ENV, ownerUserId: ALICE }),
      ]);
      expect(allocations).toEqual([expect.objectContaining({ userId: ALICE, hostname: HOSTNAME })]);
      expect(yield* env.visibleTo(member(BOB))).toEqual([]);
      expect(yield* env.visibleTo(member(ALICE))).toEqual(["personal"]);
    }),
  );

  it.effect("refuses to share a stock `t3` server's link", () =>
    Effect.gen(function* () {
      const env = yield* seeded({ userId: ALICE, ownerUserId: ALICE, fideServer: false });
      const error = yield* env.setMode(member(ALICE), "shared").pipe(Effect.flip);
      expect(error).toMatchObject({
        _tag: "FideAccessModeRejected",
        reason: "fide_server_required",
      });
      expect((yield* env.rows).links[0]?.userId).toBe(ALICE);
    }),
  );

  it.effect("rejects a teammate, but lets a manage token unshare to the owner", () =>
    Effect.gen(function* () {
      const env = yield* seeded({ userId: WORKSPACE, ownerUserId: ALICE, fideServer: true });
      const error = yield* env.setMode(member(BOB, "connect"), "personal").pipe(Effect.flip);
      expect(error._tag).toBe("FideAccessForbidden");
      expect((yield* env.rows).links[0]?.userId).toBe(WORKSPACE);

      expect(yield* env.setMode(member(BOB, "manage"), "personal")).toEqual({
        accessMode: "personal",
        userId: ALICE,
      });
    }),
  );

  it.effect("does not let a teammate see or switch another member's `Personal` link", () =>
    Effect.gen(function* () {
      const env = yield* seeded({ userId: ALICE, ownerUserId: ALICE, fideServer: true });
      const error = yield* env.setMode(member(BOB, "manage"), "shared").pipe(Effect.flip);
      expect(error).toMatchObject({ reason: "environment_link_not_found" });
      expect((yield* env.rows).links[0]?.userId).toBe(ALICE);
    }),
  );

  it.effect("serves the switch over HTTP with typed refusals", () =>
    Effect.gen(function* () {
      const env = yield* seeded({ userId: ALICE, ownerUserId: ALICE, fideServer: false });
      const request = (caller: Principal, accessMode: string) =>
        Effect.gen(function* () {
          const app = yield* Effect.acquireRelease(
            Effect.sync(() =>
              HttpRouter.toWebHandler(
                HttpApiBuilder.layer(HttpApi.make("RelayApi").add(RelayApi.groups.fideClient)).pipe(
                  Layer.provide(
                    LinkAccessMode.layerFideClientApi.pipe(
                      HttpRouter.provideRequest(env.services),
                      Layer.provide(env.services),
                      Layer.provideMerge(
                        Layer.succeed(RelayClientAuth, {
                          clientBearer: (effect) =>
                            Effect.provideService(effect, RelayClientPrincipal, {
                              ...caller,
                              token: "test-token",
                            }),
                        }),
                      ),
                    ),
                  ),
                  Layer.provide(HttpServer.layerServices),
                ),
                { disableLogger: true },
              ),
            ),
            (app) => Effect.promise(() => app.dispose()),
          );
          const response = yield* Effect.promise(() =>
            app.handler(
              new Request(
                `https://relay.example.test/v1/client/environment-links/${ENV}/access-mode`,
                {
                  method: "PATCH",
                  headers: {
                    authorization: "Bearer test-token",
                    "content-type": "application/json",
                  },
                  body: JSON.stringify({ accessMode }),
                },
              ),
            ),
          );
          return { status: response.status, body: yield* Effect.promise(() => response.json()) };
        }).pipe(Effect.scoped);

      expect(yield* request(member(ALICE), "shared")).toEqual({
        status: 409,
        body: expect.objectContaining({
          _tag: "RelayEnvironmentAccessModeRejectedError",
          reason: "fide_server_required",
        }),
      });
      expect(yield* request(member(ALICE), "personal")).toEqual({
        status: 200,
        body: { environmentId: ENV, accessMode: "personal", userId: ALICE },
      });
    }),
  );
});
