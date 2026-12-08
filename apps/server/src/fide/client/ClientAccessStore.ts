import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  AuthMcpClientAccess,
  FideEnvironmentApiKeyScope,
  FideClientProjectSettings,
  FideClientThreadVisibility,
  ProjectId,
  keyScopeIncludesProject,
  keyScopeIsEmpty,
  type FideCreateEnvironmentApiKeyInput,
  type FideEnvironmentApiKey,
  type FideClientListResult,
  type FideClientProjectEntry,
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

const recordVersionV1 = 1;
const recordVersionV2 = 2;
const keyIdBytes = 8;
const secretBytes = 32;
const saltBytes = 16;

export const FIDE_ENVIRONMENT_API_KEY_PATTERN =
  /^fide_(proj|env)_([0-9a-f]{16})_([A-Za-z0-9_-]{43})$/;

export const isFideEnvironmentApiKey = (value: string): boolean =>
  FIDE_ENVIRONMENT_API_KEY_PATTERN.test(value);

export type ClientAccessRevocationEvent =
  | { readonly kind: "project-disabled"; readonly projectId: ProjectId }
  /** A2A was switched off while the project's Client API stays on; only A2A streams end. */
  | { readonly kind: "a2a-disabled"; readonly projectId: ProjectId }
  | { readonly kind: "key-revoked"; readonly keyId: string };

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

const StoredKeyV1 = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  salt: Schema.String,
  /** base64url SHA-256 of `salt || secret`; the secret itself is never written. */
  hash: Schema.String,
  createdAt: Schema.String,
});

const StoredProjectV1 = Schema.Struct({
  ...FideClientProjectSettings.fields,
  projectId: ProjectId,
  keys: Schema.Array(StoredKeyV1),
});

const RecordFileV1 = Schema.Struct({
  version: Schema.Literal(recordVersionV1),
  projects: Schema.Array(StoredProjectV1),
});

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
  scope: FideEnvironmentApiKeyScope,
  threadVisibility: FideClientThreadVisibility,
  accessLevel: AuthMcpClientAccess,
  createdAt: Schema.String,
});
type StoredKey = typeof StoredKey.Type;

const StoredProject = Schema.Struct({
  ...FideClientProjectSettings.fields,
  projectId: ProjectId,
});
type StoredProject = typeof StoredProject.Type;

const RecordFileV2 = Schema.Struct({
  version: Schema.Literal(recordVersionV2),
  projects: Schema.Array(StoredProject),
  keys: Schema.Array(StoredKey),
});

const RecordFile = Schema.Union([RecordFileV1, RecordFileV2]);
const decodeRecordFile = Schema.decodeUnknownEffect(Schema.fromJsonString(RecordFile));

interface LoadedRecord {
  readonly projects: ReadonlyArray<StoredProject>;
  readonly keys: ReadonlyArray<StoredKey>;
}

const resolvePrefixKind = (key: Pick<StoredKey, "prefixKind" | "scope">): KeyPrefixKind =>
  key.prefixKind ?? (key.scope.kind === "environment" ? "env" : "proj");

const keyPrefix = (prefixKind: KeyPrefixKind, id: string) =>
  prefixKind === "env" ? `fide_env_${id}_` : `fide_proj_${id}_`;

const toHex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

const toKey = (key: StoredKey): FideEnvironmentApiKey => ({
  id: key.id,
  name: key.name,
  prefix: keyPrefix(resolvePrefixKind(key), key.id),
  scope: key.scope,
  threadVisibility: key.threadVisibility,
  accessLevel: key.accessLevel,
  createdAt: key.createdAt,
});

const toEntry = (
  project: StoredProject,
  allKeys: ReadonlyArray<StoredKey>,
): FideClientProjectEntry => ({
  ...project,
  keys: allKeys
    .filter(
      (key) => !keyScopeIsEmpty(key.scope) && keyScopeIncludesProject(key.scope, project.projectId),
    )
    .map(toKey),
});

const keyScopesEqual = (a: FideEnvironmentApiKeyScope, b: FideEnvironmentApiKeyScope): boolean => {
  if (a.kind !== b.kind) return false;
  if (a.kind === "environment") return true;
  if (b.kind !== "projects") return false;
  return (
    a.projectIds.length === b.projectIds.length &&
    a.projectIds.every((id) => b.projectIds.includes(id))
  );
};

export class ClientAccessStore extends Context.Service<
  ClientAccessStore,
  {
    readonly list: () => Effect.Effect<FideClientListResult, ClientAccessStoreError>;
    readonly get: (
      projectId: ProjectId,
    ) => Effect.Effect<Option.Option<FideClientProjectEntry>, ClientAccessStoreError>;
    /** Replaces the project's settings; callers validate them first. */
    readonly configure: (
      input: FideClientProjectSettings & { readonly projectId: ProjectId },
    ) => Effect.Effect<FideClientProjectEntry, ClientAccessStoreError>;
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
    /** The key a presented secret belongs to, if it is valid for this enabled project. */
    readonly authenticate: (
      projectId: ProjectId,
      presented: string,
    ) => Effect.Effect<Option.Option<FideEnvironmentApiKey>, ClientAccessStoreError>;
    /** The key a presented secret belongs to (for `/mcp`), failing closed if its project set is empty. */
    readonly authenticateAny: (
      presented: string,
    ) => Effect.Effect<Option.Option<FideEnvironmentApiKey>, ClientAccessStoreError>;
    /** True only while the project is enabled and `keyId` has not been revoked and covers it. */
    readonly isKeyActive: (
      projectId: ProjectId,
      keyId: string,
    ) => Effect.Effect<boolean, ClientAccessStoreError>;
    /** True while `keyId` exists and (if project-scoped) still covers at least one project. */
    readonly isKeyActiveAny: (keyId: string) => Effect.Effect<boolean, ClientAccessStoreError>;
    /** Drops settings of deleted projects and removes deleted projects from project-scoped keys. */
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
          problem: `${file} ${detail}. Fix or delete the file; deleting it disables the Client API on every project and revokes every key.`,
        });

      const load = Effect.gen(function* (): Effect.fn.Return<LoadedRecord, ClientAccessStoreError> {
        const present = yield* fs
          .exists(file)
          .pipe(Effect.mapError((cause) => corrupt(`cannot be inspected (${cause.message})`)));
        if (!present) return { projects: [], keys: [] };
        const text = yield* fs
          .readFileString(file)
          .pipe(Effect.mapError((cause) => corrupt(`cannot be read (${cause.message})`)));
        const decoded = yield* decodeRecordFile(text).pipe(
          Effect.mapError((cause) =>
            corrupt(`is not a valid Client API record (${cause.message})`),
          ),
        );
        if (decoded.version === recordVersionV2) {
          return { projects: decoded.projects, keys: decoded.keys };
        }
        // Staged v1 -> v2 migration: existing single-project keys become project-scoped own-threads keys.
        const projects: StoredProject[] = [];
        const keys: StoredKey[] = [];
        for (const project of decoded.projects) {
          const { keys: legacyKeys, ...settings } = project;
          projects.push(settings);
          for (const key of legacyKeys) {
            keys.push({
              ...key,
              scope: { kind: "projects", projectIds: [project.projectId] },
              threadVisibility: "own-threads",
              accessLevel: project.runtimeMode,
            });
          }
        }
        return { projects, keys };
      });

      // New files are created owner-only (0o600) by writeFileStringAtomically.
      const save = (record: LoadedRecord) =>
        writeFileStringAtomically({
          filePath: file,
          contents: `${JSON.stringify({ version: recordVersionV2, projects: record.projects, keys: record.keys }, null, 2)}\n`,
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

      const replaceProject = (projects: ReadonlyArray<StoredProject>, next: StoredProject) =>
        projects.map((project) => (project.projectId === next.projectId ? next : project));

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

      return ClientAccessStore.of({
        list: Effect.fn("ClientAccessStore.list")(function* () {
          const record = yield* locked(load);
          return {
            projects: record.projects.map((project) => toEntry(project, record.keys)),
            keys: record.keys.map(toKey),
          };
        }),

        get: Effect.fn("ClientAccessStore.get")(function* (projectId) {
          const record = yield* locked(load);
          return Option.map(
            Option.fromNullishOr(
              record.projects.find((project) => project.projectId === projectId),
            ),
            (project) => toEntry(project, record.keys),
          );
        }),

        configure: Effect.fn("ClientAccessStore.configure")(function* ({ projectId, ...settings }) {
          const { entry, disabledNow, a2aDisabledNow } = yield* locked(
            Effect.gen(function* () {
              const record = yield* load;
              const existing = record.projects.find((project) => project.projectId === projectId);
              const next: StoredProject = { ...settings, projectId };
              const nextProjects =
                existing === undefined
                  ? [...record.projects, next]
                  : replaceProject(record.projects, next);
              yield* save({ projects: nextProjects, keys: record.keys });
              const disabledNow = existing?.enabled === true && !next.enabled;
              return {
                entry: toEntry(next, record.keys),
                disabledNow,
                a2aDisabledNow:
                  !disabledNow &&
                  existing?.enabled === true &&
                  existing.a2a !== undefined &&
                  next.a2a === undefined,
              };
            }),
          );
          if (disabledNow) {
            notifyRevoked({ kind: "project-disabled", projectId });
          } else if (a2aDisabledNow) {
            notifyRevoked({ kind: "a2a-disabled", projectId });
          }
          return entry;
        }),

        createKey: Effect.fn("ClientAccessStore.createKey")(function* (input) {
          const name = input.name.trim();
          const scope: FideEnvironmentApiKeyScope =
            input.scope.kind === "environment"
              ? { kind: "environment" }
              : { kind: "projects", projectIds: [...new Set(input.scope.projectIds)] };
          const id = toHex(yield* random.randomBytes(keyIdBytes));
          const prefixKind: KeyPrefixKind = scope.kind === "environment" ? "env" : "proj";
          const secret = `${keyPrefix(prefixKind, id)}${Base64Url.encode(yield* random.randomBytes(secretBytes))}`;
          const salt = yield* random.randomBytes(saltBytes);
          const stored: StoredKey = {
            id,
            name,
            salt: Base64Url.encode(salt),
            hash: yield* hashSecret(salt, secret),
            prefixKind,
            scope,
            threadVisibility: input.threadVisibility,
            accessLevel: input.accessLevel,
            createdAt: DateTime.formatIso(yield* DateTime.now),
          };
          return yield* locked(
            Effect.gen(function* () {
              const record = yield* load;
              if (record.keys.some((key) => key.name === name)) {
                return yield* new ClientAccessStoreError({
                  problem: `An Environment API key named "${name}" already exists; choose another name or revoke that key first.`,
                });
              }
              yield* save({ projects: record.projects, keys: [...record.keys, stored] });
              return { key: toKey(stored), secret };
            }),
          );
        }),

        updateKey: Effect.fn("ClientAccessStore.updateKey")(function* (input) {
          const name = input.name.trim();
          const scope: FideEnvironmentApiKeyScope =
            input.scope.kind === "environment"
              ? { kind: "environment" }
              : { kind: "projects", projectIds: [...new Set(input.scope.projectIds)] };
          const { updated, accessChanged } = yield* locked(
            Effect.gen(function* () {
              const record = yield* load;
              const existing = record.keys.find((key) => key.id === input.keyId);
              if (existing === undefined) {
                return yield* new ClientAccessStoreError({
                  problem: `Environment API key ${input.keyId} was not found; it may already be revoked.`,
                });
              }
              if (record.keys.some((key) => key.id !== input.keyId && key.name === name)) {
                return yield* new ClientAccessStoreError({
                  problem: `An Environment API key named "${name}" already exists; choose another name.`,
                });
              }
              const next: StoredKey = {
                ...existing,
                name,
                prefixKind: resolvePrefixKind(existing),
                scope,
                threadVisibility: input.threadVisibility,
                accessLevel: input.accessLevel,
              };
              const nextKeys = record.keys.map((key) => (key.id === input.keyId ? next : key));
              yield* save({ projects: record.projects, keys: nextKeys });
              const changed =
                !keyScopesEqual(existing.scope, next.scope) ||
                existing.accessLevel !== next.accessLevel ||
                existing.threadVisibility !== next.threadVisibility;
              return { updated: toKey(next), accessChanged: changed };
            }),
          );
          if (accessChanged) {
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
                projects: record.projects,
                keys: record.keys.filter((key) => key.id !== input.keyId),
              });
            }),
          );
          notifyRevoked({ kind: "key-revoked", keyId: input.keyId });
        }),

        authenticate: Effect.fn("ClientAccessStore.authenticate")(function* (projectId, presented) {
          const match = FIDE_ENVIRONMENT_API_KEY_PATTERN.exec(presented);
          if (match === null) return Option.none();
          const [, prefixKind, keyId] = match;
          const record = yield* locked(load);
          const project = record.projects.find((candidate) => candidate.projectId === projectId);
          if (project?.enabled !== true) return Option.none();
          const key = record.keys.find(
            (candidate) =>
              candidate.id === keyId &&
              resolvePrefixKind(candidate) === prefixKind &&
              !keyScopeIsEmpty(candidate.scope) &&
              keyScopeIncludesProject(candidate.scope, projectId),
          );
          if (key === undefined) return Option.none();
          return (yield* verifyKeyHash(key, presented)) ? Option.some(toKey(key)) : Option.none();
        }),

        authenticateAny: Effect.fn("ClientAccessStore.authenticateAny")(function* (presented) {
          const match = FIDE_ENVIRONMENT_API_KEY_PATTERN.exec(presented);
          if (match === null) return Option.none();
          const [, prefixKind, keyId] = match;
          const record = yield* locked(load);
          const key = record.keys.find(
            (candidate) =>
              candidate.id === keyId &&
              resolvePrefixKind(candidate) === prefixKind &&
              !keyScopeIsEmpty(candidate.scope),
          );
          if (key === undefined) return Option.none();
          return (yield* verifyKeyHash(key, presented)) ? Option.some(toKey(key)) : Option.none();
        }),

        isKeyActive: Effect.fn("ClientAccessStore.isKeyActive")(function* (projectId, keyId) {
          const record = yield* locked(load);
          const project = record.projects.find((candidate) => candidate.projectId === projectId);
          if (project?.enabled !== true) return false;
          const key = record.keys.find((candidate) => candidate.id === keyId);
          return (
            key !== undefined &&
            !keyScopeIsEmpty(key.scope) &&
            keyScopeIncludesProject(key.scope, projectId)
          );
        }),

        isKeyActiveAny: Effect.fn("ClientAccessStore.isKeyActiveAny")(function* (keyId) {
          const record = yield* locked(load);
          const key = record.keys.find((candidate) => candidate.id === keyId);
          return key !== undefined && !keyScopeIsEmpty(key.scope);
        }),

        retainProjects: Effect.fn("ClientAccessStore.retainProjects")(function* (projectIds) {
          const keep = new Set(projectIds);
          const { droppedProjects, emptiedKeyIds } = yield* locked(
            Effect.gen(function* () {
              const record = yield* load;
              const removedProjects = record.projects.filter(
                (project) => !keep.has(project.projectId),
              );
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
              if (removedProjects.length > 0 || keysChanged) {
                yield* save({
                  projects: record.projects.filter((project) => keep.has(project.projectId)),
                  keys: nextKeys,
                });
              }
              return {
                droppedProjects: removedProjects.map((project) => project.projectId),
                emptiedKeyIds: emptied,
              };
            }),
          );
          for (const projectId of droppedProjects) {
            notifyRevoked({ kind: "project-disabled", projectId });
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
