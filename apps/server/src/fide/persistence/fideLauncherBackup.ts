// @effect-diagnostics nodeBuiltinImport:off - the service launcher runs outside the Effect runtime.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

// Copied after the server stops, so -shm matches the files beside it.
const SUFFIXES = ["", "-wal", "-shm"] as const;
const BACKUP_DIR = "fide";
// Records that no Fide database existed, so a rollback removes one the trial created.
const ABSENT_MARKER = "absent";

/** Derived from the logical `statev2.sqlite` path, which sits beside the `fide/` folder. */
const fideDatabasePath = (dbPath: string) =>
  NodePath.join(NodePath.dirname(dbPath), "fide", "state.sqlite");

const backupFile = (dir: string, suffix: (typeof SUFFIXES)[number]) =>
  NodePath.join(dir, `database${suffix}`);

const isMissing = (cause: unknown) => (cause as NodeJS.ErrnoException).code === "ENOENT";

async function exists(target: string): Promise<boolean> {
  try {
    await NodeFSP.access(target);
    return true;
  } catch (cause) {
    if (isMissing(cause)) return false;
    throw cause;
  }
}

// SQLite keeps -wal and -shm beside the resolved file, not beside a symlink to it.
async function resolvedOrUndefined(target: string): Promise<string | undefined> {
  try {
    return await NodeFSP.realpath(target);
  } catch (cause) {
    if (isMissing(cause)) return undefined;
    throw cause;
  }
}

async function syncFile(filePath: string): Promise<void> {
  const handle = await NodeFSP.open(filePath, "r+");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

// Windows returns EPERM for directory fsync and journals renames itself.
async function syncDirectory(directory: string): Promise<void> {
  const handle = await NodeFSP.open(directory, "r");
  try {
    await handle.sync();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EPERM") throw error;
  } finally {
    await handle.close();
  }
}

/** Bytes the Fide database adds to an update backup; 0 when it does not exist yet. */
export async function fideDatabaseBytes(dbPath: string): Promise<number> {
  const resolved = await resolvedOrUndefined(fideDatabasePath(dbPath));
  if (resolved === undefined) return 0;
  let total = 0;
  for (const suffix of SUFFIXES) {
    const stat = await NodeFSP.stat(`${resolved}${suffix}`).catch((cause: unknown) => {
      if (isMissing(cause)) return undefined;
      throw cause;
    });
    total += stat?.size ?? 0;
  }
  return total;
}

/** Copies the Fide database into the staging folder before the launcher publishes it, after the server stops. */
export async function backupFideDatabase(dbPath: string, stagingDir: string): Promise<void> {
  const dir = NodePath.join(stagingDir, BACKUP_DIR);
  await NodeFSP.mkdir(dir, { recursive: true, mode: 0o700 });
  const resolved = await resolvedOrUndefined(fideDatabasePath(dbPath));
  if (resolved === undefined) {
    const marker = NodePath.join(dir, ABSENT_MARKER);
    await NodeFSP.writeFile(marker, "", { mode: 0o600 });
    await syncFile(marker);
  } else {
    for (const suffix of SUFFIXES) {
      const source = `${resolved}${suffix}`;
      if (suffix !== "" && !(await exists(source))) continue;
      const destination = backupFile(dir, suffix);
      await NodeFSP.copyFile(source, destination);
      await syncFile(destination);
    }
  }
  await syncDirectory(dir);
  await syncDirectory(stagingDir);
}

/** Puts the Fide database back as the backup recorded it; safe to rerun after an interrupted restore. */
export async function restoreFideDatabase(
  dbPath: string,
  backupDir: string,
  restoreTarget: (path: string) => Promise<string>,
): Promise<void> {
  const dir = NodePath.join(backupDir, BACKUP_DIR);
  const recordedAbsent = await exists(NodePath.join(dir, ABSENT_MARKER));
  if (!recordedAbsent && !(await exists(backupFile(dir, "")))) {
    throw new Error(
      `The update backup at ${backupDir} has no copy of Fide's database (fide/state.sqlite), so it cannot be rolled back with the main database. Restore fide/state.sqlite by hand, or start the build that wrote it.`,
    );
  }
  const livePath = fideDatabasePath(dbPath);
  const liveDir = NodePath.dirname(livePath);
  await NodeFSP.mkdir(liveDir, { recursive: true, mode: 0o700 });
  const target = await restoreTarget(livePath);
  for (const suffix of SUFFIXES) {
    const live = `${target}${suffix}`;
    const source = backupFile(dir, suffix);
    if (!recordedAbsent && (await exists(source))) {
      await NodeFSP.copyFile(source, live);
      await NodeFSP.chmod(live, 0o600).catch(() => undefined);
      await syncFile(live);
    } else {
      await NodeFSP.rm(live, { force: true });
    }
  }
  await syncDirectory(NodePath.dirname(target));
}
