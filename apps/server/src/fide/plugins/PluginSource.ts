// @effect-diagnostics nodeBuiltinImport:off - Effect's realPath is not the kernel's; see `resolveLink`.
import * as NodeFSP from "node:fs/promises";

import type { FidePluginSource } from "@t3tools/contracts";
import { GitCommandError } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { definition as githubDefinition } from "@t3tools/source-control-github/shared/definition";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../../config.ts";
import * as SourceControlBuiltInDrivers from "../../sourceControl/builtInDrivers.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import { gitConfigEnv } from "../../vcs/VcsProcess.ts";
import {
  GITHUB_URL_EXAMPLE,
  PLUGIN_GITHUB_HOST,
  looksLikeUrl,
  parseGitHubPluginUrl,
  parseLsRemote,
  resolveTree,
  type GitHubPluginLocation,
} from "./GitHubPluginUrl.ts";
import { PluginManifestError, readPluginFolder, type PluginDefinition } from "./PluginManifest.ts";
import {
  PluginRecord,
  PluginRecordError,
  checkoutOf,
  hashPluginFolder,
  managedFolderProblem,
  pluginSourcesDir,
  type PluginError,
} from "./PluginRecord.ts";

/** How long a fetched plugin waits for the user to install or cancel it. */
export const STAGED_PLUGIN_TTL = Duration.minutes(15);
const SWEEP_INTERVAL = Duration.minutes(1);
/** Fetched checkouts waiting for review at once, so abandoned ones cannot fill the disk. */
const MAX_STAGED_PLUGINS = 8;
const FETCH_TIMEOUT_MS = 120_000;
const LS_REMOTE_MAX_OUTPUT_BYTES = 16_000_000;
export const MAX_PLUGIN_FILES = 500;
export const MAX_PLUGIN_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_PLUGIN_TOTAL_BYTES = 25 * 1024 * 1024;

export interface PluginFetchLimitConfig {
  readonly maxFiles: number;
  readonly maxFileBytes: number;
  readonly maxTotalBytes: number;
}

/** GitHub checkout file/size caps; tests can lower these without writing large fixtures. */
export const PluginFetchLimits = Context.Reference<PluginFetchLimitConfig>(
  "t3/fide/plugins/PluginFetchLimits",
  {
    defaultValue: () => ({
      maxFiles: MAX_PLUGIN_FILES,
      maxFileBytes: MAX_PLUGIN_FILE_BYTES,
      maxTotalBytes: MAX_PLUGIN_TOTAL_BYTES,
    }),
  },
);

const formatBytes = (bytes: number) =>
  bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(bytes % (1024 * 1024) === 0 ? 0 : 1)} MB` : `${bytes} bytes`;

/** Where a repository is fetched from. Tests point it at a local bare repository. */
export const PluginRemoteUrl = Context.Reference<(repository: string) => string>(
  "t3/fide/plugins/PluginRemoteUrl",
  { defaultValue: () => (repository) => `https://${PLUGIN_GITHUB_HOST}/${repository}.git` },
);

const isManifestError = Schema.is(PluginManifestError);

export interface PreparedPlugin {
  readonly definition: PluginDefinition;
  /** What `install` takes: a folder the user named, or a checkout awaiting review. */
  readonly install: { readonly root: string } | { readonly staged: string };
  readonly source?: FidePluginSource;
  /** Canonical `sha256:<hex>` digest of the prepared plugin folder. */
  readonly digest: string;
}

export interface StagedPlugin {
  readonly root: string;
  readonly source: FidePluginSource;
  readonly digest: string;
}

const goneProblem =
  "That fetched plugin is no longer available because it was cancelled or timed out. Start the install again.";

export class PluginSource extends Context.Service<
  PluginSource,
  {
    /**
     * Reads a plugin from an absolute folder path, or fetches it from a GitHub folder URL into a
     * checkout that stays until `withStaged` consumes it, `discard` removes it, or it expires.
     */
    readonly prepare: (source: string) => Effect.Effect<PreparedPlugin, PluginError>;
    /** Removes a fetched checkout that was not installed; unknown or expired ids are fine. */
    readonly discard: (staged: string) => Effect.Effect<void, PluginRecordError>;
    /**
     * Runs `use` on a fetched checkout while nothing can expire it. The checkout is kept when
     * `use` fails, so the user can retry, and belongs to the plugin record when it succeeds.
     */
    readonly withStaged: <A, E, R>(
      staged: string,
      use: (plugin: StagedPlugin) => Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E | PluginRecordError, R>;
  }
>()("t3/fide/plugins/PluginSource") {
  static readonly layer = Layer.effect(
    PluginSource,
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const io = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
      const git = yield* GitVcsDriver.GitVcsDriver;
      const drivers = yield* SourceControlBuiltInDrivers.SourceControlDrivers;
      const record = yield* PluginRecord;
      const random = yield* SecureRandom.SecureRandom;
      const remoteUrl = yield* PluginRemoteUrl;
      const hostEnv = yield* HostProcess.Environment;
      const platform = yield* HostProcess.Platform;
      const sourcesDir = pluginSourcesDir(config.stateDir, path);
      const lock = yield* Semaphore.make(1);
      const staged = new Map<
        string,
        { readonly dir: string; readonly plugin: StagedPlugin; readonly expiresAt: number }
      >();
      // Downloads in progress, which count against the cap before they are staged.
      let fetching = 0;

      const problem = (text: string) => new PluginRecordError({ problem: text });

      const removeDir = (dir: string) =>
        fs
          .remove(dir, { recursive: true, force: true })
          .pipe(
            Effect.mapError((cause) =>
              problem(
                `Could not delete ${dir} (${cause.message}); delete the folder yourself or fix its permissions.`,
              ),
            ),
          );

      // Callers hold `lock`.
      const dropExpired = Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        for (const [id, entry] of staged) {
          if (entry.expiresAt > now) continue;
          staged.delete(id);
          yield* removeDir(entry.dir);
        }
      });

      // The timer ticks forever, so a tick with nothing staged must not take the lock.
      const sweep = Effect.suspend(() =>
        staged.size === 0 ? Effect.void : lock.withPermits(1)(dropExpired),
      ).pipe(
        Effect.catch((error) =>
          Effect.logWarning(`Could not remove an expired plugin download: ${error.message}`),
        ),
      );

      // Nothing from a previous run is waiting for review, and only the record keeps a checkout.
      // Any record rooted here keeps its checkout, whether or not it has a `source`.
      yield* Effect.gen(function* () {
        const kept = new Set(
          (yield* record.list()).flatMap((plugin) => {
            const dir = checkoutOf(sourcesDir, plugin.root, path);
            return dir === undefined ? [] : [dir];
          }),
        );
        const present = yield* fs.exists(sourcesDir);
        if (!present) return;
        for (const name of yield* fs.readDirectory(sourcesDir)) {
          const dir = path.join(sourcesDir, name);
          if (!kept.has(dir)) yield* removeDir(dir);
        }
      }).pipe(
        Effect.catch((error) =>
          Effect.logWarning(
            `Could not clean up earlier plugin downloads in ${sourcesDir}: ${error.message}`,
          ),
        ),
      );
      yield* Effect.forkScoped(Effect.repeat(sweep, Schedule.spaced(SWEEP_INTERVAL)));

      // Undefined when the environment has no GitHub sign-in at all: a public repository is read
      // anonymously. A credential that exists but cannot be used is an error, never a downgrade.
      const authorizationHeader = Effect.fn("PluginSource.authorizationHeader")(function* (
        repository: string,
      ) {
        const forge = drivers.find(({ driver }) => driver.kind === githubDefinition.kind)?.instance;
        if (forge?.gitAuthorizationHeader === undefined) {
          return yield* problem(
            `This server cannot read ${repository}: its GitHub support provides no git credential.`,
          );
        }
        return yield* forge.gitAuthorizationHeader(PLUGIN_GITHUB_HOST, repository).pipe(
          Effect.map((header): Redacted.Redacted<string> | undefined => header),
          Effect.catch((error) =>
            error.reason === "missing"
              ? Effect.undefined
              : Effect.fail(
                  problem(
                    `Cannot read ${repository} on GitHub: ${error.detail} Or add a token in Settings → Source control & issues.`,
                  ),
                ),
          ),
        );
      });

      // The credential reaches git only as config in its environment: not argv, not a URL, not a
      // file in the checkout. Credential helpers are turned off so this is the one credential tried.
      // The checkout is the repository's content, so the rest keeps the host's git configuration
      // from running hooks, filters, or fsck-less transfers on it.
      const gitEnv = (
        remote: string,
        header: Redacted.Redacted<string> | undefined,
      ): NodeJS.ProcessEnv => {
        const env: NodeJS.ProcessEnv = {
          GIT_TERMINAL_PROMPT: "0",
          GCM_INTERACTIVE: "never",
          GIT_ASKPASS: "",
          SSH_ASKPASS: "",
          SSH_ASKPASS_REQUIRE: "never",
          GIT_LFS_SKIP_SMUDGE: "1",
        };
        const settings: ReadonlyArray<readonly [key: string, value: string]> = [
          ...(header === undefined
            ? []
            : ([[`http.${remote}.extraheader`, Redacted.value(header)]] as const)),
          ["credential.helper", ""],
          ["core.hooksPath", platform === "win32" ? "NUL" : "/dev/null"],
          // The sparse patterns written below are not cone patterns.
          ["core.sparseCheckoutCone", "false"],
          ["fetch.fsckObjects", "true"],
        ];
        for (const [key, value] of settings) {
          Object.assign(env, gitConfigEnv({ ...hostEnv, ...env }, key, value, platform));
        }
        return env;
      };

      const accessProblem = (repository: string, anonymous: boolean) =>
        problem(
          anonymous
            ? `GitHub did not let this environment read ${repository}: it is private or does not exist, and this environment has no GitHub sign-in. Check the owner and name. For a private repository, run \`gh auth login\` on this environment, or add a token in Settings → Source control & issues.`
            : `GitHub did not let this environment read ${repository}. Check the owner and name. For a private repository, sign in with an account that can see it: run \`gh auth login\` on this environment, or add a token in Settings → Source control & issues.`,
        );

      const readFailure =
        (repository: string, what: string, anonymous: boolean) =>
        (error: GitCommandError): PluginRecordError =>
          error.reason === "authentication_failed" || error.reason === "remote_unreachable"
            ? accessProblem(repository, anonymous)
            : problem(
                `Could not ${what} from ${repository} on GitHub (${error.detail}). Check that this environment can reach ${PLUGIN_GITHUB_HOST}, then try again.`,
              );

      const readFolder = (root: string) => readPluginFolder(root).pipe(Effect.provide(io));

      const prepareFolder = Effect.fn("PluginSource.prepareFolder")(function* (folder: string) {
        const root = path.resolve(folder);
        const managed = managedFolderProblem(sourcesDir, root, path);
        if (managed !== undefined) return yield* problem(managed);
        const definition = yield* readFolder(root);
        const digest = yield* hashPluginFolder(root).pipe(Effect.provide(io));
        return { definition, install: { root }, digest } satisfies PreparedPlugin;
      });

      const within = (root: string, target: string) =>
        target === root || target.startsWith(`${root}${path.sep}`);

      // Effect's `FileSystem.realPath` is Node's JavaScript `realpath`, which folds the `..` in a
      // link's text lexically: with `e -> .` and `esc -> e/../..` it resolves `esc` inside the
      // folder where the kernel resolves it outside. Only the native call agrees with what a read
      // of the file would open.
      const resolveLink = (file: string) =>
        Effect.tryPromise({
          try: () => NodeFSP.realpath(file),
          catch: (cause) => (cause as NodeJS.ErrnoException).code ?? "an unknown error",
        });

      // The checkout is the repository's content, so none of it may lead outside the plugin folder.
      // Links can chain through each other, so each is judged by where the filesystem resolves it.
      const checkFolder = Effect.fn("PluginSource.checkFolder")(function* (
        dir: string,
        folder: string,
        label: string,
      ) {
        const relative = (file: string) =>
          `${label}/${path.relative(dir, file)}`.replace(/\/$/, "");
        const info = (file: string) =>
          fs
            .lstat(file)
            .pipe(
              Effect.mapError(() =>
                problem(`${relative(file)} was not found; check the folder in the URL.`),
              ),
            );
        let walked = dir;
        for (const segment of path.relative(dir, folder).split(path.sep)) {
          if (segment === "") continue;
          walked = path.join(walked, segment);
          const entry = yield* info(walked);
          if (entry.type !== "Directory") {
            return yield* problem(
              `${relative(walked)} is ${entry.type === "SymbolicLink" ? "a symbolic link" : "not a folder"}; use the URL of the plugin's folder.`,
            );
          }
        }
        const resolvedFolder = yield* resolveLink(folder).pipe(
          Effect.mapError((code) => problem(`${relative(folder)} cannot be read (${code}).`)),
        );
        const limits = yield* PluginFetchLimits;
        let fileCount = 0;
        let totalBytes = 0;
        const walk = Effect.fn("PluginSource.checkFolder.walk")(function* (
          directory: string,
        ): Effect.fn.Return<void, PluginRecordError> {
          const names = yield* fs
            .readDirectory(directory)
            .pipe(
              Effect.mapError((cause) =>
                problem(`${relative(directory)} cannot be read (${cause.message}).`),
              ),
            );
          for (const name of names) {
            if (directory === dir && name === ".git") continue;
            const file = path.join(directory, name);
            const entry = yield* info(file);
            if (entry.type === "SymbolicLink") {
              const target = yield* fs
                .readLink(file)
                .pipe(
                  Effect.mapError((cause) =>
                    problem(`${relative(file)} cannot be read (${cause.message}).`),
                  ),
                );
              // A link that loops, dangles, or points at what the checkout does not contain
              // fails here too: none of them lead to a file inside the plugin folder.
              const resolved = yield* Effect.result(resolveLink(file));
              if (Result.isFailure(resolved)) {
                return yield* problem(
                  `${relative(file)} is a symbolic link to "${target}" that cannot be followed (${resolved.failure}). Remove the link from the plugin.`,
                );
              }
              if (!within(resolvedFolder, resolved.success)) {
                return yield* problem(
                  `${relative(file)} is a symbolic link to "${target}", outside the plugin folder. Remove the link from the plugin.`,
                );
              }
            } else if (entry.type === "Directory") {
              yield* walk(file);
            } else if (entry.type === "File") {
              fileCount += 1;
              if (fileCount > limits.maxFiles) {
                return yield* problem(
                  `${label} has more than ${limits.maxFiles} files, which exceeds Fide's GitHub plugin fetch limit. Narrow the URL to the plugin subfolder, or install from a local clone.`,
                );
              }
              const size = Number(entry.size);
              if (size > limits.maxFileBytes) {
                return yield* problem(
                  `${relative(file)} is larger than ${formatBytes(limits.maxFileBytes)}, which exceeds Fide's GitHub plugin file size limit. Remove the large file or install from a local clone.`,
                );
              }
              totalBytes += size;
              if (totalBytes > limits.maxTotalBytes) {
                return yield* problem(
                  `${label} is larger than ${formatBytes(limits.maxTotalBytes)}, which exceeds Fide's GitHub plugin size limit. Narrow the URL to the plugin subfolder, or install from a local clone.`,
                );
              }
            }
          }
        });
        yield* walk(folder);
      });

      const fetchPlugin = Effect.fn("PluginSource.fetchPlugin")(function* (
        location: GitHubPluginLocation,
        dir: string,
      ) {
        const { repository } = location;
        const remote = remoteUrl(repository);
        const header = yield* authorizationHeader(repository);
        const anonymous = header === undefined;
        const env = gitEnv(remote, header);
        const run = (
          args: ReadonlyArray<string>,
          options?: { readonly timeoutMs?: number; readonly maxOutputBytes?: number },
        ) =>
          git.execute({
            operation: `PluginSource.${args[0]}`,
            cwd: dir,
            args,
            env,
            timeoutMs: options?.timeoutMs ?? 30_000,
            ...(options?.maxOutputBytes === undefined
              ? {}
              : { maxOutputBytes: options.maxOutputBytes }),
          });

        // A `url.<base>.insteadOf` rule would send git somewhere the checks and the credential
        // above did not expect. It is not echoed: the rewritten URL can carry a password.
        const effective = yield* run(["ls-remote", "--get-url", remote]).pipe(
          Effect.mapError(readFailure(repository, "read the git configuration", anonymous)),
        );
        if (effective.stdout.trim() !== remote) {
          return yield* problem(
            `Git on this environment rewrites the URL of ${repository} (a url.<base>.insteadOf setting in its git configuration), so Fide cannot fetch it. Remove that rewrite, or clone the repository yourself and install the plugin from its folder path.`,
          );
        }

        const listing = yield* run(
          ["ls-remote", "--symref", remote, "HEAD", "refs/heads/*", "refs/tags/*"],
          { maxOutputBytes: LS_REMOTE_MAX_OUTPUT_BYTES },
        ).pipe(Effect.mapError(readFailure(repository, "list the branches", anonymous)));
        const refs = parseLsRemote(listing.stdout);
        const target =
          location.tree.length === 0
            ? refs.defaultBranch === null
              ? Result.fail(
                  `${repository} has no default branch to read; give a branch in the URL.`,
                )
              : Result.succeed({ kind: "branch" as const, name: refs.defaultBranch, path: "" })
            : resolveTree(location.tree, refs);
        if (Result.isFailure(target)) return yield* problem(`${repository}: ${target.failure}`);
        const { kind, name, path: folderPath } = target.success;
        const fetchRef =
          kind === "branch" ? `refs/heads/${name}` : kind === "tag" ? `refs/tags/${name}` : name;

        yield* run(["init", "--quiet"]).pipe(
          Effect.mapError(readFailure(repository, "prepare", anonymous)),
        );
        yield* run(["remote", "add", "origin", remote]).pipe(
          Effect.mapError(readFailure(repository, "prepare", anonymous)),
        );
        if (folderPath !== "") {
          // Non-cone patterns keep out the repository root's own files, which cone mode adds.
          const pattern = `/${folderPath.replace(/[\\*?[]/g, "\\$&")}/\n`;
          yield* run(["config", "core.sparseCheckout", "true"]).pipe(
            Effect.mapError(readFailure(repository, "prepare", anonymous)),
          );
          const info = path.join(dir, ".git", "info");
          yield* fs.makeDirectory(info, { recursive: true }).pipe(
            Effect.andThen(fs.writeFileString(path.join(info, "sparse-checkout"), pattern)),
            Effect.mapError((cause) =>
              problem(`Could not prepare the checkout at ${dir} (${cause.message}).`),
            ),
          );
        }
        yield* run(
          [
            "fetch",
            "--quiet",
            "--depth",
            "1",
            "--filter=blob:none",
            "--no-tags",
            "origin",
            fetchRef,
          ],
          { timeoutMs: FETCH_TIMEOUT_MS },
        ).pipe(
          Effect.mapError((error) =>
            kind === "commit"
              ? problem(
                  `Could not fetch commit ${name} of ${repository}. Check that the commit exists on GitHub and that this environment can reach ${PLUGIN_GITHUB_HOST}.`,
                )
              : readFailure(repository, `fetch ${name}`, anonymous)(error),
          ),
        );
        const commit = (yield* run(["rev-parse", "--verify", "FETCH_HEAD^{commit}"]).pipe(
          Effect.mapError(readFailure(repository, `read ${name}`, anonymous)),
        )).stdout.trim();
        if (!/^[0-9a-f]{40,64}$/.test(commit)) {
          return yield* problem(`Git did not report a commit for ${name} of ${repository}.`);
        }
        const label = `${repository}@${commit.slice(0, 7)}`;
        const treeEntries = yield* run(
          folderPath === "" ? ["ls-tree", "-r", commit] : ["ls-tree", "-r", commit, "--", folderPath],
          { maxOutputBytes: LS_REMOTE_MAX_OUTPUT_BYTES },
        ).pipe(Effect.mapError(readFailure(repository, `inspect ${name}`, anonymous)));
        for (const line of treeEntries.stdout.split("\n")) {
          if (!line.startsWith("160000 ")) continue;
          const tab = line.indexOf("\t");
          const entryPath = tab === -1 ? folderPath : line.slice(tab + 1).trim();
          return yield* problem(
            `${label}/${entryPath} is a git submodule, which Fide does not check out. Remove the submodule or install from a local clone.`,
          );
        }
        yield* run(["checkout", "--quiet", "--detach", commit], {
          timeoutMs: FETCH_TIMEOUT_MS,
        }).pipe(Effect.mapError(readFailure(repository, `check out ${name}`, anonymous)));

        const folder = folderPath === "" ? dir : path.join(dir, ...folderPath.split("/"));
        // Messages name the checkout's temporary location; show where the plugin lives instead.
        const here = (text: string) =>
          text.replaceAll(folder, `${label}/${folderPath}`).replaceAll(dir, label);
        yield* checkFolder(dir, folder, label);
        const definition = yield* readFolder(folder).pipe(
          Effect.mapError((error) =>
            isManifestError(error)
              ? new PluginManifestError({ file: here(error.file), problem: here(error.problem) })
              : error,
          ),
        );
        const digest = yield* hashPluginFolder(folder).pipe(Effect.provide(io));
        const source: FidePluginSource = {
          kind: "github",
          repository,
          ref: name,
          commit,
          path: folderPath,
        };
        return { definition, root: folder, source, digest };
      });

      const prepareGitHub = Effect.fn("PluginSource.prepareGitHub")(function* (
        location: GitHubPluginLocation,
      ) {
        const id = yield* random.uuidV4();
        const dir = path.join(sourcesDir, id);
        let counted = false;
        // Everything from taking a slot to staging the checkout is one cleanup scope, so an
        // interrupt or failure anywhere in it leaves neither a folder nor a staged entry.
        return yield* Effect.gen(function* () {
          yield* lock.withPermits(1)(
            Effect.suspend(() => {
              if (staged.size + fetching >= MAX_STAGED_PLUGINS) {
                return Effect.fail(
                  problem(
                    `${MAX_STAGED_PLUGINS} fetched plugins are already waiting to be installed or cancelled. Finish or cancel one, then try again.`,
                  ),
                );
              }
              fetching++;
              counted = true;
              return Effect.void;
            }),
          );
          yield* fs
            .makeDirectory(dir, { recursive: true })
            .pipe(
              Effect.mapError((cause) =>
                problem(
                  `Could not create ${dir} (${cause.message}); check that the folder is writable.`,
                ),
              ),
            );
          const fetched = yield* fetchPlugin(location, dir);
          const expiresAt = (yield* Clock.currentTimeMillis) + Duration.toMillis(STAGED_PLUGIN_TTL);
          yield* lock.withPermits(1)(
            Effect.sync(() => {
              fetching--;
              counted = false;
              staged.set(id, {
                dir,
                plugin: { root: fetched.root, source: fetched.source, digest: fetched.digest },
                expiresAt,
              });
            }),
          );
          return {
            definition: fetched.definition,
            install: { staged: id },
            source: fetched.source,
            digest: fetched.digest,
          } satisfies PreparedPlugin;
        }).pipe(
          Effect.onError(() =>
            Effect.sync(() => {
              if (!staged.delete(id) && counted) fetching--;
              counted = false;
            }).pipe(
              Effect.andThen(removeDir(dir)),
              Effect.catch((error) =>
                Effect.logWarning(`Could not remove a failed plugin download: ${error.message}`),
              ),
            ),
          ),
        );
      });

      return PluginSource.of({
        prepare: Effect.fn("PluginSource.prepare")(function* (input) {
          yield* sweep;
          const text = input.trim();
          if (path.isAbsolute(text)) return yield* prepareFolder(text);
          if (looksLikeUrl(text)) {
            const location = parseGitHubPluginUrl(text);
            if (Result.isFailure(location)) return yield* problem(location.failure);
            return yield* prepareGitHub(location.success);
          }
          return yield* problem(
            `"${text}" is neither an absolute folder path nor a GitHub URL. Enter a path like /home/you/plugins/name, or a URL like ${GITHUB_URL_EXAMPLE}.`,
          );
        }),

        discard: Effect.fn("PluginSource.discard")(function* (id) {
          yield* lock.withPermits(1)(
            Effect.gen(function* () {
              const entry = staged.get(id);
              if (entry === undefined) return;
              staged.delete(id);
              yield* removeDir(entry.dir);
            }),
          );
        }),

        withStaged: Effect.fn("PluginSource.withStaged")(function* <A, E, R>(
          id: string,
          use: (plugin: StagedPlugin) => Effect.Effect<A, E, R>,
        ) {
          return yield* lock.withPermits(1)(
            Effect.gen(function* () {
              yield* dropExpired;
              const entry = staged.get(id);
              if (entry === undefined) return yield* problem(goneProblem);
              const result = yield* use(entry.plugin);
              staged.delete(id);
              return result;
            }),
          );
        }),
      });
    }),
  );
}
