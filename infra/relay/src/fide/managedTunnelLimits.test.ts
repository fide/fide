import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { PgDialect } from "drizzle-orm/pg-core";
import { relayManagedEndpointAllocations } from "../persistence/schema.ts";

import * as RelayDb from "../db.ts";
import * as ManagedTunnelLimits from "../environments/ManagedTunnelLimits.ts";
import * as T3ChatAccounts from "../t3chat/T3ChatAccounts.ts";

// Reports `activeTunnels` slots held by other environments, none by the reserving one, and no override.
function makeFakeDb(activeTunnels: number) {
  const dialect = new PgDialect();
  return {
    $client: { withTransaction: <A, E, R>(effect: Effect.Effect<A, E, R>) => effect },
    execute: () => Effect.succeed([]),
    select: () => ({
      from: (table: unknown) => ({
        where: (condition: unknown) =>
          table === relayManagedEndpointAllocations
            ? Effect.succeed([
                {
                  slots: dialect
                    .sqlToQuery(condition as never)
                    .sql.includes('"relay_managed_endpoint_allocations"."environment_id" <>')
                    ? activeTunnels
                    : 0,
                },
              ])
            : { limit: () => Effect.succeed([]) },
      }),
    }),
  } as unknown as RelayDb.RelayDb["Service"];
}

const reserve = (input: { readonly userId: string; readonly activeTunnels: number }) =>
  Effect.gen(function* () {
    const limits = yield* ManagedTunnelLimits.ManagedTunnelLimits;
    return yield* limits.withCapacity(
      { userId: input.userId, environmentId: "env-new" },
      Effect.void,
    );
  }).pipe(
    Effect.provide(
      ManagedTunnelLimits.layer.pipe(
        Layer.provide(Layer.succeed(RelayDb.RelayDb, makeFakeDb(input.activeTunnels))),
        Layer.provide(
          Layer.succeed(
            T3ChatAccounts.T3ChatAccounts,
            T3ChatAccounts.T3ChatAccounts.of({
              available: true,
              createLinkUrl: () => Effect.die("unused createLinkUrl"),
              getLink: () => Effect.succeed({ email: "theo@example.com", plan: "free" }),
              unlink: () => Effect.die("unused unlink"),
            }),
          ),
        ),
      ),
    ),
  );

describe("ManagedTunnelLimits workspace subjects", () => {
  it.effect("gives a shared workspace subject a higher default cap than a member's own", () =>
    Effect.gen(function* () {
      yield* reserve({ userId: "workspace_acme", activeTunnels: 24 });
      const workspaceError = yield* Effect.flip(
        reserve({ userId: "workspace_acme", activeTunnels: 25 }),
      );
      expect(workspaceError).toMatchObject({ maxTunnels: 25 });
      const memberError = yield* Effect.flip(
        reserve({ userId: "workspace_acme:user_alice", activeTunnels: 3 }),
      );
      expect(memberError).toMatchObject({ maxTunnels: 3 });
    }),
  );
});
