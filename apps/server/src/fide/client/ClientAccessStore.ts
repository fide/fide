import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  AuthMcpClientAccess,
  FideClientAllowedOrigins,
  FideClientThreadVisibility,
  FideClientTurnLimitSeconds,
  FideEnvironmentApiKeyScope,
  FideExternalProtocol,
  FideProjectA2ACard,
  ModelSelection,
  ProjectId,
  keyScopeIncludesProject,
  keyScopeIsEmpty,
  type FideCreateEnvironmentApiKeyInput,
  type FideEnvironmentApiKey,
  type FideClientListResult,
  type FideUpdateEnvironmentApiKeyInput,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type * as SqlError from "effect/sql/SqlError";
import * as SqlSchema from "effect/sql/SqlSchema";

import { timingSafeEqualBase64Url } from "../../auth/utils.ts";
import * as FideDatabase from "../persistence/FideDatabase.ts";

const keyIdBytes = 8;
const secretBytes = 32;
const saltBytes = 16;

export const FIDE_ENVIRONMENT_API_KEY_PATTERN = /^fide_key_([0-9a-f]{16})_([A-Za-z0-9_-]{43})$/;

export const isFideEnvironmentApiKey = (value: string): boolean =>
  FIDE_ENVIRONMENT_API_KEY_PATTERN.test(value);

/**
 * Fired when access that open streams or runs rely on ends: a key is revoked, disabled, loses a
 * protocol, an origin, access, or a project, or an A2A Agent Card is switched off or its project is deleted.
 */
export type ClientAccessRevocationEvent =
  | { readonly kind: "a2a-disabled"; readonly projectId: ProjectId }
  | { readonly kind: "key-revoked"; readonly keyId: string };

/** Why a key that exists cannot be used for a protocol (and project). */
export type KeyDenialReason = "disabled" | "protocol-not-enabled" | "out-of-scope";

export const keyAccessDenial = (
  key: Pick<FideEnvironmentApiKey, "enabled" | "protocols" | "scope">,
  protocol: FideExternalProtocol,
  projectId?: ProjectId,
): KeyDenialReason | undefined => {
  if (!key.enabled) return "disabled";
  if (!key.protocols.includes(protocol)) return "protocol-not-enabled";
  if (keyScopeIsEmpty(key.scope)) return "out-of-scope";
  if (projectId !== undefined && !keyScopeIncludesProject(key.scope, projectId)) {
    return "out-of-scope";
  }
  return undefined;
};

/** `invalid` covers an unknown key id, a wrong secret, and a malformed key alike. */
export type KeyVerification =
  | { readonly ok: true; readonly key: FideEnvironmentApiKey }
  | { readonly ok: false; readonly reason: "invalid" | KeyDenialReason };

export class ClientAccessStoreError extends Schema.TaggedError<ClientAccessStoreError>()(
  "ClientAccessStoreError",
  {
    /** What is wrong and what to change. */
    problem: Schema.String,
  },
) {
  override get message(): string {
    return this.problem;
  }
}

const StoredKey = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  salt: Schema.String,
  /** base64url SHA-256 of `salt || secret`; the secret itself is never written. */
  hash: Schema.String,
  enabled: Schema.Boolean,
  scope: FideEnvironmentApiKeyScope,
  threadVisibility: FideClientThreadVisibility,
  accessLevel: AuthMcpClientAccess,
  protocols: Schema.Array(FideExternalProtocol),
  turnLimitSeconds: FideClientTurnLimitSeconds,
  allowedOrigins: FideClientAllowedOrigins,
  modelSelection: Schema.optionalKey(ModelSelection),
  createdAt: Schema.String,
  lastUsedAt: Schema.optionalKey(Schema.String),
});
type StoredKey = typeof StoredKey.Type;

const SqliteFlag = Schema.Literals([0, 1]);

const ApiKeyRow = Schema.Struct({
  key_id: Schema.String,
  name: Schema.String,
  salt: Schema.String,
  hash: Schema.String,
  enabled: SqliteFlag,
  scope_json: Schema.fromJsonString(FideEnvironmentApiKeyScope),
  thread_visibility: FideClientThreadVisibility,
  access_level: AuthMcpClientAccess,
  protocols_json: Schema.fromJsonString(Schema.Array(FideExternalProtocol)),
  turn_limit_seconds: FideClientTurnLimitSeconds,
  allowed_origins_json: Schema.fromJsonString(FideClientAllowedOrigins),
  model_selection_json: Schema.NullOr(Schema.fromJsonString(ModelSelection)),
  created_at: Schema.String,
  last_used_at: Schema.NullOr(Schema.String),
});

const A2ACardRow = Schema.Struct({
  project_id: ProjectId,
  enabled: SqliteFlag,
  title: Schema.String,
  description: Schema.String,
  card_auth_required: SqliteFlag,
});

const fromKeyRow = (row: typeof ApiKeyRow.Type): StoredKey => ({
  id: row.key_id,
  name: row.name,
  salt: row.salt,
  hash: row.hash,
  enabled: row.enabled === 1,
  scope: row.scope_json,
  threadVisibility: row.thread_visibility,
  accessLevel: row.access_level,
  protocols: row.protocols_json,
  turnLimitSeconds: row.turn_limit_seconds,
  allowedOrigins: row.allowed_origins_json,
  ...(row.model_selection_json === null ? {} : { modelSelection: row.model_selection_json }),
  createdAt: row.created_at,
  ...(row.last_used_at === null ? {} : { lastUsedAt: row.last_used_at }),
});

const toKeyRow = (key: StoredKey): typeof ApiKeyRow.Type => ({
  key_id: key.id,
  name: key.name,
  salt: key.salt,
  hash: key.hash,
  enabled: key.enabled ? 1 : 0,
  scope_json: key.scope,
  thread_visibility: key.threadVisibility,
  access_level: key.accessLevel,
  protocols_json: key.protocols,
  turn_limit_seconds: key.turnLimitSeconds,
  allowed_origins_json: key.allowedOrigins,
  model_selection_json: key.modelSelection ?? null,
  created_at: key.createdAt,
  last_used_at: key.lastUsedAt ?? null,
});

const fromCardRow = (row: typeof A2ACardRow.Type): FideProjectA2ACard => ({
  projectId: row.project_id,
  enabled: row.enabled === 1,
  title: row.title,
  description: row.description,
  requireAuthForCard: row.card_auth_required === 1,
});

const toCardRow = (card: FideProjectA2ACard): typeof A2ACardRow.Type => ({
  project_id: card.projectId,
  enabled: card.enabled ? 1 : 0,
  title: card.title,
  description: card.description,
  card_auth_required: card.requireAuthForCard ? 1 : 0,
});

const hasNameConstraintViolation = (error: unknown): boolean => {
  const seen = new Set<unknown>();
  let cause: unknown = error;
  while (Predicate.isObject(cause) && !seen.has(cause)) {
    seen.add(cause);
    if (typeof cause.message === "string" && cause.message.includes("api_keys.name")) return true;
    cause = cause.cause;
  }
  return false;
};

const keyPrefix = (id: string) => `fide_key_${id}_`;

const toHex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

const LAST_USED_THROTTLE_MS = 5 * 60 * 1000;

const shouldUpdateLastUsed = (lastUsedAt: string | undefined, nowMs: number): boolean => {
  if (lastUsedAt === undefined) return true;
  const parsed = Date.parse(lastUsedAt);
  return Number.isNaN(parsed) || nowMs - parsed >= LAST_USED_THROTTLE_MS;
};

const toKey = (key: StoredKey): FideEnvironmentApiKey => ({
  id: key.id,
  name: key.name,
  prefix: keyPrefix(key.id),
  enabled: key.enabled,
  scope: key.scope,
  threadVisibility: key.threadVisibility,
  accessLevel: key.accessLevel,
  protocols: key.protocols,
  turnLimitSeconds: key.turnLimitSeconds,
  allowedOrigins: key.allowedOrigins,
  ...(key.modelSelection !== undefined ? { modelSelection: key.modelSelection } : {}),
  createdAt: key.createdAt,
  ...(key.lastUsedAt !== undefined ? { lastUsedAt: key.lastUsedAt } : {}),
});

/** True when `next` no longer reaches something `previous` did. */
const scopeLosesAccess = (
  previous: FideEnvironmentApiKeyScope,
  next: FideEnvironmentApiKeyScope,
): boolean => {
  if (next.kind === "environment") return false;
  if (previous.kind === "environment") return true;
  return previous.projectIds.some((id) => !next.projectIds.includes(id));
};

const ACCESS_LEVEL_RANK: Record<AuthMcpClientAccess, number> = {
  "read-only": 0,
  "approval-required": 1,
  "auto-accept-edits": 2,
  auto: 3,
  "full-access": 4,
};

/** True when a settings change narrows access and should end the key's open streams and runs. */
const accessReduced = (previous: StoredKey, next: StoredKey): boolean =>
  (previous.enabled && !next.enabled) ||
  previous.protocols.some((protocol) => !next.protocols.includes(protocol)) ||
  previous.allowedOrigins.some((origin) => !next.allowedOrigins.includes(origin)) ||
  scopeLosesAccess(previous.scope, next.scope) ||
  ACCESS_LEVEL_RANK[next.accessLevel] < ACCESS_LEVEL_RANK[previous.accessLevel] ||
  (previous.threadVisibility === "all-threads" && next.threadVisibility === "own-threads");

export class ClientAccessStore extends Context.Service<
  ClientAccessStore,
  {
    readonly list: () => Effect.Effect<FideClientListResult, ClientAccessStoreError>;
    readonly getA2ACard: (
      projectId: ProjectId,
    ) => Effect.Effect<Option.Option<FideProjectA2ACard>, ClientAccessStoreError>;
    /** Replaces the project's A2A Agent Card; callers validate it first. */
    readonly configureA2ACard: (
      card: FideProjectA2ACard,
    ) => Effect.Effect<FideProjectA2ACard, ClientAccessStoreError>;
    readonly removeA2ACard: (input: {
      readonly projectId: ProjectId;
    }) => Effect.Effect<void, ClientAccessStoreError>;
    /** The only time the raw key exists; it is not stored and cannot be read back. */
    readonly createKey: (
      input: FideCreateEnvironmentApiKeyInput,
    ) => Effect.Effect<
      { readonly key: FideEnvironmentApiKey; readonly secret: string },
      ClientAccessStoreError
    >;
    readonly updateKey: (
      input: FideUpdateEnvironmentApiKeyInput,
    ) => Effect.Effect<FideEnvironmentApiKey, ClientAccessStoreError>;
    readonly revokeKey: (input: {
      readonly keyId: string;
    }) => Effect.Effect<void, ClientAccessStoreError>;
    /**
     * Checks a presented secret and whether its key may be used for `protocol` (on `projectId`,
     * when given). Only a key whose secret matched can be denied for another reason, so `invalid`
     * reveals nothing about which keys exist.
     */
    readonly verifyKey: (input: {
      readonly presented: string;
      readonly protocol: FideExternalProtocol;
      readonly projectId?: ProjectId | undefined;
    }) => Effect.Effect<KeyVerification, ClientAccessStoreError>;
    /** The key with this id as it is now, for requests that carry only a key id (Client SDK tokens). */
    readonly lookupKey: (
      keyId: string,
    ) => Effect.Effect<Option.Option<FideEnvironmentApiKey>, ClientAccessStoreError>;
    /** True while an enabled key with `sdk` and `projectId` in scope lists `origin`. */
    readonly isOriginAllowedForProject: (
      projectId: ProjectId,
      origin: string,
    ) => Effect.Effect<boolean, ClientAccessStoreError>;
    /** Drops Agent Cards of deleted projects and removes deleted projects from project-scoped keys. */
    readonly retainProjects: (
      projectIds: ReadonlyArray<ProjectId>,
    ) => Effect.Effect<void, ClientAccessStoreError>;
    /** Subscribe to immediate revocation/disable events so active streams can terminate. */
    readonly onAccessRevoked: (
      listener: (event: ClientAccessRevocationEvent) => void,
    ) => () => void;
  }
>()("t3/fide/client/ClientAccessStore") {
  static readonly layer = Layer.effect(
    ClientAccessStore,
    Effect.gen(function* () {
      const { sql } = yield* FideDatabase.FideDatabase;
      const random = yield* SecureRandom.SecureRandom;
      const digest = yield* Digest.Digest;
      const revocationListeners = new Set<(event: ClientAccessRevocationEvent) => void>();

      const notifyRevoked = (event: ClientAccessRevocationEvent) => {
        for (const listener of revocationListeners) {
          try {
            listener(event);
          } catch {
            // Listeners clean up their own streams; one listener failing must not block others.
          }
        }
      };

      const storeError = (cause: SqlError.SqlError | Schema.SchemaError) =>
        new ClientAccessStoreError({
          problem: Schema.isSchemaError(cause)
            ? `A client access record in Fide's database (fide/state.sqlite) is malformed (${cause.message}). Fix or delete that row; deleting a key row revokes it and deleting an A2A card row turns that Agent Card off.`
            : `Fide's database (fide/state.sqlite) could not be used for client access records (${cause.message}).`,
        });

      const db = <A, R>(
        effect: Effect.Effect<
          A,
          SqlError.SqlError | Schema.SchemaError | ClientAccessStoreError,
          R
        >,
      ) =>
        effect.pipe(
          Effect.mapError((error) =>
            Predicate.isTagged(error, "ClientAccessStoreError") ? error : storeError(error),
          ),
        );

      const listKeyRows = SqlSchema.findAll({
        Request: Schema.Void,
        Result: ApiKeyRow,
        execute: () => sql`SELECT * FROM api_keys ORDER BY rowid`,
      });
      const findKeyRow = SqlSchema.findOneOption({
        Request: Schema.Struct({ key_id: Schema.String }),
        Result: ApiKeyRow,
        execute: ({ key_id }) => sql`SELECT * FROM api_keys WHERE key_id = ${key_id}`,
      });
      const insertKeyRow = SqlSchema.void({
        Request: ApiKeyRow,
        execute: (row) => sql`
          INSERT INTO api_keys (
            key_id, name, salt, hash, enabled, scope_json, thread_visibility, access_level,
            protocols_json, turn_limit_seconds, allowed_origins_json, model_selection_json,
            created_at, last_used_at
          ) VALUES (
            ${row.key_id}, ${row.name}, ${row.salt}, ${row.hash}, ${row.enabled}, ${row.scope_json},
            ${row.thread_visibility}, ${row.access_level}, ${row.protocols_json},
            ${row.turn_limit_seconds}, ${row.allowed_origins_json}, ${row.model_selection_json},
            ${row.created_at}, ${row.last_used_at}
          )
        `,
      });
      // Salt, hash, creation time and last use are not settings, so an update never rewrites them.
      const updateKeySettings = SqlSchema.void({
        Request: ApiKeyRow,
        execute: (row) => sql`
          UPDATE api_keys SET
            name = ${row.name},
            enabled = ${row.enabled},
            scope_json = ${row.scope_json},
            thread_visibility = ${row.thread_visibility},
            access_level = ${row.access_level},
            protocols_json = ${row.protocols_json},
            turn_limit_seconds = ${row.turn_limit_seconds},
            allowed_origins_json = ${row.allowed_origins_json},
            model_selection_json = ${row.model_selection_json}
          WHERE key_id = ${row.key_id}
        `,
      });
      const updateKeyScope = SqlSchema.void({
        Request: Schema.Struct({
          key_id: Schema.String,
          scope_json: Schema.fromJsonString(FideEnvironmentApiKeyScope),
        }),
        execute: ({ key_id, scope_json }) =>
          sql`UPDATE api_keys SET scope_json = ${scope_json} WHERE key_id = ${key_id}`,
      });
      const updateKeyLastUsed = SqlSchema.void({
        Request: Schema.Struct({ key_id: Schema.String, last_used_at: Schema.String }),
        execute: ({ key_id, last_used_at }) =>
          sql`UPDATE api_keys SET last_used_at = ${last_used_at} WHERE key_id = ${key_id}`,
      });
      const deleteKeyRow = SqlSchema.findAll({
        Request: Schema.Struct({ key_id: Schema.String }),
        Result: Schema.Struct({ key_id: Schema.String }),
        execute: ({ key_id }) =>
          sql`DELETE FROM api_keys WHERE key_id = ${key_id} RETURNING key_id`,
      });

      const listCardRows = SqlSchema.findAll({
        Request: Schema.Void,
        Result: A2ACardRow,
        execute: () => sql`SELECT * FROM a2a_cards ORDER BY rowid`,
      });
      const findCardRow = SqlSchema.findOneOption({
        Request: Schema.Struct({ project_id: ProjectId }),
        Result: A2ACardRow,
        execute: ({ project_id }) => sql`SELECT * FROM a2a_cards WHERE project_id = ${project_id}`,
      });
      // An upsert keeps the card's place in the list.
      const upsertCardRow = SqlSchema.void({
        Request: A2ACardRow,
        execute: (row) => sql`
          INSERT INTO a2a_cards (project_id, enabled, title, description, card_auth_required)
          VALUES (${row.project_id}, ${row.enabled}, ${row.title}, ${row.description}, ${row.card_auth_required})
          ON CONFLICT(project_id) DO UPDATE SET
            enabled = excluded.enabled,
            title = excluded.title,
            description = excluded.description,
            card_auth_required = excluded.card_auth_required
        `,
      });
      const deleteCardRow = SqlSchema.void({
        Request: Schema.Struct({ project_id: ProjectId }),
        execute: ({ project_id }) => sql`DELETE FROM a2a_cards WHERE project_id = ${project_id}`,
      });

      const hashSecret = (salt: Uint8Array, secret: string) => {
        const secretBytesUtf8 = new TextEncoder().encode(secret);
        const data = new Uint8Array(salt.length + secretBytesUtf8.length);
        data.set(salt);
        data.set(secretBytesUtf8, salt.length);
        return digest.digest(Digest.sha256, data).pipe(Effect.map(Base64Url.encode));
      };

      const verifyKeyHash = Effect.fn("ClientAccessStore.verifyKeyHash")(function* (
        key: StoredKey,
        presented: string,
      ) {
        const salt = Base64Url.decode(key.salt);
        if (Result.isFailure(salt)) {
          return yield* new ClientAccessStoreError({
            problem: `Environment API key ${key.id} has an unreadable salt in Fide's database (fide/state.sqlite). Revoke it and create a new key.`,
          });
        }
        const hash = yield* hashSecret(salt.success, presented);
        return timingSafeEqualBase64Url(hash, key.hash);
      });

      const touchLastUsed = Effect.fn("ClientAccessStore.touchLastUsed")(function* (
        key: StoredKey,
      ) {
        const now = yield* DateTime.now;
        if (!shouldUpdateLastUsed(key.lastUsedAt, DateTime.toEpochMillis(now))) {
          return toKey(key);
        }
        const lastUsedAt = DateTime.formatIso(now);
        return yield* sql
          .withTransaction(
            Effect.gen(function* () {
              // Another verification can record use while this request hashes the secret.
              const row = yield* findKeyRow({ key_id: key.id });
              if (Option.isNone(row)) return toKey(key);
              const current = fromKeyRow(row.value);
              if (!shouldUpdateLastUsed(current.lastUsedAt, DateTime.toEpochMillis(now))) {
                return toKey(current);
              }
              yield* updateKeyLastUsed({ key_id: key.id, last_used_at: lastUsedAt });
              return toKey({ ...current, lastUsedAt });
            }),
          )
          .pipe(
            Effect.catch((cause) =>
              Effect.logWarning("Failed to update Environment API key lastUsedAt.", {
                keyId: key.id,
                cause,
              }).pipe(Effect.as(toKey(key))),
            ),
          );
      });

      const normalizeScope = (
        scope: FideCreateEnvironmentApiKeyInput["scope"],
      ): FideEnvironmentApiKeyScope =>
        scope.kind === "environment"
          ? { kind: "environment" }
          : { kind: "projects", projectIds: [...new Set(scope.projectIds)] };

      const keySettings = (input: FideCreateEnvironmentApiKeyInput) => ({
        name: input.name.trim(),
        enabled: input.enabled,
        scope: normalizeScope(input.scope),
        threadVisibility: input.threadVisibility,
        accessLevel: input.accessLevel,
        protocols: [...new Set(input.protocols)],
        turnLimitSeconds: input.turnLimitSeconds,
        allowedOrigins: [...new Set(input.allowedOrigins)],
        ...(input.modelSelection === undefined ? {} : { modelSelection: input.modelSelection }),
      });

      return ClientAccessStore.of({
        list: Effect.fn("ClientAccessStore.list")(function* () {
          const keys = yield* db(listKeyRows(undefined));
          const cards = yield* db(listCardRows(undefined));
          return {
            keys: keys.map((row) => toKey(fromKeyRow(row))),
            a2aCards: cards.map(fromCardRow),
          };
        }),

        getA2ACard: Effect.fn("ClientAccessStore.getA2ACard")(function* (projectId) {
          return Option.map(yield* db(findCardRow({ project_id: projectId })), fromCardRow);
        }),

        configureA2ACard: Effect.fn("ClientAccessStore.configureA2ACard")(function* (card) {
          const disabledNow = yield* db(
            sql.withTransaction(
              Effect.gen(function* () {
                const existing = yield* findCardRow({ project_id: card.projectId });
                yield* upsertCardRow(toCardRow(card));
                return Option.isSome(existing) && existing.value.enabled === 1 && !card.enabled;
              }),
            ),
          );
          if (disabledNow) {
            notifyRevoked({ kind: "a2a-disabled", projectId: card.projectId });
          }
          return card;
        }),

        removeA2ACard: Effect.fn("ClientAccessStore.removeA2ACard")(function* ({ projectId }) {
          const disabledNow = yield* db(
            sql.withTransaction(
              Effect.gen(function* () {
                const existing = yield* findCardRow({ project_id: projectId });
                if (Option.isNone(existing)) return false;
                yield* deleteCardRow({ project_id: projectId });
                return existing.value.enabled === 1;
              }),
            ),
          );
          if (disabledNow) {
            notifyRevoked({ kind: "a2a-disabled", projectId });
          }
        }),

        createKey: Effect.fn("ClientAccessStore.createKey")(function* (input) {
          const settings = keySettings(input);
          const id = toHex(yield* random.randomBytes(keyIdBytes));
          const secret = `${keyPrefix(id)}${Base64Url.encode(yield* random.randomBytes(secretBytes))}`;
          const salt = yield* random.randomBytes(saltBytes);
          const stored: StoredKey = {
            id,
            salt: Base64Url.encode(salt),
            hash: yield* hashSecret(salt, secret),
            ...settings,
            createdAt: DateTime.formatIso(yield* DateTime.now),
          };
          yield* db(
            insertKeyRow(toKeyRow(stored)).pipe(
              Effect.catchIf(hasNameConstraintViolation, () =>
                Effect.fail(
                  new ClientAccessStoreError({
                    problem: `An Environment API key named "${settings.name}" already exists; choose another name or revoke that key first.`,
                  }),
                ),
              ),
            ),
          );
          return { key: toKey(stored), secret };
        }),

        updateKey: Effect.fn("ClientAccessStore.updateKey")(function* (input) {
          const settings = keySettings(input);
          const { updated, reduced } = yield* db(
            sql.withTransaction(
              Effect.gen(function* () {
                const row = yield* findKeyRow({ key_id: input.keyId });
                if (Option.isNone(row)) {
                  return yield* new ClientAccessStoreError({
                    problem: `Environment API key ${input.keyId} was not found; it may already be revoked.`,
                  });
                }
                const existing = fromKeyRow(row.value);
                // `settings` replaces the whole configuration, so an omitted modelSelection clears it.
                const next: StoredKey = {
                  id: existing.id,
                  salt: existing.salt,
                  hash: existing.hash,
                  createdAt: existing.createdAt,
                  ...(existing.lastUsedAt === undefined ? {} : { lastUsedAt: existing.lastUsedAt }),
                  ...settings,
                };
                yield* updateKeySettings(toKeyRow(next)).pipe(
                  Effect.catchIf(hasNameConstraintViolation, () =>
                    Effect.fail(
                      new ClientAccessStoreError({
                        problem: `An Environment API key named "${settings.name}" already exists; choose another name.`,
                      }),
                    ),
                  ),
                );
                return { updated: toKey(next), reduced: accessReduced(existing, next) };
              }),
            ),
          );
          if (reduced) {
            notifyRevoked({ kind: "key-revoked", keyId: input.keyId });
          }
          return updated;
        }),

        revokeKey: Effect.fn("ClientAccessStore.revokeKey")(function* (input) {
          const deleted = yield* db(deleteKeyRow({ key_id: input.keyId }));
          if (deleted.length === 0) {
            return yield* new ClientAccessStoreError({
              problem: `Environment API key ${input.keyId} was not found; it may already be revoked.`,
            });
          }
          notifyRevoked({ kind: "key-revoked", keyId: input.keyId });
        }),

        verifyKey: Effect.fn("ClientAccessStore.verifyKey")(function* ({
          presented,
          protocol,
          projectId,
        }) {
          const match = FIDE_ENVIRONMENT_API_KEY_PATTERN.exec(presented);
          const keyId = match?.[1];
          if (keyId === undefined) return { ok: false, reason: "invalid" } as const;
          const row = yield* db(findKeyRow({ key_id: keyId }));
          if (Option.isNone(row)) return { ok: false, reason: "invalid" } as const;
          const key = fromKeyRow(row.value);
          if (!(yield* verifyKeyHash(key, presented))) {
            return { ok: false, reason: "invalid" } as const;
          }
          const denial = keyAccessDenial(key, protocol, projectId);
          if (denial !== undefined) return { ok: false, reason: denial } as const;
          return { ok: true, key: yield* touchLastUsed(key) } as const;
        }),

        lookupKey: Effect.fn("ClientAccessStore.lookupKey")(function* (keyId) {
          const row = yield* db(findKeyRow({ key_id: keyId }));
          return Option.map(row, (value) => toKey(fromKeyRow(value)));
        }),

        isOriginAllowedForProject: Effect.fn("ClientAccessStore.isOriginAllowedForProject")(
          function* (projectId, origin) {
            const rows = yield* db(listKeyRows(undefined));
            return rows
              .map(fromKeyRow)
              .some(
                (key) =>
                  keyAccessDenial(key, "sdk", projectId) === undefined &&
                  key.allowedOrigins.includes(origin),
              );
          },
        ),

        retainProjects: Effect.fn("ClientAccessStore.retainProjects")(function* (projectIds) {
          const keep = new Set(projectIds);
          const { droppedCards, emptiedKeyIds } = yield* db(
            sql.withTransaction(
              Effect.gen(function* () {
                const cards = (yield* listCardRows(undefined)).map(fromCardRow);
                const removedCards = cards.filter((card) => !keep.has(card.projectId));
                for (const card of removedCards) {
                  yield* deleteCardRow({ project_id: card.projectId });
                }
                const emptied: string[] = [];
                for (const key of (yield* listKeyRows(undefined)).map(fromKeyRow)) {
                  if (key.scope.kind === "environment") continue;
                  const remaining = key.scope.projectIds.filter((id) => keep.has(id));
                  if (remaining.length === key.scope.projectIds.length) continue;
                  if (remaining.length === 0) emptied.push(key.id);
                  yield* updateKeyScope({
                    key_id: key.id,
                    scope_json: { kind: "projects", projectIds: remaining },
                  });
                }
                return {
                  droppedCards: removedCards.map((card) => card.projectId),
                  emptiedKeyIds: emptied,
                };
              }),
            ),
          );
          for (const projectId of droppedCards) {
            notifyRevoked({ kind: "a2a-disabled", projectId });
          }
          for (const keyId of emptiedKeyIds) {
            notifyRevoked({ kind: "key-revoked", keyId });
          }
        }),

        onAccessRevoked: (listener) => {
          revocationListeners.add(listener);
          return () => {
            revocationListeners.delete(listener);
          };
        },
      });
    }),
  ).pipe(Layer.provide(NodeCrypto.layer));
}
