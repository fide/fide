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
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import { timingSafeEqualBase64Url } from "../../auth/utils.ts";
import * as ServerConfig from "../../config.ts";

const recordVersion = 2;
const keyIdBytes = 8;
const secretBytes = 32;
const saltBytes = 16;

export const FIDE_ENVIRONMENT_API_KEY_PATTERN =
  /^fide_(proj|env)_([0-9a-f]{16})_([A-Za-z0-9_-]{43})$/;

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

const KeyPrefixKind = Schema.Literals(["env", "proj"]);
type KeyPrefixKind = typeof KeyPrefixKind.Type;

const StoredKey = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  salt: Schema.String,
  /** base64url SHA-256 of `salt || secret`; the secret itself is never written. */
  hash: Schema.String,
  /** Minted secret prefix kind (`fide_env_` vs `fide_proj_`), preserved if `scope` is later edited. */
  prefixKind: Schema.optionalKey(KeyPrefixKind),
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

const RecordFile = Schema.Struct({
  version: Schema.Literal(recordVersion),
  keys: Schema.Array(StoredKey),
  a2aCards: Schema.Array(FideProjectA2ACard),
});
const decodeRecordFile = Schema.decodeUnknownEffect(Schema.fromJsonString(RecordFile));

interface LoadedRecord {
  readonly keys: ReadonlyArray<StoredKey>;
  readonly a2aCards: ReadonlyArray<FideProjectA2ACard>;
}

const resolvePrefixKind = (key: Pick<StoredKey, "prefixKind" | "scope">): KeyPrefixKind =>
  key.prefixKind ?? (key.scope.kind === "environment" ? "env" : "proj");

const keyPrefix = (prefixKind: KeyPrefixKind, id: string) =>
  prefixKind === "env" ? `fide_env_${id}_` : `fide_proj_${id}_`;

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
  prefix: keyPrefix(resolvePrefixKind(key), key.id),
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

const KeyPrefixKind = Schema.Literals(["env", "proj"]);
type KeyPrefixKind = typeof KeyPrefixKind.Type;

const StoredKey = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  salt: Schema.String,
  /** base64url SHA-256 of `salt || secret`; the secret itself is never written. */
  hash: Schema.String,
  /** Minted secret prefix kind (`fide_env_` vs `fide_proj_`), preserved if `scope` is later edited. */
  prefixKind: Schema.optionalKey(KeyPrefixKind),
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

const RecordFile = Schema.Struct({
  version: Schema.Literal(recordVersion),
  keys: Schema.Array(StoredKey),
  a2aCards: Schema.Array(FideProjectA2ACard),
});
const decodeRecordFile = Schema.decodeUnknownEffect(Schema.fromJsonString(RecordFile));

interface LoadedRecord {
  readonly keys: ReadonlyArray<StoredKey>;
  readonly a2aCards: ReadonlyArray<FideProjectA2ACard>;
}

const resolvePrefixKind = (key: Pick<StoredKey, "prefixKind" | "scope">): KeyPrefixKind =>
  key.prefixKind ?? (key.scope.kind === "environment" ? "env" : "proj");

const keyPrefix = (prefixKind: KeyPrefixKind, id: string) =>
  prefixKind === "env" ? `fide_env_${id}_` : `fide_proj_${id}_`;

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
  prefix: keyPrefix(resolvePrefixKind(key), key.id),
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

/** True when a settings change should end the key's open streams and runs. */
const accessReduced = (previous: StoredKey, next: StoredKey): boolean =>
  (previous.enabled && !next.enabled) ||
  previous.protocols.some((protocol) => !next.protocols.includes(protocol)) ||
  previous.allowedOrigins.some((origin) => !next.allowedOrigins.includes(origin)) ||
  scopeLosesAccess(previous.scope, next.scope) ||
  previous.accessLevel !== next.accessLevel ||
  previous.threadVisibility !== next.threadVisibility;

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
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const random = yield* SecureRandom.SecureRandom;
      const digest = yield* Digest.Digest;
      const io = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
      const file = path.join(config.stateDir, "fide", "client-access.json");
      const lock = yield* Semaphore.make(1);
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

      const corrupt = (detail: string) =>
        new ClientAccessStoreError({
          problem: `${file} ${detail}. Fix or delete the file; deleting it revokes every Environment API key and turns off every A2A Agent Card.`,
        });

      const load = Effect.gen(function* (): Effect.fn.Return<LoadedRecord, ClientAccessStoreError> {
        const present = yield* fs
          .exists(file)
          .pipe(Effect.mapError((cause) => corrupt(`cannot be inspected (${cause.message})`)));
        if (!present) return { keys: [], a2aCards: [] };
        const text = yield* fs
          .readFileString(file)
          .pipe(Effect.mapError((cause) => corrupt(`cannot be read (${cause.message})`)));
        const decoded = yield* decodeRecordFile(text).pipe(
          Effect.mapError((cause) =>
            corrupt(`is not a valid client access record (${cause.message})`),
          ),
        );
        return { keys: decoded.keys, a2aCards: decoded.a2aCards };
      });

      // New files are created owner-only (0o600) by writeFileStringAtomically.
      const save = (record: LoadedRecord) =>
        writeFileStringAtomically({
          filePath: file,
          contents: `${JSON.stringify({ version: recordVersion, keys: record.keys, a2aCards: record.a2aCards }, null, 2)}\n`,
        }).pipe(
          Effect.provide(io),
          Effect.mapError(
            (cause) =>
              new ClientAccessStoreError({
                problem: `${file} could not be written (${cause.message}); check that the folder is writable.`,
              }),
          ),
        );

      const locked = <A>(effect: Effect.Effect<A, ClientAccessStoreError>) =>
        lock.withPermits(1)(effect);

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
          return yield* corrupt(`has an unreadable salt on key ${key.id}`);
        }
        const hash = yield* hashSecret(salt.success, presented);
        return timingSafeEqualBase64Url(hash, key.hash);
      });

      const touchLastUsed = Effect.fn("ClientAccessStore.touchLastUsed")(function* (
        key: StoredKey,
      ) {
        const now = yield* DateTime.now;
        const nowMs = DateTime.toEpochMillis(now);
        if (!shouldUpdateLastUsed(key.lastUsedAt, nowMs)) {
          return toKey(key);
        }
        const lastUsedAt = DateTime.formatIso(now);
        const persisted = yield* locked(
          Effect.gen(function* () {
            const record = yield* load;
            const existing = record.keys.find((candidate) => candidate.id === key.id);
            if (existing === undefined) return toKey(key);
            if (!shouldUpdateLastUsed(existing.lastUsedAt, nowMs)) {
              return toKey(existing);
            }
            const nextKey: StoredKey = { ...existing, lastUsedAt };
            yield* save({
              ...record,
              keys: record.keys.map((candidate) => (candidate.id === key.id ? nextKey : candidate)),
            });
            return toKey(nextKey);
          }),
        ).pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Failed to update Environment API key lastUsedAt.", {
              keyId: key.id,
              cause,
            }).pipe(Effect.as(toKey(key))),
          ),
        );
        return persisted;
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
          const record = yield* locked(load);
          return { keys: record.keys.map(toKey), a2aCards: record.a2aCards };
        }),

        getA2ACard: Effect.fn("ClientAccessStore.getA2ACard")(function* (projectId) {
          const record = yield* locked(load);
          return Option.fromNullishOr(record.a2aCards.find((card) => card.projectId === projectId));
        }),

        configureA2ACard: Effect.fn("ClientAccessStore.configureA2ACard")(function* (card) {
          const disabledNow = yield* locked(
            Effect.gen(function* () {
              const record = yield* load;
              const existing = record.a2aCards.find((item) => item.projectId === card.projectId);
              yield* save({
                ...record,
                a2aCards:
                  existing === undefined
                    ? [...record.a2aCards, card]
                    : record.a2aCards.map((item) => (item === existing ? card : item)),
              });
              return existing?.enabled === true && !card.enabled;
            }),
          );
          if (disabledNow) {
            notifyRevoked({ kind: "a2a-disabled", projectId: card.projectId });
          }
          return card;
        }),

        createKey: Effect.fn("ClientAccessStore.createKey")(function* (input) {
          const settings = keySettings(input);
          const id = toHex(yield* random.randomBytes(keyIdBytes));
          const prefixKind: KeyPrefixKind = settings.scope.kind === "environment" ? "env" : "proj";
          const secret = `${keyPrefix(prefixKind, id)}${Base64Url.encode(yield* random.randomBytes(secretBytes))}`;
          const salt = yield* random.randomBytes(saltBytes);
          const stored: StoredKey = {
            id,
            salt: Base64Url.encode(salt),
            hash: yield* hashSecret(salt, secret),
            prefixKind,
            ...settings,
            createdAt: DateTime.formatIso(yield* DateTime.now),
          };
          return yield* locked(
            Effect.gen(function* () {
              const record = yield* load;
              if (record.keys.some((key) => key.name === settings.name)) {
                return yield* new ClientAccessStoreError({
                  problem: `An Environment API key named "${settings.name}" already exists; choose another name or revoke that key first.`,
                });
              }
              yield* save({ ...record, keys: [...record.keys, stored] });
              return { key: toKey(stored), secret };
            }),
          );
        }),

        updateKey: Effect.fn("ClientAccessStore.updateKey")(function* (input) {
          const settings = keySettings(input);
          const { updated, reduced } = yield* locked(
            Effect.gen(function* () {
              const record = yield* load;
              const existing = record.keys.find((key) => key.id === input.keyId);
              if (existing === undefined) {
                return yield* new ClientAccessStoreError({
                  problem: `Environment API key ${input.keyId} was not found; it may already be revoked.`,
                });
              }
              if (record.keys.some((key) => key.id !== input.keyId && key.name === settings.name)) {
                return yield* new ClientAccessStoreError({
                  problem: `An Environment API key named "${settings.name}" already exists; choose another name.`,
                });
              }
              // `settings` replaces the whole configuration, so an omitted modelSelection clears it.
              const next: StoredKey = {
                id: existing.id,
                salt: existing.salt,
                hash: existing.hash,
                prefixKind: resolvePrefixKind(existing),
                createdAt: existing.createdAt,
                ...(existing.lastUsedAt === undefined ? {} : { lastUsedAt: existing.lastUsedAt }),
                ...settings,
              };
              yield* save({
                ...record,
                keys: record.keys.map((key) => (key.id === input.keyId ? next : key)),
              });
              return { updated: toKey(next), reduced: accessReduced(existing, next) };
            }),
          );
          if (reduced) {
            notifyRevoked({ kind: "key-revoked", keyId: input.keyId });
          }
          return updated;
        }),

        revokeKey: Effect.fn("ClientAccessStore.revokeKey")(function* (input) {
          yield* locked(
            Effect.gen(function* () {
              const record = yield* load;
              if (!record.keys.some((key) => key.id === input.keyId)) {
                return yield* new ClientAccessStoreError({
                  problem: `Environment API key ${input.keyId} was not found; it may already be revoked.`,
                });
              }
              yield* save({
                ...record,
                keys: record.keys.filter((key) => key.id !== input.keyId),
              });
            }),
          );
          notifyRevoked({ kind: "key-revoked", keyId: input.keyId });
        }),

        verifyKey: Effect.fn("ClientAccessStore.verifyKey")(function* ({
          presented,
          protocol,
          projectId,
        }) {
          const match = FIDE_ENVIRONMENT_API_KEY_PATTERN.exec(presented);
          if (match === null) return { ok: false, reason: "invalid" } as const;
          const [, prefixKind, keyId] = match;
          const record = yield* locked(load);
          const key = record.keys.find(
            (candidate) => candidate.id === keyId && resolvePrefixKind(candidate) === prefixKind,
          );
          if (key === undefined || !(yield* verifyKeyHash(key, presented))) {
            return { ok: false, reason: "invalid" } as const;
          }
          const denial = keyAccessDenial(key, protocol, projectId);
          if (denial !== undefined) return { ok: false, reason: denial } as const;
          return { ok: true, key: yield* touchLastUsed(key) } as const;
        }),

        lookupKey: Effect.fn("ClientAccessStore.lookupKey")(function* (keyId) {
          const record = yield* locked(load);
          return Option.map(
            Option.fromNullishOr(record.keys.find((candidate) => candidate.id === keyId)),
            toKey,
          );
        }),

        isOriginAllowedForProject: Effect.fn("ClientAccessStore.isOriginAllowedForProject")(
          function* (projectId, origin) {
            const record = yield* locked(load);
            return record.keys.some(
              (key) =>
                keyAccessDenial(key, "sdk", projectId) === undefined &&
                key.allowedOrigins.includes(origin),
            );
          },
        ),

        retainProjects: Effect.fn("ClientAccessStore.retainProjects")(function* (projectIds) {
          const keep = new Set(projectIds);
          const { droppedCards, emptiedKeyIds } = yield* locked(
            Effect.gen(function* () {
              const record = yield* load;
              const removedCards = record.a2aCards.filter((card) => !keep.has(card.projectId));
              let keysChanged = false;
              const emptied: string[] = [];
              const nextKeys = record.keys.map((key) => {
                if (key.scope.kind === "environment") return key;
                const remaining = key.scope.projectIds.filter((id) => keep.has(id));
                if (remaining.length === key.scope.projectIds.length) return key;
                keysChanged = true;
                if (remaining.length === 0 && key.scope.projectIds.length > 0) {
                  emptied.push(key.id);
                }
                return { ...key, scope: { kind: "projects" as const, projectIds: remaining } };
              });
              if (removedCards.length > 0 || keysChanged) {
                yield* save({
                  keys: nextKeys,
                  a2aCards: record.a2aCards.filter((card) => keep.has(card.projectId)),
                });
              }
              return {
                droppedCards: removedCards.map((card) => card.projectId),
                emptiedKeyIds: emptied,
              };
            }),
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
