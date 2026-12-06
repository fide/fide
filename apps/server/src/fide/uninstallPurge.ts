import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { CliUninstallError } from "../cli/uninstall.ts";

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
export const assertPurgeableHome = Effect.fn("fide.uninstall.assert_purgeable")(function* (input: {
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

/** Deletes the whole home that `assertPurgeableHome` accepted. */
export const removePurgedHome = Effect.fn("fide.uninstall.remove_home")(function* (
  baseDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  yield* fs
    .remove(baseDir, { recursive: true, force: true })
    .pipe(Effect.mapError(() => new CliUninstallError({ reason: `Could not remove ${baseDir}.` })));
});
