import type { PgClient } from "@effect/sql-pg/PgClient";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Drizzle from "@alchemy.run/drizzle";
import * as Neon from "@alchemy.run/neon";
import * as Alchemy from "alchemy";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import type { EffectPgDatabase } from "drizzle-orm/effect-postgres";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { relayDatabaseMode } from "./dbConfig.ts";

export class RelayDb extends Context.Service<
  RelayDb,
  EffectPgDatabase & {
    readonly $client: PgClient;
  }
>()("t3code-relay/db/RelayDb") {}

export class RelayTransactions extends Context.Service<
  RelayTransactions,
  {
    readonly withTransaction: RelayDb["Service"]["$client"]["withTransaction"];
  }
>()("t3code-relay/db/RelayTransactions") {
  static readonly layer = Layer.effect(
    RelayTransactions,
    Effect.gen(function* () {
      const db = yield* RelayDb;
      return RelayTransactions.of({
        withTransaction: db.$client.withTransaction,
      });
    }),
  );
}

export const RelayDatabase = Effect.gen(function* () {
  const { stage } = yield* Alchemy.Stack;
  const schema = yield* Drizzle.Schema("RelaySchema", {
    schema: "./src/persistence/schema.ts",
    out: "./migrations/postgres",
    dialect: "postgres",
  });

  const migrations = { dir: schema.out, table: "relay_migrations" };
  const mode = relayDatabaseMode(stage);
  const neonOrgId = Option.getOrUndefined(
    Option.filter(
      yield* Config.option(Config.String("NEON_ORG_ID")),
      (value) => value.trim().length > 0,
    ),
  )?.trim();
  const project =
    mode === "shared-database"
      ? yield* Neon.Project("RelayProject", {
          name: "fide-relay",
          // Matches the Worker's placement region in worker.ts.
          region: "aws-us-west-2",
          // Neon's free plan allows at most 6 hours of point-in-time history.
          historyRetentionSeconds: 6 * 60 * 60,
          ...(neonOrgId ? { orgId: neonOrgId } : {}),
          migrations,
        }).pipe(RemovalPolicy.protect())
      : yield* Neon.Project.ref("RelayProject", { stage: "prod" });
  // Branches copy the prod data and its migration history, so only migrations
  // newer than prod's are applied.
  const branch =
    mode === "stage-branch"
      ? yield* Neon.Branch("RelayBranch", { project, migrations })
      : undefined;

  return { branch, project };
});

export const RelayHyperdrive = Effect.gen(function* () {
  const { stage } = yield* Alchemy.Stack;
  const { branch, project } = yield* RelayDatabase;
  return yield* Cloudflare.Hyperdrive.Connection("RelayHyperdrive", {
    // The direct origin: Hyperdrive pools, so Neon's pgbouncer would pool twice.
    origin: (branch ?? project).origin,
    caching: {
      disabled: true,
    },
    originConnectionLimit: relayDatabaseMode(stage) === "shared-database" ? 80 : 40,
  });
});
