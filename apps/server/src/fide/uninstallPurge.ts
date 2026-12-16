import * as Console from "effect/Console";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { Flag, Prompt } from "effect/cli";

import { CliUninstallError } from "../cli/uninstall.ts";

export const purgeFlag = Flag.Boolean("purge").pipe(
  Flag.withDescription(
    "Also delete this T3 home: projects, threads, settings, sign-ins, caches, and the worktrees kept in it.",
  ),
  Flag.withDefault(false),
);

/** Whether `t3 uninstall` was run with `--purge`. */
export class UninstallPurgeRequested extends Context.Service<UninstallPurgeRequested, boolean>()(
  "t3/fide/uninstallPurge/UninstallPurgeRequested",
) {}

/**
 * The real path of `target`, or of its nearest existing ancestor with the missing tail
 * re-attached, so a symlinked parent cannot hide where a path really lives.
 */
const canonicalPath = Effect.fn("fide.uninstall.canonical_path")(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  target: string,
) {
  const tail: Array<string> = [];
  let current = path.resolve(target);
  for (;;) {
    const real = yield* fs.realPath(current).pipe(Effect.option);
    if (real._tag === "Some") return path.join(real.value, ...tail.toReversed());
    const parent = path.dirname(current);
    if (parent === current) return path.join(current, ...tail.toReversed());
    tail.push(path.basename(current));
    current = parent;
  }
});

/** A purge deletes the whole home, so refuse a home that is, or holds, the user's home or the root. */
const assertPurgeableHome = Effect.fn("fide.uninstall.assert_purgeable")(function* (input: {
  readonly baseDir: string;
  readonly platform: NodeJS.Platform;
  readonly environment: Readonly<Record<string, string | undefined>>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (input.platform === "win32") {
    return yield* new CliUninstallError({
      reason:
        "--purge is not supported on Windows. Delete the Fide home yourself after uninstalling.",
    });
  }
  const userHome = input.environment.HOME?.trim();
  if (userHome === undefined || userHome === "") {
    return yield* new CliUninstallError({
      reason: "--purge needs $HOME set to confirm it is not deleting your home folder.",
    });
  }
  const baseDir = yield* canonicalPath(fs, path, input.baseDir);
  const home = yield* canonicalPath(fs, path, userHome);
  const holdsUserHome = home === baseDir || home.startsWith(baseDir + path.sep);
  if (baseDir === path.parse(baseDir).root || holdsUserHome) {
    return yield* new CliUninstallError({
      reason: `Refusing to purge ${baseDir}: it is, or contains, your home folder.`,
    });
  }
});

/**
 * Fide's purge step of `t3 uninstall`: whether the whole home goes too, either from `--purge` or
 * from a second prompt after the uninstall is confirmed. Every path that purges passes
 * `assertPurgeableHome` first.
 */
export const prepareUninstallPurge = Effect.fn("fide.uninstall.prepare_purge")(function* (input: {
  readonly baseDir: string;
  readonly userdataDir: string;
  readonly platform: NodeJS.Platform;
  readonly environment: Readonly<Record<string, string | undefined>>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const requested = yield* UninstallPurgeRequested;
  const homeExists = yield* fs.exists(input.baseDir).pipe(Effect.orElseSucceed(() => false));
  if (requested) yield* assertPurgeableHome(input);
  const planned = requested && homeExists;
  let purge = planned;
  return {
    planned,
    describe: planned
      ? Console.log(
          `  ${input.baseDir}, with your projects, threads, settings, sign-ins, and the worktrees kept in it`,
        )
      : Console.log(
          `Your projects, threads, and settings under ${input.userdataDir} are kept. Rerun with --purge to delete them too.`,
        ),
    /** Asks after the uninstall itself is confirmed interactively. */
    confirm: Effect.gen(function* () {
      if (purge || !homeExists || input.platform === "win32") return;
      purge = yield* Prompt.run(
        Prompt.Confirm({
          message: `Also delete everything in ${input.baseDir}, including your projects, threads, and settings?`,
          initial: false,
        }),
      ).pipe(Effect.catchTags({ QuitError: () => Effect.succeed(false) }));
      if (purge) yield* assertPurgeableHome(input);
    }),
    remove: Effect.gen(function* () {
      if (!purge) return;
      yield* fs
        .remove(input.baseDir, { recursive: true, force: true })
        .pipe(
          Effect.mapError(
            (cause) =>
              new CliUninstallError({ reason: `Could not remove ${input.baseDir}.`, cause }),
          ),
        );
      yield* Console.log(`Removed ${input.baseDir}.`);
    }),
  };
});
