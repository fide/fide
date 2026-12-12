// oxlint-disable effecttsgo/node-builtin-import -- Runs synchronously at CLI and desktop startup before Effect services exist.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

export const FIDE_HOME_MARKER = ".fide-home";
const FIDE_HOME_MARKER_CONTENT = "fide-home\n";

/** Resolves symlinks (including dangling ones) on the deepest existing ancestor. */
export function resolveCanonicalPath(targetPath: string, depth = 0): string {
  const resolved = NodePath.resolve(targetPath);
  if (depth > 40) return resolved;
  const trailing: Array<string> = [];
  let current = resolved;
  while (true) {
    try {
      const real = NodeFS.realpathSync(current);
      return trailing.length === 0 ? real : NodePath.join(real, ...trailing.reverse());
    } catch (error) {
      const code = error instanceof Error && "code" in error ? String(error.code) : undefined;
      if (code !== "ENOENT" && code !== "ENOTDIR") {
        return resolved;
      }
      try {
        if (NodeFS.lstatSync(current).isSymbolicLink()) {
          const linkTarget = NodeFS.readlinkSync(current);
          const next = NodePath.resolve(NodePath.dirname(current), linkTarget);
          const combined =
            trailing.length === 0 ? next : NodePath.join(next, ...trailing.reverse());
          return resolveCanonicalPath(combined, depth + 1);
        }
      } catch {
        // Not an existing symlink; walk up to the parent directory.
      }
      const parent = NodePath.dirname(current);
      if (parent === current) {
        return resolved;
      }
      trailing.push(NodePath.basename(current));
      current = parent;
    }
  }
}

function isSameOrInside(candidate: string, ancestor: string): boolean {
  return candidate === ancestor || candidate.startsWith(ancestor + NodePath.sep);
}

/** True when `candidatePath` is `~/.t3` or inside it, directly or through a symlink. */
export function isInsideStockT3Home(candidatePath: string, homeDir: string): boolean {
  const rawStockHome = NodePath.resolve(NodePath.join(homeDir, ".t3"));
  const rawCandidate = NodePath.resolve(candidatePath);
  if (isSameOrInside(rawCandidate, rawStockHome)) {
    return true;
  }
  const canonicalStockHome = resolveCanonicalPath(rawStockHome);
  const canonicalCandidate = resolveCanonicalPath(rawCandidate);
  return isSameOrInside(canonicalCandidate, canonicalStockHome);
}

function pathExists(targetPath: string): boolean {
  try {
    NodeFS.lstatSync(targetPath);
    return true;
  } catch (error) {
    const code = error instanceof Error && "code" in error ? String(error.code) : undefined;
    return code !== "ENOENT" && code !== "ENOTDIR";
  }
}

export function hasFideHomeMarker(baseDir: string): boolean {
  try {
    return NodeFS.statSync(NodePath.join(baseDir, FIDE_HOME_MARKER)).isFile();
  } catch {
    return false;
  }
}

/** True when `dir` is marked as a Fide home or contains a Fide sidecar database. */
export function isFideHomeDir(dir: string): boolean {
  if (hasFideHomeMarker(dir)) return true;
  return (
    pathExists(NodePath.join(dir, "userdata", "fide-state.sqlite")) ||
    pathExists(NodePath.join(dir, "dev", "fide-state.sqlite")) ||
    pathExists(NodePath.join(dir, "fide-state.sqlite"))
  );
}

function findExistingStateDatabase(baseDir: string, dbPath?: string): string | null {
  const candidates = new Set<string>([
    ...(dbPath ? [NodePath.resolve(dbPath)] : []),
    NodePath.resolve(NodePath.join(baseDir, "userdata", "statev2.sqlite")),
    NodePath.resolve(NodePath.join(baseDir, "dev", "statev2.sqlite")),
  ]);
  for (const candidate of candidates) {
    if (pathExists(candidate)) return candidate;
  }
  return null;
}

export type FideHomeCheckResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string };

/**
 * Ensures Fide never runs inside T3 Code's `~/.t3` (even when empty) or any unmarked directory
 * holding an existing `statev2.sqlite`. Writes `.fide-home` on fresh homes when `writeMarker` is true.
 */
export function validateFideHome(input: {
  readonly baseDir: string;
  readonly dbPath?: string | undefined;
  readonly homeDir: string;
  readonly writeMarker: boolean;
}): FideHomeCheckResult {
  const suggestedHome = NodePath.join(input.homeDir, ".fide");
  if (
    isInsideStockT3Home(input.baseDir, input.homeDir) ||
    (input.dbPath !== undefined && isInsideStockT3Home(input.dbPath, input.homeDir))
  ) {
    return {
      ok: false,
      reason: `Refusing to use ${input.baseDir} as a Fide home because it is inside T3 Code's default home directory. Set FIDE_HOME (or pass --base-dir) to a separate Fide directory such as ${suggestedHome}.`,
    };
  }

  if (hasFideHomeMarker(input.baseDir)) {
    return { ok: true };
  }

  // Existing Fide homes created before `.fide-home` existed still carry `fide-state.sqlite`;
  // allow them and backfill the marker below instead of refusing upgrades.
  if (!isFideHomeDir(input.baseDir)) {
    const existingDb = findExistingStateDatabase(input.baseDir, input.dbPath);
    if (existingDb !== null) {
      return {
        ok: false,
        reason: `Refusing to use ${input.baseDir} as a Fide home because it contains an existing T3 Code database (${existingDb}) without a Fide home marker. Set FIDE_HOME (or pass --base-dir) to a separate Fide directory such as ${suggestedHome}.`,
      };
    }
  }

  if (input.writeMarker) {
    NodeFS.mkdirSync(input.baseDir, { recursive: true, mode: 0o700 });
    try {
      NodeFS.writeFileSync(
        NodePath.join(input.baseDir, FIDE_HOME_MARKER),
        FIDE_HOME_MARKER_CONTENT,
        { flag: "wx", mode: 0o600 },
      );
    } catch (error) {
      const code = error instanceof Error && "code" in error ? String(error.code) : undefined;
      if (code !== "EEXIST") throw error;
    }
  }

  return { ok: true };
}
