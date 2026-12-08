import { ProjectId } from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import { SessionStore } from "../../auth/SessionStore.ts";
import * as ServerConfig from "../../config.ts";

const recordVersion = 1;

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

const RecordFile = Schema.Struct({
  version: Schema.Literal(recordVersion),
  grants: Schema.Array(OAuthGrantRecord),
});
const decodeRecordFile = Schema.decodeUnknownEffect(Schema.fromJsonString(RecordFile));

export interface ParsedOAuthResource {
  readonly audience: OAuthGrantAudience;
  readonly canonicalResource: string;
}

const stripTrailingSlash = (pathname: string) =>
  pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;

/**
 * Resolves an OAuth `resource` parameter to a canonical Fide audience (`/mcp` or `/api/a2a/<projectId>`).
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
  if (parsed.origin !== issuerUrl.origin || parsed.search !== "" || parsed.hash !== "") {
    return undefined;
  }
  const pathname = stripTrailingSlash(parsed.pathname);
  if (pathname === stripTrailingSlash(mcpUrl.pathname)) {
    return { audience: { kind: "mcp" }, canonicalResource: input.mcpResource };
  }
  const segments = pathname.split("/").filter((segment) => segment.length > 0);
  if (segments.length === 3 && segments[0] === "api" && segments[1] === "a2a" && segments[2]) {
    try {
      const projectId = ProjectId.make(decodeURIComponent(segments[2]));
      return {
        audience: { kind: "a2a", projectId },
        canonicalResource: `${issuerUrl.origin}/api/a2a/${encodeURIComponent(projectId)}`,
      };
    } catch {
      return undefined;
    }
  }
  return undefined;
};

/**
 * Fide sidecar store under `<stateDir>/fide/client-oauth-grants.json` keyed by upstream OAuth session ID.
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
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const io = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
      const file = path.join(config.stateDir, "fide", "client-oauth-grants.json");
      const lock = yield* Semaphore.make(1);
      let cache: ReadonlyArray<OAuthGrantRecord> | undefined;

      const corrupt = (detail: string) =>
        new OAuthAudienceStoreError({
          problem: `${file} ${detail}. Fix the file; deleting it signs out every OAuth client that signed in since Fide began recording them.`,
        });

      const load = Effect.gen(function* () {
        if (cache !== undefined) return cache;
        const present = yield* fs
          .exists(file)
          .pipe(Effect.mapError((cause) => corrupt(`cannot be inspected (${cause.message})`)));
        if (!present) {
          cache = [];
          return cache;
        }
        const text = yield* fs
          .readFileString(file)
          .pipe(Effect.mapError((cause) => corrupt(`cannot be read (${cause.message})`)));
        const decoded = yield* decodeRecordFile(text).pipe(
          Effect.mapError((cause) =>
            corrupt(`is not a valid OAuth audience record (${cause.message})`),
          ),
        );
        cache = decoded.grants;
        return cache;
      });

      const save = (grants: ReadonlyArray<OAuthGrantRecord>) =>
        writeFileStringAtomically({
          filePath: file,
          contents: `${JSON.stringify({ version: recordVersion, grants }, null, 2)}\n`,
        }).pipe(
          Effect.provide(io),
          Effect.tap(() =>
            Effect.sync(() => {
              cache = grants;
            }),
          ),
          Effect.mapError(
            (cause) =>
              new OAuthAudienceStoreError({
                problem: `${file} could not be written (${cause.message}); check that the folder is writable.`,
              }),
          ),
        );

      const locked = <A>(effect: Effect.Effect<A, OAuthAudienceStoreError>) =>
        lock.withPermits(1)(effect);

      const removeSession = Effect.fn("OAuthAudienceStore.remove")(function* (sessionId: string) {
        yield* locked(
          Effect.gen(function* () {
            const current = yield* load;
            const next = current.filter((item) => item.sessionId !== sessionId);
            if (next.length !== current.length) {
              yield* save(next);
            }
          }),
        );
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
          yield* locked(
            Effect.gen(function* () {
              const current = yield* load;
              const next = [...current.filter((item) => item.sessionId !== entry.sessionId), entry];
              yield* save(next);
            }),
          );
        }),

        get: Effect.fn("OAuthAudienceStore.get")(function* (sessionId) {
          const grants = yield* locked(load);
          return Option.fromNullishOr(grants.find((item) => item.sessionId === sessionId));
        }),

        list: Effect.fn("OAuthAudienceStore.list")(function* () {
          return yield* locked(load);
        }),

        remove: removeSession,

        retainProjects: Effect.fn("OAuthAudienceStore.retainProjects")(function* (projectIds) {
          const keep = new Set(projectIds);
          yield* locked(
            Effect.gen(function* () {
              const current = yield* load;
              let changed = false;
              const next = current.map((grant) => {
                if (grant.projectIds === null) return grant;
                const remaining = grant.projectIds.filter((id) => keep.has(id));
                if (remaining.length === grant.projectIds.length) return grant;
                changed = true;
                return { ...grant, projectIds: remaining };
              });
              if (changed) {
                yield* save(next);
              }
            }),
          );
        }),
      });
    }),
  );
}
