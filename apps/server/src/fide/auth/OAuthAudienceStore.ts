import { ProjectId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as SqlError from "effect/sql/SqlError";
import * as SqlSchema from "effect/sql/SqlSchema";
import * as Stream from "effect/Stream";

import { SessionStore } from "../../auth/SessionStore.ts";
import * as FideDatabase from "../persistence/FideDatabase.ts";

export class OAuthAudienceStoreError extends Schema.TaggedError<OAuthAudienceStoreError>()(
  "OAuthAudienceStoreError",
  {
    problem: Schema.String,
  },
) {
  override get message(): string {
    return this.problem;
  }
}

export const OAuthGrantAudience = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("mcp") }),
  Schema.Struct({ kind: Schema.Literal("a2a"), projectId: ProjectId }),
]);
export type OAuthGrantAudience = typeof OAuthGrantAudience.Type;

export const OAuthGrantRecord = Schema.Struct({
  sessionId: Schema.String,
  audience: OAuthGrantAudience,
  /** `null` = whole environment (`/mcp` all projects); array = allowed projects (empty fails closed). */
  projectIds: Schema.NullOr(Schema.Array(ProjectId)),
});
export type OAuthGrantRecord = typeof OAuthGrantRecord.Type;

const ProjectIdsJson = Schema.fromJsonString(Schema.Array(ProjectId));

const OAuthGrantRow = Schema.Struct({
  session_id: Schema.String,
  audience_json: Schema.fromJsonString(OAuthGrantAudience),
  project_ids_json: Schema.NullOr(ProjectIdsJson),
});

const fromRow = (row: typeof OAuthGrantRow.Type): OAuthGrantRecord => ({
  sessionId: row.session_id,
  audience: row.audience_json,
  projectIds: row.project_ids_json,
});

export interface ParsedOAuthResource {
  readonly audience: OAuthGrantAudience;
  readonly canonicalResource: string;
}

const stripTrailingSlash = (pathname: string) =>
  pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;

/**
 * Resolves an OAuth `resource` parameter to a canonical Fide audience (`/mcp` or `/a2a/<projectId>`).
 * Returns `undefined` when the resource does not match this environment's origin or a supported endpoint.
 */
export const parseOAuthResourceTarget = (input: {
  readonly issuer: string;
  readonly mcpResource: string;
  readonly requested: string | undefined;
}): ParsedOAuthResource | undefined => {
  if (input.requested === undefined) {
    return { audience: { kind: "mcp" }, canonicalResource: input.mcpResource };
  }
  if (input.requested.includes("#") || input.requested.includes("?")) {
    return undefined;
  }
  let parsed: URL;
  let issuerUrl: URL;
  let mcpUrl: URL;
  try {
    parsed = new URL(input.requested);
    issuerUrl = new URL(input.issuer);
    mcpUrl = new URL(input.mcpResource);
  } catch {
    return undefined;
  }
  if (
    parsed.origin !== issuerUrl.origin ||
    parsed.search !== "" ||
    parsed.hash !== "" ||
    parsed.username !== "" ||
    parsed.password !== ""
  ) {
    return undefined;
  }
  const pathname = stripTrailingSlash(parsed.pathname);
  if (pathname === stripTrailingSlash(mcpUrl.pathname)) {
    return { audience: { kind: "mcp" }, canonicalResource: input.mcpResource };
  }
  const segments = pathname.split("/").filter((segment) => segment.length > 0);
  if (segments.length === 2 && segments[0] === "a2a" && segments[1]) {
    try {
      const projectId = ProjectId.make(decodeURIComponent(segments[1]));
      return {
        audience: { kind: "a2a", projectId },
        canonicalResource: `${issuerUrl.origin}/a2a/${encodeURIComponent(projectId)}`,
      };
    } catch {
      return undefined;
    }
  }
  return undefined;
};

/**
 * Fide sidecar store in the `oauth_grants` table of the Fide database, keyed by upstream OAuth session ID.
 * Keeps audience and project-set bindings out of upstream `SessionStore.ts` and `SessionClaims`.
 */
export class OAuthAudienceStore extends Context.Service<
  OAuthAudienceStore,
  {
    readonly record: (entry: OAuthGrantRecord) => Effect.Effect<void, OAuthAudienceStoreError>;
    readonly get: (
      sessionId: string,
    ) => Effect.Effect<Option.Option<OAuthGrantRecord>, OAuthAudienceStoreError>;
    readonly list: () => Effect.Effect<ReadonlyArray<OAuthGrantRecord>, OAuthAudienceStoreError>;
    readonly remove: (sessionId: string) => Effect.Effect<void, OAuthAudienceStoreError>;
    readonly retainProjects: (
      projectIds: ReadonlyArray<ProjectId>,
    ) => Effect.Effect<void, OAuthAudienceStoreError>;
  }
>()("t3/fide/auth/OAuthAudienceStore") {
  static readonly layer = Layer.effect(
    OAuthAudienceStore,
    Effect.gen(function* () {
      const { sql } = yield* FideDatabase.FideDatabase;

      const db = <A, R>(
        effect: Effect.Effect<A, SqlError.SqlError | Schema.SchemaError, R>,
      ): Effect.Effect<A, OAuthAudienceStoreError, R> =>
        effect.pipe(
          Effect.mapError(
            (cause) =>
              new OAuthAudienceStoreError({
                problem: Schema.isSchemaError(cause)
                  ? `An OAuth grant in Fide's database (fide-state.sqlite) is malformed (${cause.message}). Fix or delete that oauth_grants row; deleting it signs that OAuth client out.`
                  : `Fide's database (fide-state.sqlite) could not be used for OAuth grants (${cause.message}).`,
              }),
          ),
        );

      const upsertGrant = SqlSchema.void({
        Request: OAuthGrantRow,
        execute: (row) => sql`
          INSERT INTO oauth_grants (session_id, audience_json, project_ids_json)
          VALUES (${row.session_id}, ${row.audience_json}, ${row.project_ids_json})
          ON CONFLICT(session_id) DO UPDATE SET
            audience_json = excluded.audience_json,
            project_ids_json = excluded.project_ids_json
        `,
      });
      const findGrant = SqlSchema.findOneOption({
        Request: Schema.Struct({ session_id: Schema.String }),
        Result: OAuthGrantRow,
        execute: ({ session_id }) =>
          sql`SELECT * FROM oauth_grants WHERE session_id = ${session_id}`,
      });
      const listGrants = SqlSchema.findAll({
        Request: Schema.Void,
        Result: OAuthGrantRow,
        execute: () => sql`SELECT * FROM oauth_grants ORDER BY rowid`,
      });
      const deleteGrant = SqlSchema.void({
        Request: Schema.Struct({ session_id: Schema.String }),
        execute: ({ session_id }) => sql`DELETE FROM oauth_grants WHERE session_id = ${session_id}`,
      });
      const updateProjectIds = SqlSchema.void({
        Request: Schema.Struct({ session_id: Schema.String, project_ids_json: ProjectIdsJson }),
        execute: ({ session_id, project_ids_json }) =>
          sql`UPDATE oauth_grants SET project_ids_json = ${project_ids_json} WHERE session_id = ${session_id}`,
      });

      const removeSession = Effect.fn("OAuthAudienceStore.remove")(function* (sessionId: string) {
        yield* db(deleteGrant({ session_id: sessionId }));
      });

      // Clean up sidecar records automatically when an upstream OAuth session is revoked or expires.
      const sessionStore = yield* Effect.serviceOption(SessionStore);
      if (Option.isSome(sessionStore)) {
        yield* sessionStore.value.streamChanges.pipe(
          Stream.runForEach((change) =>
            change.type === "clientRemoved"
              ? removeSession(change.sessionId).pipe(Effect.ignore)
              : Effect.void,
          ),
          Effect.forkScoped,
        );
      }

      return OAuthAudienceStore.of({
        record: Effect.fn("OAuthAudienceStore.record")(function* (entry) {
          yield* db(
            upsertGrant({
              session_id: entry.sessionId,
              audience_json: entry.audience,
              project_ids_json: entry.projectIds,
            }),
          );
        }),

        get: Effect.fn("OAuthAudienceStore.get")(function* (sessionId) {
          return Option.map(yield* db(findGrant({ session_id: sessionId })), fromRow);
        }),

        list: Effect.fn("OAuthAudienceStore.list")(function* () {
          return (yield* db(listGrants(undefined))).map(fromRow);
        }),

        remove: removeSession,

        retainProjects: Effect.fn("OAuthAudienceStore.retainProjects")(function* (projectIds) {
          const keep = new Set(projectIds);
          yield* db(
            sql.withTransaction(
              Effect.gen(function* () {
                for (const grant of (yield* listGrants(undefined)).map(fromRow)) {
                  if (grant.projectIds === null) continue;
                  const remaining = grant.projectIds.filter((id) => keep.has(id));
                  if (remaining.length === grant.projectIds.length) continue;
                  yield* updateProjectIds({
                    session_id: grant.sessionId,
                    project_ids_json: remaining,
                  });
                }
              }),
            ),
          );
        }),
      });
    }),
  );
}
