import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  FideClientProjectSettings,
  ProjectId,
  type FideClientKey,
  type FideClientProjectEntry,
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

const recordVersion = 1;
const keyIdBytes = 8;
const secretBytes = 32;
const saltBytes = 16;
const keyPattern = /^fide_proj_([0-9a-f]{16})_([A-Za-z0-9_-]{43})$/;

export type ClientAccessRevocationEvent =
  | { readonly kind: "project-disabled"; readonly projectId: ProjectId }
  /** A2A was switched off while the project's Client API stays on; only A2A streams end. */
  | { readonly kind: "a2a-disabled"; readonly projectId: ProjectId }
  | { readonly kind: "key-revoked"; readonly projectId: ProjectId; readonly keyId: string };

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
  createdAt: Schema.String,
});
type StoredKey = typeof StoredKey.Type;

const StoredProject = Schema.Struct({
  ...FideClientProjectSettings.fields,
  projectId: ProjectId,
  keys: Schema.Array(StoredKey),
});
type StoredProject = typeof StoredProject.Type;

const RecordFile = Schema.Struct({
  version: Schema.Literal(recordVersion),
  projects: Schema.Array(StoredProject),
});
const decodeRecordFile = Schema.decodeUnknownEffect(Schema.fromJsonString(RecordFile));

const keyPrefix = (id: string) => `fide_proj_${id}_`;
const toHex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

const toKey = (key: StoredKey): FideClientKey => ({
  id: key.id,
  name: key.name,
  prefix: keyPrefix(key.id),
  createdAt: key.createdAt,
});

const toEntry = ({ keys, ...settings }: StoredProject): FideClientProjectEntry => ({
  ...settings,
  keys: keys.map(toKey),
});

export class ClientAccessStore extends Context.Service<
  ClientAccessStore,
  {
    readonly list: () => Effect.Effect<
      ReadonlyArray<FideClientProjectEntry>,
      ClientAccessStoreError
    >;
    readonly get: (
      projectId: ProjectId,
    ) => Effect.Effect<Option.Option<FideClientProjectEntry>, ClientAccessStoreError>;
    /** Replaces the project's settings, keeping its keys; callers validate them first. */
    readonly configure: (
      input: FideClientProjectSettings & { readonly projectId: ProjectId },
    ) => Effect.Effect<FideClientProjectEntry, ClientAccessStoreError>;
    /** The only time the raw key exists; it is not stored and cannot be read back. */
    readonly createKey: (input: {
      readonly projectId: ProjectId;
      readonly name: string;
    }) => Effect.Effect<
      { readonly key: FideClientKey; readonly secret: string },
      ClientAccessStoreError
    >;
    readonly revokeKey: (input: {
      readonly projectId: ProjectId;
      readonly keyId: string;
    }) => Effect.Effect<void, ClientAccessStoreError>;
    /** The key a presented secret belongs to, if it is one of this enabled project's keys. */
    readonly authenticate: (
      projectId: ProjectId,
      presented: string,
    ) => Effect.Effect<Option.Option<FideClientKey>, ClientAccessStoreError>;
    /** True only while the project is enabled and `keyId` has not been revoked. */
    readonly isKeyActive: (
      projectId: ProjectId,
      keyId: string,
    ) => Effect.Effect<boolean, ClientAccessStoreError>;
    /** Drops the settings and keys of projects not in `projectIds`, such as deleted ones. */
    readonly retainProjects: (
      projectIds: ReadonlyArray<ProjectId>,
    ) => Effect.Effect<void, ClientAccessStoreError>;
    /** Subscribe to immediate revocation/disable events so active SSE streams can terminate. */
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

      const load = Effect.gen(function* () {
        const present = yield* fs
          .exists(file)
          .pipe(Effect.mapError((cause) => corrupt(`cannot be inspected (${cause.message})`)));
        if (!present) return [] as ReadonlyArray<StoredProject>;
        const text = yield* fs
          .readFileString(file)
          .pipe(Effect.mapError((cause) => corrupt(`cannot be read (${cause.message})`)));
        const decoded = yield* decodeRecordFile(text).pipe(
          Effect.mapError((cause) =>
            corrupt(`is not a valid Client API record (${cause.message})`),
          ),
        );
        return decoded.projects;
      });

      // New files are created owner-only (0o600) by writeFileStringAtomically.
      const save = (projects: ReadonlyArray<StoredProject>) =>
        writeFileStringAtomically({
          filePath: file,
          contents: `${JSON.stringify({ version: recordVersion, projects }, null, 2)}\n`,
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

      const find = (projects: ReadonlyArray<StoredProject>, projectId: ProjectId) => {
        const stored = projects.find((project) => project.projectId === projectId);
        return stored === undefined
          ? Effect.fail(
              new ClientAccessStoreError({
                problem: `Client API is not set up on project ${projectId}; configure it before creating keys.`,
              }),
            )
          : Effect.succeed(stored);
      };

      const replace = (projects: ReadonlyArray<StoredProject>, next: StoredProject) =>
        projects.map((project) => (project.projectId === next.projectId ? next : project));

      const hashSecret = (salt: Uint8Array, secret: string) => {
        const secretBytesUtf8 = new TextEncoder().encode(secret);
        const data = new Uint8Array(salt.length + secretBytesUtf8.length);
        data.set(salt);
        data.set(secretBytesUtf8, salt.length);
        return digest.digest(Digest.sha256, data).pipe(Effect.map(Base64Url.encode));
      };

      return ClientAccessStore.of({
        list: Effect.fn("ClientAccessStore.list")(function* () {
          return (yield* locked(load)).map(toEntry);
        }),

        get: Effect.fn("ClientAccessStore.get")(function* (projectId) {
          const projects = yield* locked(load);
          return Option.map(
            Option.fromNullishOr(projects.find((project) => project.projectId === projectId)),
            toEntry,
          );
        }),

        configure: Effect.fn("ClientAccessStore.configure")(function* ({ projectId, ...settings }) {
          const { entry, disabledNow, a2aDisabledNow } = yield* locked(
            Effect.gen(function* () {
              const projects = yield* load;
              const existing = projects.find((project) => project.projectId === projectId);
              const next: StoredProject = { ...settings, projectId, keys: existing?.keys ?? [] };
              yield* save(existing === undefined ? [...projects, next] : replace(projects, next));
              const disabledNow = existing?.enabled === true && !next.enabled;
              return {
                entry: toEntry(next),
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
          const id = toHex(yield* random.randomBytes(keyIdBytes));
          const secret = `${keyPrefix(id)}${Base64Url.encode(yield* random.randomBytes(secretBytes))}`;
          const salt = yield* random.randomBytes(saltBytes);
          const stored: StoredKey = {
            id,
            name,
            salt: Base64Url.encode(salt),
            hash: yield* hashSecret(salt, secret),
            createdAt: DateTime.formatIso(yield* DateTime.now),
          };
          return yield* locked(
            Effect.gen(function* () {
              const projects = yield* load;
              const project = yield* find(projects, input.projectId);
              if (project.keys.some((key) => key.name === name)) {
                return yield* new ClientAccessStoreError({
                  problem: `Project ${input.projectId} already has a Client API key named "${name}"; choose another name or revoke that key first.`,
                });
              }
              yield* save(replace(projects, { ...project, keys: [...project.keys, stored] }));
              return { key: toKey(stored), secret };
            }),
          );
        }),

        revokeKey: Effect.fn("ClientAccessStore.revokeKey")(function* (input) {
          yield* locked(
            Effect.gen(function* () {
              const projects = yield* load;
              const project = yield* find(projects, input.projectId);
              if (!project.keys.some((key) => key.id === input.keyId)) {
                return yield* new ClientAccessStoreError({
                  problem: `Project ${input.projectId} has no Client API key ${input.keyId}; it may already be revoked.`,
                });
              }
              yield* save(
                replace(projects, {
                  ...project,
                  keys: project.keys.filter((key) => key.id !== input.keyId),
                }),
              );
            }),
          );
          notifyRevoked({ kind: "key-revoked", projectId: input.projectId, keyId: input.keyId });
        }),

        authenticate: Effect.fn("ClientAccessStore.authenticate")(function* (projectId, presented) {
          const match = keyPattern.exec(presented);
          if (match === null) return Option.none();
          const projects = yield* locked(load);
          const project = projects.find((candidate) => candidate.projectId === projectId);
          const key =
            project?.enabled === true
              ? project.keys.find((candidate) => candidate.id === match[1])
              : undefined;
          if (key === undefined) return Option.none();
          const salt = Base64Url.decode(key.salt);
          if (Result.isFailure(salt)) {
            return yield* corrupt(`has an unreadable salt on key ${key.id}`);
          }
          const hash = yield* hashSecret(salt.success, presented);
          return timingSafeEqualBase64Url(hash, key.hash) ? Option.some(toKey(key)) : Option.none();
        }),

        isKeyActive: Effect.fn("ClientAccessStore.isKeyActive")(function* (projectId, keyId) {
          const projects = yield* locked(load);
          const project = projects.find((candidate) => candidate.projectId === projectId);
          if (project?.enabled !== true) return false;
          return project.keys.some((candidate) => candidate.id === keyId);
        }),

        retainProjects: Effect.fn("ClientAccessStore.retainProjects")(function* (projectIds) {
          const keep = new Set(projectIds);
          const dropped = yield* locked(
            Effect.gen(function* () {
              const projects = yield* load;
              const removed = projects.filter((project) => !keep.has(project.projectId));
              if (removed.length > 0) {
                yield* save(projects.filter((project) => keep.has(project.projectId)));
              }
              return removed.map((project) => project.projectId);
            }),
          );
          for (const projectId of dropped) {
            notifyRevoked({ kind: "project-disabled", projectId });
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
